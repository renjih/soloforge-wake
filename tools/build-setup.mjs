import {readFileSync,writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
export function page(){
  const modules=['identity/pair','setup/rules','setup/project-receiver','setup/latency-plan','setup/lane-plan'].map(f=>
    readFileSync(new URL('../src/'+f+'.mjs',import.meta.url),'utf8').replace(/^import \{(?:rules|handoffPlan|agentNames,verifyPair)\} from '(?:\.\/(?:rules|latency-plan)|\.\.\/identity\/pair)\.mjs'\r?\n/gm,'')
      .replace(/^export function /gm,'function '))
  const [identity,...plans]=modules
  const source=identity+plans.join('\n')
  if(/<\/script|^import /im.test(source))throw Error('unexpected script')
  return readFileSync(new URL('setup-page.html',import.meta.url),'utf8').replace('/* RULES */',()=>source)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  writeFileSync(new URL('../START-RELAY.html',import.meta.url),page())
