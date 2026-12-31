import {finishTurn,prompt} from './turn-protocol.mjs'
import {createAppPort} from '../../connectors/gemini-app.mjs'
export {startGateway} from '../../connectors/gemini-app.mjs'

function render(claim,ticket,folder) {
  const {offer}=ticket
  const name='SFW3-'+offer+'-FINAL.json'
  return prompt(claim.request,{privateSave:[
    'Begin only before '+new Date(ticket.until).toISOString()+'. Finish before '+new Date(claim.request.header.deadline).toISOString()+'.',
    'The only authorized tool action after pickup is saving one private final file in the approved Drive folder with ID '+folder+'.',
    'Save as '+name+' with the outer envelope {"final":true,"offer":"'+offer+'","answer":<the complete answer object>}.',
    'Do not create another copy or change permissions. Respect any mandatory confirmation. Do not use any other tools.'
  ].join(' ')})
}
export function geminiAppPort(options) {
  return createAppPort(options, {finishTurn,render})
}
