import test from 'node:test'
import assert from 'node:assert/strict'
import {readdirSync,readFileSync} from 'node:fs'
import {posix} from 'node:path'

// Static import contract for the small ESM runtime. Tool/CLI, setup,
// legacy and receipt code cannot become implicit dependencies of dispatch.
const base=new URL('../src/',import.meta.url)
const deps={
  'wake.mjs':['handoff.mjs','storage','research'],
  'handoff.mjs':['runs','identity','dispatch','relay','receipts'],
  shared:[],identity:[],storage:[],adapters:['recovery'],scheduler:['setup'],
  research:['storage','shared'],autoresearch:['research'],
  setup:['identity'],protocol:['identity','shared'],
  relay:['identity','protocol','shared'],
  runs:['identity','protocol','shared'],
  receipts:['identity','protocol','shared','runs'],
  dispatch:['identity','relay','protocol'],
  recovery:['identity','shared','runs'],
  diagnostics:['identity','shared'],
  compat:['runs','storage','recovery','receipts']
}
const platform={
  'research/files.mjs':['node:crypto'],
  'storage/run-store.mjs':['node:sqlite'],'storage/receipt-store.mjs':['node:sqlite'],
  'shared/key.mjs':['node:crypto'],'recovery/verified-reads.mjs':['node:timers/promises'],
  'dispatch/file-marker.mjs':['node:fs/promises','node:path']
}
test('module contracts: feature dependencies flow one way, no cycles or implicit provider access',()=>{
  const paths=readdirSync(base,{recursive:true}).filter(x=>x.endsWith('.mjs')).map(x=>x.replaceAll('\\','/'))
  const visited=new Set(),active=new Set()
  function visit(path){
    if(visited.has(path))return
    assert.ok(!active.has(path),'Cycle at '+path)
    active.add(path)
    const group=path.split('/')[0],src=readFileSync(new URL(path,base),'utf8')
    assert.ok(Object.hasOwn(deps,group),'Undeclared module '+group)
    assert.doesNotMatch(src,/\b(?:require|import|fetch)\s*\(|\bprocess\.(?:env|argv)\b/)
    const imports=src.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:(?:[^'";]+?)\s+from\s*)?['"]([^'"]+)['"]/g)
    for(const [,id] of imports){
      if(platform[path]?.includes(id))continue
      const file=posix.normalize(posix.join(posix.dirname(path),id)),layer=file.split('/')[0]
      assert.ok(id.startsWith('.')&&paths.includes(file),path+' imports '+id)
      assert.ok(layer===group||deps[group].includes(layer),path+' -> '+file)
      visit(file)
    }
    active.delete(path);visited.add(path)
  }
  paths.forEach(visit)
  assert.equal(visited.size,paths.length)
})
test('the isolated verifier cannot import a provider, controller or research policy',()=>{
  const src=readFileSync(new URL('../tools/verifier.mjs',base),'utf8')
  const allowed=['node:util','node:perf_hooks','@jitl/quickjs-wasmfile-release-sync',
    'quickjs-emscripten-core','../src/research/files.mjs']
  assert.doesNotMatch(src,/\b(?:require|import|fetch)\s*\(|\bprocess\./)
  for(const [,name] of src.matchAll(/(?:import|from)\s*['"]([^'"]+)['"]/g))assert(allowed.includes(name),name)
})
test('preserve existing programmatic interfaces without copying their implementations',async()=>{
  const cases={
    'relay-ledger':['compat/ledger','RelayLedger'],
    'relay-intake':['compat/receipt-inbox','ResultInbox'],
    'check-relay':['protocol/sfw1','check'],
    'check-project':['protocol/sfw2','checkProject'],
    'relay-read':['recovery/verified-reads','verifiedReads'],
    'result-watch':['recovery/watch-results','watchResults'],
    'relay-history':['relay/history','verifyLaneReadback'],
    'lane-plan':['setup/lane-plan','lanePlan'],
    'relay-rules':['identity/pair','verifyPair'],
    'receive-result':['receipts/record','recordResult'],
    'relay-watch':['diagnostics/route','diagnose']
  }
  for(const [legacy,[feature,name]] of Object.entries(cases)){
    const old=await import('../tools/'+legacy+'.mjs')
    const current=await import('../src/'+feature+'.mjs')
    assert.equal(typeof current[name],'function')
    assert.equal(old[name],current[name])
  }
})
