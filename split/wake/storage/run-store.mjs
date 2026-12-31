import {DatabaseSync} from 'node:sqlite'
import {immediate} from './transaction.mjs'

// Both versions share a uniqueness constraint. A run can have only one owner.
// The original JSON layout and table are retained. No migration on open.
export class RunStore{
  #db
  #owner
  #readOnly
  #select
  #update
  #saveObject
  #readObject
  constructor(path,owner,{artifacts=false,readOnly=false}={}){
    this.#owner=owner
    this.#readOnly=!!readOnly
    this.#db=this.#readOnly?new DatabaseSync(path,{readOnly:true}):new DatabaseSync(path)
    try{
      if(this.#readOnly){
        this.#db.exec(`PRAGMA busy_timeout=${artifacts?6000:2000}`)
        this.#select=this.#db.prepare('SELECT entry FROM runs WHERE id=?')
        if(artifacts)
          this.#readObject=this.#db.prepare('SELECT bytes FROM objects WHERE run=? AND sha=?')
      }else{
        // An artifact commit also flushes the original files. Give a concurrent
        // reader time to finish that commit without weakening FULL durability.
        this.#db.exec(`PRAGMA busy_timeout=${artifacts?6000:2000};
          CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, entry TEXT NOT NULL)`)
        this.#select=this.#db.prepare('SELECT entry FROM runs WHERE id=?')
        this.#update=this.#db.prepare('UPDATE runs SET entry=? WHERE id=?')
        if(artifacts){
          this.#db.exec(`PRAGMA synchronous=FULL;
          CREATE TABLE IF NOT EXISTS objects(
            run TEXT NOT NULL, sha TEXT NOT NULL, bytes BLOB NOT NULL,
            PRIMARY KEY(run,sha)) WITHOUT ROWID`)
          this.#saveObject=this.#db.prepare('INSERT INTO objects VALUES (?,?,?) ON CONFLICT DO NOTHING')
          this.#readObject=this.#db.prepare('SELECT bytes FROM objects WHERE run=? AND sha=?')
        }
      }
    }catch(error){
      this.#db.close()
      throw error
    }
  }
  close(){this.#db.close()}
  create(s,prepare){
    if(this.#readOnly)throw Error('Read-only database')
    if(s.owner!==this.#owner)throw Error('Run type mismatch')
    return immediate(this.#db,()=>{
      prepare?.(s)
      this.#db.prepare('INSERT INTO runs VALUES(?,?)').run(s.run,JSON.stringify(s))
    })
  }
  saveBytes(run,sha,bytes){
    if(this.#readOnly)throw Error('Read-only database')
    if(!this.#db.isTransaction)throw Error('Files must be committed with their record')
    this.#saveObject.run(run,sha,bytes)
  }
  readBytes(run,sha){
    return this.#readObject.get(run,sha)?.bytes
  }
  list(project){
    if(typeof project!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(project))throw Error('Invalid project')
    return this.#db.prepare('SELECT entry FROM runs').all().map(r=>JSON.parse(r.entry))
      .filter(s=>s.project===project&&s.owner===this.#owner)
  }
  #read({run,project}){
    const record=this.#select.get(run)
    const s=record&&JSON.parse(record.entry)
    if(!s||s.run!==run||s.project!==project||s.owner!==this.#owner)throw Error('Relay evidence or scope conflict')
    return {s,before:record.entry}
  }
  get(ref){return this.#read(ref).s}
  update(ref,change){
    if(this.#readOnly)throw Error('Read-only database')
    return immediate(this.#db,()=>{
      const {s,before}=this.#read(ref),result=change(s)
      if(s.run!==ref.run||s.project!==ref.project||s.owner!==this.#owner)
        throw Error('Invalid transaction')
      const entry=JSON.stringify(s)
      if(entry!==before)this.#update.run(entry,s.run)
      return result
    })
  }
}
