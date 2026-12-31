import {finishTurn,prompt,turnSchema} from './turn-protocol.mjs'
import {createMemberPort} from '../../connectors/member-port.mjs'

const codec = {
  finishTurn, prompt, turnSchema,
  isProbe: request => request.header.stage.endsWith('Check'),
  attemptOf: request => request.header.attempt
}
export function memberPort(options, offline) {
  return createMemberPort(options, offline, codec)
}
