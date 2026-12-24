import {pathToFileURL} from 'node:url'
import {markerGate} from '../src/dispatch/file-marker.mjs'
export {markerGate}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const [op,dir,run,n,json]=process.argv.slice(2)
    console.log(await markerGate({op,dir,run,round:Number(n),evidence:json&&JSON.parse(json)}))
  }catch{console.error('Gate stopped. Do not send. Inspect the reservation and mail history.');process.exitCode=1}
}
