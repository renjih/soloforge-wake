// Synchronous local mutations only. A failed transition never partially commits.
export function immediate(db,fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result=fn()
    if (result?.then) throw Error('Invalid transaction')
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}
