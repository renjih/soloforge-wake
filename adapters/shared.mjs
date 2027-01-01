export function check(ok, message) {
  if (!ok) throw Error(message)
}
export function messageText(text, files = []) {
  check(Array.isArray(files) && !files.length, 'This endpoint accepts text only')
  check(typeof text === 'string' && text.trim() && text.isWellFormed(), 'Expected nonempty text')
  return text
}
export function sessionId(id) {
  check(typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id),
    'Expected an explicit session UUID')
  return id
}
export function sameSession(id, expected) {
  sessionId(id)
  check(!expected || expected === id, 'Client returned a different session')
  return id
}
export function parse(value) {
  try { return JSON.parse(value) } catch { throw Error('Invalid client response') }
}
