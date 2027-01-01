import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {check,parse} from './shared.mjs'

// Message bodies never enter the shell, argument list or error messages.
export function processClient(executable, cwd, timeoutMs) {
  async function use(args, fn) {
    const child = spawn(executable,args,{cwd,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']})
    const failure = Promise.withResolvers()
    const fail = () => failure.reject(Error('Client unavailable or failed'))
    child.once('error',fail)
    child.stdin.on('error',fail)
    child.stdout.on('error',fail)
    child.stderr.resume()
    const timer = setTimeout(() => failure.reject(Error('Client timeout, delivery unknown')),timeoutMs)
    let bytes = 0
    child.stdout.on('data',b => { if ((bytes += b.length) > 8*1024*1024) fail() })
    try {
      return await Promise.race([failure.promise,fn(child)])
    } finally {
      clearTimeout(timer)
      child.stdin.end()
      if (child.exitCode == null && !child.signalCode) child.kill()
    }
  }
  function run(args,input='') {
    return use(args,child => new Promise((resolve,reject) => {
      let output = ''
      child.stdout.setEncoding('utf8').on('data',s => {output += s})
      child.once('close',code => code === 0 ? resolve(output) : reject(Error('Client command failed')))
      child.stdin.end(input)
    }))
  }
  function dialog(args,handle) {
    return use(args,async child => {
      const stream = createInterface({input:child.stdout,crlfDelay:Infinity})
      const lines = stream[Symbol.asyncIterator]()
      const waiting = []
      let serial = 0
      function write(frame) { child.stdin.write(JSON.stringify(frame)+'\n') }
      async function read() {
        const {done,value} = await lines.next()
        check(!done,'Client disconnected')
        const frame = parse(value)
        check(!(frame.method && frame.id != null), 'Interactive client approval required')
        return frame
      }
      async function request(method,params) {
        const id = ++serial
        write({id,method,params})
        for (;;) {
          const frame = await read()
          if (frame.id === id) {
            check(!frame.error && frame.result != null,method+' failed')
            return frame.result
          }
          if (method === 'turn/start') waiting.push(frame)
        }
      }
      try {
        return await handle({request,notify:(method,params) => write({method,params}),
          next:async () => waiting.length ? waiting.shift() : read()})
      } finally { stream.close() }
    })
  }
  return {run,dialog}
}
