'use strict';
// better-sqlite3, on top of Node's own SQLite (node:sqlite), for tests: the real one is a compiled package. Used by
// harness.js. With VHS_SQLITE_STANDIN=1 and node -r, it also stands in for require('better-sqlite3') (db-open.test.js).
const Module = require('module');
const { DatabaseSync } = require('node:sqlite');

class Stmt {
  constructor(s) {
    this.s = s;
  }
  fix(a) {
    return a.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v));
  }
  get(...a) {
    const r = this.s.get(...this.fix(a));
    return r ? { ...r } : undefined;
  }
  all(...a) {
    return this.s.all(...this.fix(a)).map((r) => ({ ...r }));
  }
  run(...a) {
    const r = this.s.run(...this.fix(a));
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }
}
class Database {
  constructor(file) {
    this.d = new DatabaseSync(file);
  }
  pragma(p) {
    try {
      return this.d.prepare(`PRAGMA ${p}`).all();
    } catch {
      this.d.exec(`PRAGMA ${p}`);
      return [];
    }
  }
  exec(sql) {
    this.d.exec(sql);
    return this;
  }
  prepare(sql) {
    return new Stmt(this.d.prepare(sql));
  }
  transaction(fn) {
    return (...a) => {
      this.d.exec('BEGIN');
      try {
        const r = fn(...a);
        this.d.exec('COMMIT');
        return r;
      } catch (e) {
        this.d.exec('ROLLBACK');
        throw e;
      }
    };
  }
  close() {
    this.d.close();
  }
}

module.exports = { Database };

if (process.env.VHS_SQLITE_STANDIN === '1') {
  const load = Module._load;
  Module._load = function (req, ...rest) {
    return req === 'better-sqlite3' ? Database : load.call(this, req, ...rest);
  };
}
