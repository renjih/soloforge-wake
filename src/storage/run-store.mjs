import {DatabaseSync} from 'node:sqlite'

// Both versions share a uniqueness constraint. A run can have only one owner.
// The original JSON layout and table are retained. No migration on open.
export class RunStore{
  #db
  #owner
  constructor(path,owner){
    this.#owner=owner
    this.#db=new DatabaseSync(path)
    this.#db.exec('PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, entry TEXT NOT NULL)')
  }
  close(){this.#db.close()}
  create(s){
    if(s.owner!==this.#owner)throw Error('Run type mismatch')
    this.#db.prepare('INSERT INTO runs VALUES(?,?)').run(s.run,JSON.stringify(s))
  }
  list(project){
    if(typeof project!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(project))throw Error('Invalid project')
    return this.#db.prepare('SELECT entry FROM runs').all().map(r=>JSON.parse(r.entry))
      .filter(s=>s.project===project&&s.owner===this.#owner)
  }
  get({run,project}){
    const record=this.#db.prepare('SELECT entry FROM runs WHERE id=?').get(run)
    const s=record&&JSON.parse(record.entry)
    if(!s||s.run!==run||s.project!==project||s.owner!==this.#owner)throw Error('Relay evidence or scope conflict')
    return s
  }
  // No I/O, promises or external writes in this callback.
  update(ref,change){
    this.#db.exec('BEGIN IMMEDIATE')
    try{
      const s=this.get(ref),result=change(s)
      if(result?.then||s.run!==ref.run||s.project!==ref.project||s.owner!==this.#owner)
        throw Error('Invalid transaction')
      this.#db.prepare('UPDATE runs SET entry=? WHERE id=?').run(JSON.stringify(s),s.run)
      this.#db.exec('COMMIT')
      return result
    }catch(error){this.#db.exec('ROLLBACK');throw error}
  }
}
