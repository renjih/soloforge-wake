// Local data for transport and verifier exercises. No scientific or provider
// claim is attached to these measurements. No calculation uses project data.
const rows=[[3,-1,0,2],[-2,-2,4],[4,7,1,8],[0],[-5,3,-5],[2,1,1,1,1],[5,-8,3,3,0]]
const controls=[
  ['signed sum',a=>a.reduce((s,x)=>s+x,0)],
  ['range',a=>Math.max(...a)-Math.min(...a)],
  ['negative entry count',a=>a.filter(x=>x<0).length],
  ['sum of squares',a=>a.reduce((s,x)=>s+x*x,0)],
  ['distinct value count',a=>new Set(a).size],
  ['total absolute variation',a=>a.slice(1).reduce((s,x,i)=>s+Math.abs(x-a[i]),0)],
  ['first maximum position',a=>a.indexOf(Math.max(...a))],
  ['last minimum position',a=>a.lastIndexOf(Math.min(...a))],
  ['lower median',a=>a.slice().sort((x,y)=>x-y)[Math.floor((a.length-1)/2)]],
  ['endpoint difference',a=>a.at(-1)-a[0]],
  ['index weighted sum',a=>a.reduce((s,x,i)=>s+x*(i+1),0)],
  ['product',a=>a.reduce((p,x)=>p*x,1)],
  ['equal adjacent pair count',a=>a.slice(1).filter((x,i)=>x===a[i]).length],
  ['falling adjacent pair count',a=>a.slice(1).filter((x,i)=>x<a[i]).length],
  ['rising adjacent pair count',a=>a.slice(1).filter((x,i)=>x>a[i]).length],
  ['odd entry sum',a=>a.reduce((s,x)=>s+(x%2?x:0),0)],
  ['positive part sum',a=>a.reduce((s,x)=>s+Math.max(0,x),0)],
  ['maximum prefix sum',a=>Math.max(...a.map((_,i)=>a.slice(0,i+1).reduce((s,x)=>s+x,0)))],
  ['maximum suffix sum',a=>Math.max(...a.map((_,i)=>a.slice(i).reduce((s,x)=>s+x,0)))],
  ['crossing count excluding zero',a=>a.slice(1).filter((x,i)=>x*a[i]<0).length],
  ['inversion count',a=>a.reduce((s,x,i)=>s+a.slice(i+1).filter(y=>x>y).length,0)],
  ['peak absolute value',a=>Math.max(...a.map(Math.abs))],
  ['alternating sum',a=>a.reduce((s,x,i)=>s+(i%2?-x:x),0)],
  ['adjacent dot product',a=>a.slice(1).reduce((s,x,i)=>s+x*a[i],0)],
  ['sum of cubes',a=>a.reduce((s,x)=>s+x**3,0)],
  ['mode frequency',a=>Math.max(...a.map(x=>a.filter(y=>x===y).length))],
  ['largest absolute jump',a=>Math.max(0,...a.slice(1).map((x,i)=>Math.abs(x-a[i])))],
  ['pairwise absolute distance',a=>a.reduce((s,x)=>s+a.reduce((z,y)=>z+Math.abs(x-y),0),0)/2],
  ['squared deviation numerator',a=>a.length*a.reduce((s,x)=>s+x*x,0)-a.reduce((s,x)=>s+x,0)**2],
  ['maximum drawdown',a=>Math.max(...a.map((x,i)=>Math.max(...a.slice(0,i+1))-x))]
]
export function control(round,stage) {
  const [label,fn]=controls[round-1]
  const question='Compute the '+label+' for each signed row, preserving all rows and their order.'
  const mapping={plan:'a.map(f)',answer:'Array.from(a,f)',
    review:'a.reduce((b,x)=>[...b,f(x)],[])',reverse:'a.map(x=>f(x))'}
  const source='a=>{const f='+fn.toString()+';return '+mapping[stage]+'}'
  const expected=rows.map(a=>fn(a))
  return {question,rows,source,expected}
}
