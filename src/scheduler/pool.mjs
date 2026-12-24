// Bounded reuse inside one run. This maps literal markers to recurring
// monitors. It does not predict a provider cooldown, wait or send anything.
const mailbox=/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i
const validAddress=x=>typeof x==='string'&&x.length<=254&&mailbox.test(x)
const same=(a,b)=>Array.isArray(b)&&a.length===b.length&&a.every((x,i)=>x===b[i])

export function poolPlan({run,rounds=30,slots=10,from,to}){
  if(typeof run!=='string'||!/^[A-F0-9]{20}$/.test(run)||
    !Number.isInteger(rounds)||rounds<1||rounds>30||
    !Number.isInteger(slots)||slots<1||slots>10||
    !validAddress(from)||!validAddress(to)||from.toLowerCase()===to.toLowerCase())
    throw Error('Invalid monitor configuration')
  const markers=Array.from({length:rounds},(_,i)=>'SFW1 '+run+' '+(i+1)+' ASK')
  const groups=Array.from({length:Math.min(slots,rounds)},()=>[])
  markers.forEach((_,i)=>groups[i%groups.length].push(i+1))
  const rows=groups.map((numbers,i)=>{
    const subjects=numbers.map(n=>'subject:"'+markers[n-1]+'"')
    const terms=subjects.length===1?subjects[0]:'{'+subjects.join(' ')+'}'
    return Object.freeze({slot:i+1,rounds:Object.freeze(numbers),filter:'from:'+from+' to:'+to+' '+terms})
  })
  return Object.freeze({slots:Object.freeze(rows),markers:Object.freeze(markers)})
}

// Reconstruct a serialized plan from its routing fields and reject corruption.
// A plan must still be pinned by the caller to its authenticated account pair
// and run. Neither a saved filter nor a matching email is execution authority.
function validatePool(plan){
  const rows=plan?.slots,markers=plan?.markers
  if(!Array.isArray(rows)||!Array.isArray(markers))throw Error('Missing monitor plan')
  const run=/^SFW1 ([A-F0-9]{20}) 1 ASK$/.exec(markers[0])?.[1]
  const route=/^from:(\S+) to:(\S+) /.exec(rows[0]?.filter)
  const expected=poolPlan({run,rounds:markers.length,slots:rows.length,from:route?.[1],to:route?.[2]})
  if(!same(expected.markers,markers)||expected.slots.length!==rows.length||
    expected.slots.some(({slot,rounds,filter},i)=>rows[i]?.slot!==slot||
      rows[i].filter!==filter||!same(rounds,rows[i].rounds)))
    throw Error('Inconsistent monitor plan')
  return expected
}

export function slotFor(plan,n){
  const {markers,slots}=validatePool(plan)
  if(!Number.isInteger(n)||n<1||n>markers.length)throw Error('Round outside monitor plan')
  return slots.find(s=>s.rounds.includes(n)).slot
}

// Compare only this experiment's saved monitors, read back independently.
// The caller must extract the allowed rounds from the saved action as well as
// the literal query. Do not echo email addresses in diagnostic output.
export function auditPool(plan,actual){
  const {slots}=validatePool(plan)
  if(!Array.isArray(actual))throw Error('Missing saved monitors')
  const mismatch=[]
  for(const row of slots){
    const matches=actual.filter(x=>x?.slot===row.slot)
    const [saved]=matches
    if(matches.length!==1||saved.active!==true||saved.filter!==row.filter||
      !same(row.rounds,saved.rounds))mismatch.push(row.slot)
  }
  const extra=actual.filter(x=>!slots.some(s=>s.slot===x?.slot)).length
  return {ok:actual.length===slots.length&&!mismatch.length&&!extra,mismatch,extra}
}
