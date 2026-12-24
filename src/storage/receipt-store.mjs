import {DatabaseSync} from 'node:sqlite'

// Use a single local database for all ingress paths. The same logical result
// must never be recorded twice, including after an event-ID change or restart.
export class ReceiptStore{
  constructor(path){
    this.db=new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS wake_receipts (
        workspace TEXT NOT NULL, conversation TEXT NOT NULL, project TEXT NOT NULL,
        run TEXT NOT NULL, ask TEXT NOT NULL, message TEXT NOT NULL, origin TEXT NOT NULL,
        first_seen TEXT NOT NULL, PRIMARY KEY(workspace,conversation,project,run),
        UNIQUE(workspace,conversation,message), UNIQUE(workspace,conversation,ask))`)
  }
  close(){this.db.close()}
  insert(ref,ask,message,source,now){
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const write=this.db.prepare('INSERT INTO wake_receipts VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(...ref,ask,message,source,now)
      const stored=this.db.prepare('SELECT ask,message,origin FROM wake_receipts WHERE workspace=? AND conversation=? AND project=? AND run=?').get(...ref)
      this.db.exec('COMMIT')
      return {inserted:write.changes===1,stored}
    }catch(e){this.db.exec('ROLLBACK');throw e}
  }
}
