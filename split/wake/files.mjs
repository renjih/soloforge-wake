import {createHash} from 'node:crypto'

export function requireThat(ok, message) {
  if (!ok) throw new Error(message)
}

export class EvidenceError extends Error {}
export function requireEvidence(ok, message) {
  if (!ok) throw new EvidenceError(message)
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

export function vault(store, run) {
  function read(sha) {
    const data = store.readBytes(run, sha)
    requireThat(data && sha256(data) === sha, 'Artifact missing or corrupt')
    return Buffer.from(data)
  }
  function write(bytes) {
    const key = sha256(bytes)
    store.saveBytes(run, key, bytes)
    read(key)
    return key
  }
  function put(files) {
    const manifest = describe(files)
    files.forEach((f, i) => store.saveBytes(run, manifest[i].sha256, decode(f)))
    verify(manifest)
    return manifest
  }
  function verify(manifest) {
    for (const entry of manifest) {
      checkName(entry.name)
      requireThat(read(entry.sha256).length === entry.size, 'Artifact size mismatch')
    }
  }
  function get(manifest) {
    return manifest.map(entry => {
      const bytes = read(entry.sha256)
      requireThat(bytes.length === entry.size, 'Artifact size mismatch')
      const text = bytes.toString('utf8')
      return {name: entry.name, ...(Buffer.from(text).equals(bytes) && !text.includes('\0') ?
        {text} : {base64: bytes.toString('base64')})}
    })
  }
  return {put, get, verify, read, write}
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

export function corrections(original, actual) {
  requireThat(Array.isArray(original) && original.length === actual.length, 'Incomplete correction')
  const changed = []
  for (const [index, entry] of actual.entries()) {
    const prior = original[index]
    requireThat(entry.name === prior?.name && /^[a-f0-9]{64}$/.test(entry.sha256) &&
      typeof prior.sha256==='string' && /^[a-fA-F0-9]{1,128}$/.test(prior.sha256) &&
      (prior.size===undefined || Number.isSafeInteger(prior.size)), 'Wrong correction target')
    if (entry.sha256 !== prior.sha256 || entry.size !== prior.size)
      changed.push({name: entry.name, was: prior.sha256, now: entry.sha256, size: entry.size})
  }
  return changed
}

// A correction only changes the metadata attached to an existing delivery.
// The receiver still has to verify the underlying bytes before using them.
export function correctionFor(request,message,declared) {
  verifyPacket(request)
  const changes=corrections(declared,request.manifest)
  if (!changes.length) return null
  const record={kind:'correction',job:request.header.id,message,original:request.digest,
    declared:declared.map(({name,size,sha256})=>({name,size,sha256})),manifest:request.manifest,changes}
  return {id:jsonHash(record),...record}
}

export function applyCorrection(observed,message,record) {
  const clean=packet(observed.header,observed.files)
  const expected=correctionFor(clean,message,observed.manifest)
  requireThat(expected && expected.id===record?.id && expected.original===record.original &&
    expected.job===record.job && record.message===message && record.kind==='correction' &&
    jsonHash(expected.changes)===jsonHash(record.changes) && jsonHash(expected.declared)===jsonHash(record.declared),
    'Correction is not for this delivery')
  return verifyPacket({...observed,manifest:record.manifest,digest:record.original})
}
