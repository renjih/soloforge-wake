import {createHash} from 'node:crypto'

export function requireThat(ok, message) {
  if (!ok) throw new Error(message)
}

export const sha256 = data => createHash('sha256').update(data).digest('hex')
export const jsonHash = value => sha256(JSON.stringify(value))

// Paths are never supplied to a shell. Logical filenames survive transfer to Windows.
function checkName(name) {
  requireThat(typeof name === 'string' && name.length > 0 &&
    name === name.normalize('NFC') && name.split('/').every(part =>
      part && Buffer.byteLength(part)<=255 && !/[\x00-\x1f<>:"\\|?*]|[ .]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)),
  'Invalid artifact name')
}

export function decode(file) {
  const {text, base64} = file
  requireThat((typeof text === 'string') !== (typeof base64 === 'string'), 'Supply text or base64')
  const bytes = text !== undefined ? Buffer.from(text, 'utf8') : Buffer.from(base64, 'base64')
  requireThat((text !== undefined ? bytes.toString('utf8') === text : bytes.toString('base64') === base64),
    'Lossy file encoding')
  return bytes
}

export function describe(files) {
  requireThat(Array.isArray(files), 'Expected a file list')
  const seen = new Set()
  const dirs = new Set()
  return files.map(file => {
    checkName(file.name)
    const key = file.name.toLowerCase()
    requireThat(!seen.has(key) && !dirs.has(key), 'Duplicate artifact')
    for (let i=key.indexOf('/');i!==-1;i=key.indexOf('/',i+1)) {
      const parent=key.slice(0,i)
      requireThat(!seen.has(parent),'A file cannot contain another file')
      dirs.add(parent)
    }
    seen.add(key)
    const b = decode(file)
    const item = {name: file.name, size: b.length, sha256: sha256(b)}
    requireThat((file.sha256 === undefined || file.sha256 === item.sha256) &&
      (file.size === undefined || file.size === item.size), 'Artifact digest mismatch')
    return item
  })
}

// Bind the wire manifest to the exact final file bytes, including newlines and binary data.
export function packet(header, files) {
  const manifest = describe(files)
  const envelope = {header, manifest}
  return {...envelope, digest: jsonHash(envelope), files}
}

export function verifyPacket(value) {
  const expected = packet(value.header, value.files)
  requireThat(value.digest === expected.digest && jsonHash(value.manifest) === jsonHash(expected.manifest),
    'Wire manifest mismatch')
  return value
}
