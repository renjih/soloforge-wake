export function millis(x){
  if(typeof x==='string')x=x.replace(/\+00:00$/,'Z')
  if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(x)||
     !Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==x.slice(0,19))
    throw Error('need valid UTC timestamp')
  return Date.parse(x)
}
