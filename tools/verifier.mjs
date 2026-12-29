// Run pure programs against explicit inputs in a bounded QuickJS guest.
// This module has no access to study stages, file paths, transports or verdicts.
import {isDeepStrictEqual} from 'node:util'
import {performance} from 'node:perf_hooks'
import variant from '@jitl/quickjs-wasmfile-release-sync'
import {newQuickJSWASMModuleFromVariant} from 'quickjs-emscripten-core'
import {jsonHash, requireThat as check} from '../src/research/files.mjs'

const runtime = await newQuickJSWASMModuleFromVariant(variant)

export function evaluate(code, cases, timeout=3000) {
  const deadline = performance.now() + timeout
  const prefix='"use strict"; JSON.stringify(('
  const invoke = prefix + code + '\n)(JSON.parse(' + JSON.stringify(JSON.stringify(cases)) + ')))'
  let answer
  try {
    answer = runtime.evalCode(invoke,{
      memoryLimitBytes:32*1024*1024, maxStackSizeBytes:512*1024,
      shouldInterrupt:()=>performance.now() >= deadline
    })
  } catch (cause) {
    // A guest can throw arbitrary values, including null or a provider-looking error.
    if(performance.now()>=deadline)throw Error('Program interrupted by the time limit')
    // Return a bounded location only. The guest may forge messages and stack
    // frames. No text from the exception becomes a new instruction.
    const loc=typeof cause?.stack==='string'&&/at eval\.js:(\d{1,7}):(\d{1,7})/.exec(cause.stack)
    if(cause?.name==='SyntaxError'&&loc){
      const line=Number(loc[1]),col=Number(loc[2])-(line===1?prefix.length:0)
      const source=code.split('\n')[line-1]
      if(source&&col>=1&&col<=source.length+1)
        throw Error('Program failed in the isolated runtime. Check syntax in source/main.js at line '+line+', column '+col+'.')
    }
    throw Error('Program failed in the isolated runtime')
  }
  check(typeof answer === 'string','Program did not return JSON')
  return JSON.parse(answer)
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]))
  return value
}

const fingerprint=value=>jsonHash(canonical(value))
function checkConsistency(program,cases,actual){
  const order=cases.map((_,i)=>i).reverse().concat(0)
  for (const indices of [order,[Math.floor(cases.length/2)]]) {
    const observed=evaluate(program,indices.map(i=>cases[i]))
    check(isDeepStrictEqual(observed,indices.map(i=>actual[i])),
      'Reproduction is not consistent on reordered, repeated or individual cases')
  }
}

export function validateReference(reference){
  const {cases,expected}=reference??{}
  check(Array.isArray(cases)&&cases.length>=2&&Array.isArray(expected)&&expected.length===cases.length&&
    new Set(cases.map(fingerprint)).size===cases.length&&new Set(expected.map(fingerprint)).size>=2,
    'Invalid private controls. Provide distinct cases and discriminating predictions.')
}

function verifyPrivate(program,publicCases,reference){
  validateReference(reference)
  const {cases,expected}=reference
  const exposed=new Set(publicCases.map(fingerprint))
  check(!cases.some(c=>exposed.has(fingerprint(c))),'Invalid private controls. Keep them separate from public cases.')
  // Only a generic failure crosses the blind boundary. Neither the first
  // failing case, its index nor the reference implementation is disclosed.
  try{
    const observed=evaluate(program,cases)
    check(isDeepStrictEqual(observed,expected),'Different private result')
    checkConsistency(program,cases,observed)
    return {commitment:fingerprint([cases,expected]),count:cases.length,output:fingerprint(observed)}
  }catch{
    throw Error('Reproduction failed on withheld cases. Recheck the algorithm over the full domain.')
  }
}

export function verifyOutputs(program,cases,expected,controls){
  check(Array.isArray(cases) && cases.length>0, 'No experiment cases')
  const actual=evaluate(program,cases)
  check(Array.isArray(actual) && actual.length===cases.length && Array.isArray(expected) &&
    expected.length===cases.length,'Reproduction disagrees with the predicted output length')
  const mismatch=actual.findIndex((row,i)=>!isDeepStrictEqual(row,expected[i]))
  check(mismatch===-1,'Reproduction disagrees with the predicted output at zero-based case '+mismatch+'.')
  check(new Set(actual.map(fingerprint)).size>1,
    'Reproduction needs discriminating controls, include observable intermediate quantities for invariants')
  checkConsistency(program,cases,actual)
  const output=fingerprint(actual)
  const withheld=controls?verifyPrivate(program,cases,controls.reference):undefined
  return {actual,output,withheld}
}

export function verifyMeasurement(program,claim,rows){
  check(Array.isArray(rows)&&claim&&Object.keys(claim).length===2&&Number.isSafeInteger(claim.index)&&
    claim.index>=0&&claim.index<rows.length&&Number.isSafeInteger(claim.value)&&claim.value>=0,'Invalid claim')
  const actual=evaluate(program,rows)
  const isolated=evaluate(program,[rows[claim.index],rows[claim.index]])
  check(Array.isArray(actual)&&actual.length===rows.length&&actual.every(x=>Number.isSafeInteger(x)&&x>=0)&&
    actual[claim.index]===claim.value&&isDeepStrictEqual(isolated,[claim.value,claim.value]),
    'Reproduction disagrees with review measurement at zero-based case '+claim.index+'.')
}
