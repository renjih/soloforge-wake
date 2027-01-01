// One private mailbox per endpoint and peer. The default never writes to disk.
// The wire string is immutable. Keep it even if a notification or callback fails.
export function mailbox(path) {
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      PRAGMA busy_timeout=2000;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS wake_mail (
        id TEXT PRIMARY KEY, direction TEXT NOT NULL, parent TEXT,
        digest TEXT NOT NULL, wire TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS wake_parent ON wake_mail(parent);
    `)
    const add = db.prepare(`INSERT INTO wake_mail(id,direction,parent,digest,wire)
      VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
    const entry = db.prepare('SELECT * FROM wake_mail WHERE id=?')
    const meta = db.prepare('SELECT digest,direction,done,parent FROM wake_mail WHERE id=?')
    const finish = db.prepare('UPDATE wake_mail SET done=1 WHERE id=? AND done=0')
    const pending = db.prepare('SELECT id FROM wake_mail WHERE direction=? AND done=0 ORDER BY rowid')
    const replies = db.prepare('SELECT id FROM wake_mail WHERE parent=? ORDER BY rowid')
    return {
      put(direction, value, wire) {
        const {id,inReplyTo} = value.header
        if (add.run(id,direction,inReplyTo,value.digest,wire).changes) return true
        const prior = meta.get(id)
        if (prior.direction !== direction || prior.digest !== value.digest)
          throw Error('Conflicting delivery ID')
        return false
      },
      entry: id => entry.get(id),
      meta: id => meta.get(id),
      finish: id => Boolean(finish.run(id).changes),
      pending: direction => pending.all(direction).map(row => row.id),
      replies: parent => replies.all(parent).map(row => row.id),
      close: () => db.close()
    }
  } catch (error) {
    db.close()
    throw error
  }
}
