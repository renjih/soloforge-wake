import {requireThat as check} from '../wake/files.mjs'

const email = x => typeof x === 'string' && /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(x)
const id = x => typeof x === 'string' && /^[a-zA-Z0-9_-]+$/.test(x)

export function checkMailboxes({sender,receiver,folder}) {
  check(email(sender) && email(receiver) && sender!==receiver && id(folder),'Invalid private mailbox pair')
}
