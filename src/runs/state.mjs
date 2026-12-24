import {randomBytes} from 'node:crypto'
import {millis} from '../shared/time.mjs'
import {agentNames} from '../identity/pair.mjs'
import {limits} from '../protocol/sfw1.mjs'

const valid=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(x)
export const key=()=>randomBytes(10).toString('hex').toUpperCase()
export const summary=(s,now)=>({project:s.project,run:s.run,round:s.round,phase:s.phase,
  mode:now>=millis(s.until)&&!['STOPPED','COMPLETE'].includes(s.mode)?'EXPIRED':s.mode,
  deadline:s.until,changed:s.changed,source:s.source,checks:s.checks})
export function assert(ok){if(!ok)throw Error('Relay evidence or scope conflict')}
// Only the opted-in handoff calls begin with a profile. The compatible
// RelayLedger passes two arguments and retains its original limit.
export function begin(now,{project,workspace,a,b,rounds=1,until,run=key(),agents},profile){
  const max=limits(profile).rounds
  assert([project,workspace,a,b].every(valid)&&a!==b&&Number.isInteger(rounds)&&rounds>0&&rounds<=max&&
    (profile===undefined||rounds===max)&&
    typeof run==='string'&&/^[A-Z0-9]{8,24}$/.test(run)&&millis(until)>now&&millis(until)-now<=86400000)
  const s={project,workspace,a,b,agents:agentNames(agents),rounds,run,until,created:now,changed:now,round:1,mode:'ACTIVE',
    phase:'WAIT_SEND',source:null,checks:0,ids:[],claims:{}}
  if(profile!==undefined)s.profile=profile
  return s
}

export function control(s,now,action){
  if(['COMPLETE','STOPPED','EXPIRED'].includes(s.mode))return
  if(action==='STOP')s.mode='STOPPED'
  else if(action==='PAUSE'&&s.mode==='ACTIVE')s.mode='PAUSED'
  else if(action==='RESUME'&&['PAUSED','AUTH_REQUIRED','REVIEW'].includes(s.mode))s.mode='ACTIVE'
  else throw Error('Invalid control')
  s.changed=now;s.checks=0;delete s.retryAt
}

export function confirm(s,now,{token,round,action}){
  if(s.mode!=='ACTIVE')return {decision:'HOLD'}
  assert(round===s.round&&typeof token==='string')
  const ack=action==='ACCEPT'
  assert(s.claims[round+'-'+(ack?'ACCEPT':'WORK')]===token)
  if(action==='START'&&s.phase==='CLAIMED')s.phase='RUNNING'
  else if(action==='FINISH'&&s.phase==='RUNNING')s.phase='WAIT_RESULT'
  else if(ack&&s.phase==='ACK_PENDING')return advance(s,now)
  else throw Error('Invalid transition')
  s.changed=now;s.checks=0;delete s.retryAt
}

export function advance(s,now){
  if(s.round===s.rounds){s.mode='COMPLETE';s.phase='ACCEPTED'}
  else{s.round++;s.phase='WAIT_SEND'}
  s.changed=now;s.checks=0;delete s.retryAt
}

export function transition(s,now,change){
  assert(Number.isSafeInteger(now)&&now>=s.changed)
  if(now>=millis(s.until)&&!['STOPPED','COMPLETE'].includes(s.mode))s.mode='EXPIRED'
  const result=change(s,now)
  assert(!result?.then)
  return {...summary(s,now),...result}
}
