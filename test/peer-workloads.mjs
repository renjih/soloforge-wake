// Independent implementations of the public arithmetic controls. These are
// solely transport fixtures. They never import a host answer or an expected file.
import assert from 'node:assert/strict'

const controls=new Map([
  ['signed sum', v=>v.reduceRight((s,x)=>x+s,0)],
  ['range', v=>{const a=v.slice().sort((a,b)=>a-b);return a.at(-1)-a[0]}],
  ['negative entry count', v=>v.reduce((s,x)=>s+Number(x<0),0)],
  ['sum of squares', v=>v.map(x=>x**2).reduce((a,b)=>a+b)],
  ['distinct value count', v=>v.filter((x,i)=>v.indexOf(x)===i).length],
  ['total absolute variation', v=>{let s=0;for(let i=1;i<v.length;i++)s+=Math.abs(v[i-1]-v[i]);return s}],
  ['first maximum position', v=>v.reduce((k,x,i)=>x>v[k]?i:k,0)],
  ['last minimum position', v=>v.reduce((k,x,i)=>x<=v[k]?i:k,0)],
  ['lower median', v=>{const a=[];for(const x of v){let i=0;while(i<a.length&&a[i]<x)i++;a.splice(i,0,x)}return a[Math.ceil(a.length/2)-1]}],
  ['endpoint difference', v=>v[v.length-1]+(-v[0])],
  ['index weighted sum', v=>{let z=0,t=0;for(let k=v.length-1;k>=0;k--){t+=v[k];z+=t}return z}],
  ['product', v=>{let z=1;for(const x of v)z*=x;return z}],
  ['equal adjacent pair count', v=>v.reduce((n,x,i)=>n+Number(i>0&&v[i-1]===x),0)],
  ['falling adjacent pair count', v=>v.reduce((n,x,i)=>n+Number(i>0&&v[i-1]>x),0)],
  ['rising adjacent pair count', v=>v.reduce((n,x,i)=>n+Number(i>0&&v[i-1]<x),0)],
  ['odd entry sum', v=>v.filter(x=>Math.abs(x%2)===1).reduce((n,x)=>n+x,0)],
  ['positive part sum', v=>v.filter(x=>x>0).reduceRight((n,x)=>n+x,0)],
  ['maximum prefix sum', v=>{let z=-Infinity,t=0;for(const x of v){t+=x;if(t>z)z=t}return z}],
  ['maximum suffix sum', v=>{let z=-Infinity,t=0;for(const x of v.slice().reverse()){t+=x;if(t>z)z=t}return z}],
  ['crossing count excluding zero', v=>{let n=0;for(let i=1;i<v.length;i++)if(Math.abs(Math.sign(v[i])-Math.sign(v[i-1]))===2)n++;return n}],
  ['inversion count', v=>{let n=0;for(let i=1;i<v.length;i++)for(let j=0;j<i;j++)if(v[j]>v[i])n++;return n}],
  ['peak absolute value', v=>v.reduce((n,x)=>Math.max(n,x,-x),0)],
  ['alternating sum', v=>{let z=0,d=1;for(const x of v){z+=d*x;d=-d}return z}],
  ['adjacent dot product', v=>{let z=0,p=0;for(const x of v){z+=x*p;p=x}return z}],
  ['sum of cubes', v=>{let z=0;for(const x of v)z+=x*x*x;return z}],
  ['mode frequency', v=>{const m=new Map();for(const x of v)m.set(x,(m.get(x)||0)+1);return Math.max(...m.values())}],
  ['largest absolute jump', v=>{let n=0,p=v[0];for(const x of v){n=Math.max(n,p-x,x-p);p=x}return n}],
  ['pairwise absolute distance', v=>v.slice().sort((a,b)=>a-b).reduce((s,x,i)=>s+x*(2*i+1-v.length),0)],
  ['squared deviation numerator', v=>{let z=0;for(let i=1;i<v.length;i++)for(let j=0;j<i;j++)z+=(v[i]-v[j])**2;return z}],
  ['maximum drawdown', v=>{let peak=-Infinity,loss=0;for(const x of v){peak=Math.max(x,peak);loss=Math.max(loss,peak-x)}return loss}]
])
assert.equal(controls.size,30)

export function compute(files) {
  const get=path=>files.find(f=>f.name==='plan/question/'+path)?.text
  const label=/^Compute the (.+) for each signed row, preserving all rows and their order\.$/.exec(get('task.md'))?.[1]
  const fn=controls.get(label)
  assert.ok(fn,'Unexpected public task')
  const rows=JSON.parse(get('cases.json'))
  return {label,fn,expected:rows.map(fn)}
}
