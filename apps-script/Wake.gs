// One standalone, owner-only Apps Script project per test pair. Configure using
// Script Properties (see SETUP). No mail addresses come from incoming events.
function store_() {return PropertiesService.getScriptProperties()}
function check_(ok,code) {if(!ok) throw new Error(code)}
function config_() {
  const p=store_(), c=JSON.parse(p.getProperty('CONFIG')||'{}')
  const email=/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/
  check_(['relay','offhand'].includes(c.mode) && /^[A-Z0-9]{8,24}$/.test(c.run||'') &&
    Number.isInteger(c.rounds) && c.rounds>=1 && c.rounds<=10 &&
    Number.isInteger(c.timeoutMinutes) && c.timeoutMinutes>=2 && c.timeoutMinutes<=60 &&
    email.test(c.geminiEmail) && typeof c.live==='boolean','BAD_CONFIG')
  if (c.mode==='relay') check_(/^[0-9a-f]{64}$/.test(p.getProperty('BRIDGE_KEY')||''),'BRIDGE_KEY')
  if (c.mode==='offhand') check_(email.test(c.chatgptEmail) && c.chatgptEmail!==c.geminiEmail &&
    c.chatgpt && c.gemini && c.chatgpt!==c.gemini,'BAD_PAIR')
  return c
}
function guard_(fn) {
  const lock=LockService.getScriptLock()
  if (!lock.tryLock(3000)) return 'BUSY'
  try {return fn()} finally {lock.releaseLock()}
}
function save_(s) {store_().setProperty('SESSION',JSON.stringify(s));return s.state}
function session_() {return JSON.parse(store_().getProperty('SESSION')||'null')}
function clearClock_() {
  ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='wakeTick')
    .forEach(t=>ScriptApp.deleteTrigger(t))
}
function startWake() {
  return guard_(()=>{
    const p=store_(), c=config_(), prior=session_()
    check_(!p.getProperty('USED_'+c.run),'FRESH_RUN_REQUIRED')
    check_(!prior||!['READY','SUBMITTED','WORKING'].includes(prior.state),'STOP_FIRST')
    check_(c.live===true,'LIVE_DISABLED')
    if(c.mode==='offhand') check_(p.getProperty('OAUTH'),'AUTHORIZE_OFFHAND')
    clearClock_()
    ScriptApp.newTrigger('wakeTick').timeBased().everyMinutes(1).create()
    p.setProperty('USED_'+c.run,'1')
    const now=Date.now()
    return save_({config:c,round:1,results:0,state:'READY',started:now,
      deadline:now+c.timeoutMinutes*60000,log:[]})
  })
}
function stopWake() {
  return guard_(()=>{clearClock_();const s=session_();return s?mark_(s,'STOPPED'):'STOPPED'})
}
function showWake() {
  const s=session_()
  if (!s) return console.log('No session')
  console.log(JSON.stringify({run:s.config.run,round:s.round,state:s.state,results:s.results,
    deadline:s.deadline,log:s.log,lastError:s.lastError||null}))
}
function mark_(s,state) {
  s.state=state
  s.log.push([Date.now(),s.round,state])
  return save_(s)
}
function active_(s) {
  if (!s||!['READY','SUBMITTED','WORKING'].includes(s.state)) return false
  if (Date.now()>=s.deadline) {mark_(s,'EXPIRED');return false}
  let same=false
  try {same=JSON.stringify(config_())===JSON.stringify(s.config)} catch(e) {same=false}
  if (!same) {mark_(s,'STOPPED');return false}
  return true
}
function notify_(s,recipient,kind) {
  const subject=['SFW1',s.config.run,s.round,kind].join(' ')
  if (MailApp.getRemainingDailyQuota()<1) return mark_(s,'NO_QUOTA')
  // Persist the fence before sending. If the process dies, don't blindly retry.
  s.state='UNCERTAIN'
  s.log.push([Date.now(),s.round,'RESERVED_'+kind])
  save_(s)
  try {MailApp.sendEmail(recipient,subject,subject)}
  catch(e) {return 'UNCERTAIN'}
  return 'OK'
}
function accept_(s,signal) {
  if (!s || s.config.run!==signal.run) return 'MISMATCH'
  if (!active_(s)) return s.state
  if (signal.round<s.round) return 'DUPLICATE'
  if (signal.round!==s.round) return 'GAP'
  const c=s.config
  if (signal.kind==='ASK') {
    if (s.state!=='READY') return 'DUPLICATE'
    const outcome=notify_(s,c.geminiEmail,'ASK')
    if (outcome!=='OK') return outcome
    s.deadline=Date.now()+c.timeoutMinutes*60000
    return mark_(s,'SUBMITTED')
  }
  if (s.state==='READY') return 'GAP'
  if (signal.kind==='WORKING') return s.state==='WORKING'?'DUPLICATE':mark_(s,'WORKING')
  if (signal.kind==='BLOCKED') return mark_(s,'BLOCKED')
  if (signal.kind!=='RESULT') return 'INVALID'
  if (c.mode==='offhand') {
    const outcome=notify_(s,c.chatgptEmail,'RESULT')
    if (outcome!=='OK') return outcome
  }
  s.results++
  s.log.push([Date.now(),s.round,'RESULT_OBSERVED'])
  if (s.round===c.rounds) return mark_(s,'COMPLETE')
  s.round++
  delete s.uuid
  s.deadline=Date.now()+c.timeoutMinutes*60000
  return mark_(s,'READY')
}
function respond_(code) {
  return ContentService.createTextOutput(JSON.stringify({code:code})).setMimeType(ContentService.MimeType.JSON)
}
function doPost(e) {
  try {
    const raw=e.postData.contents
    check_(raw.length<=1024,'SIZE')
    const envelope=JSON.parse(raw), key=store_().getProperty('BRIDGE_KEY')
    check_(/^[a-f0-9]{64}$/.test(key||'')&&typeof envelope.payload==='string'&&
      /^[a-f0-9]{64}$/.test(envelope.mac||''),'FORMAT')
    const expected=Utilities.computeHmacSha256Signature(envelope.payload,key,Utilities.Charset.UTF_8)
    let diff=0
    for(let i=0;i<32;i++) diff|=(expected[i]&255)^parseInt(envelope.mac.slice(2*i,2*i+2),16)
    check_(diff===0,'AUTH')
    const x=JSON.parse(envelope.payload)
    check_(Number.isSafeInteger(x.ts)&&Math.abs(x.ts-Date.now())<=120000&&
      ['ASK','RESULT'].includes(x.kind)&&Number.isInteger(x.round),'BAD_SIGNAL')
    return respond_(guard_(()=>{
      const s=session_()
      if(!s||s.config.mode!=='relay'||x.ts<s.started) return 'MISMATCH'
      return accept_(s,x)
    }))
  } catch(e) {return respond_('REJECTED')}
}
function wakeTick() {
  return guard_(()=>{
    const s=session_()
    if(!active_(s)) {clearClock_();return 'HALTED'}
    if(s.config.mode!=='offhand') return s.state
    try {return pollOffhand_(s)}
    catch(e) {
      const current=session_()
      current.lastError=[Date.now(),/^SFW_[A-Z_0-9]+$/.test(e.message)?e.message:'POLL_ERROR']
      save_(current)
      return 'POLL_ERROR'
    }
  })
}
