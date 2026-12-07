// Loads the REAL server.js / db.js with stand-ins for express, socket.io, better-sqlite3 (Node's own SQLite) and nodemailer,
// so routes can be called in-process: call(user, method, path, body) -> { status, body, headers }.
const Module = require('module');
const fs = require('fs'),
  os = require('os'),
  path = require('path'),
  crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const ROOT = path.resolve(__dirname, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  MEDIA_DIR: path.join(tmp, 'media'),
  PUBLIC_URL: 'https://movies.example.com',
  OIDC_ISSUER: 'https://auth.example.com/app/',
  OIDC_CLIENT_ID: 'x',
  OIDC_CLIENT_SECRET: 'y',
  OIDC_ADMIN_GROUP: 'admins',
  TMDB_API_KEY: '',
  FFMPEG_HWACCEL: 'none',
  PORT: '0',
});
fs.mkdirSync(process.env.MEDIA_DIR, { recursive: true });

// better-sqlite3 on top of node:sqlite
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

// express
const routes = [];
const sent = [];
function compile(p) {
  const keys = [];
  const re = new RegExp(
    '^' +
      p
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\\\*|\*/g, '.*')
        .replace(/:(\w+)/g, (_, k) => {
          keys.push(k);
          return '([^/]+)';
        }) +
      '/?$',
  );
  return { re, keys };
}
function express() {
  const app = (req, res) => {};
  const add =
    (method) =>
    (p, ...fns) => {
      if (typeof p !== 'string' && !Array.isArray(p)) {
        fns.unshift(p);
        p = null;
      }
      routes.push({ method, path: p, ...(p && method !== 'USE' ? compile(p) : {}), fns: fns.flat() });
      return app;
    };
  Object.assign(app, {
    get: add('GET'),
    post: add('POST'),
    put: add('PUT'),
    delete: add('DELETE'),
    patch: add('PATCH'),
    use: add('USE'),
    set() {},
    options: add('OPTIONS'),
    disable() {},
    enable() {},
  });
  return app;
}
express.json = () => (req, res, next) => next();
express.static = () => (req, res, next) => next();
express.urlencoded = express.json;
class FakeIO {
  constructor() {
    this.sockets = { sockets: new Map() };
  }
  use() {}
  on() {}
  emit() {}
  to() {
    return this;
  }
  in() {
    return this;
  }
}
const stand = {
  express,
  'better-sqlite3': Database,
  'socket.io': { Server: FakeIO },
  nodemailer: {
    createTransport: (opts) => ({
      opts,
      verify: async () => true,
      sendMail: async (m) => {
        sent.push(m);
      },
    }),
  },
};
const http = require('http');
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  return Object.prototype.hasOwnProperty.call(stand, req) ? stand[req] : origLoad.call(this, req, ...rest);
};
http.createServer = () => ({
  listen() {
    return this;
  },
  close(cb) {
    cb && cb();
  },
  on() {},
  address: () => ({ port: 0 }),
});
const intervals = [];
const realSI = global.setInterval;
global.setInterval = (...a) => {
  const t = realSI(...a);
  if (t.unref) t.unref();
  intervals.push({ t, fn: a[0], ms: a[1] });
  return t;
};
require(path.join(ROOT, 'server.js'));
const db = require(path.join(ROOT, 'src', 'db.js'));

function addUser(name, { admin = false } = {}) {
  const id = Number(
    db
      .prepare('INSERT INTO users (username, is_admin, onboarded, oidc_sub) VALUES (?, ?, 1, ?)')
      .run(name, admin ? 1 : 0, 'sub-' + name).lastInsertRowid,
  );
  const token = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(
    crypto.createHash('sha256').update(token).digest('hex'),
    id,
    Date.now() + 3600e3,
  );
  return { id, token, name };
}
function call(user, method, url, body, extraHeaders) {
  return new Promise((resolve) => {
    const [p, qs] = url.split('?');
    const headers = {
      host: 'movies.example.com',
      ...(user ? { cookie: `${user.cookieName || 'vhs_session'}=${user.token}` } : {}),
      ...(extraHeaders || {}),
    };
    const req = {
      method,
      url,
      path: p,
      originalUrl: url,
      query: Object.fromEntries(new URLSearchParams(qs || '')),
      body, // Express 5: undefined when the request has no body
      headers,
      params: {},
      ip: '203.0.113.5',
      get: (h) => headers[h.toLowerCase()] || '',
      on() {},
    };
    const out = { status: 200, headers: {}, body: undefined };
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve(out);
      }
    };
    const res = {
      statusCode: 200,
      locals: {},
      status(c) {
        out.status = c;
        this.statusCode = c;
        return this;
      },
      set(k, v) {
        if (typeof k === 'object') Object.assign(out.headers, k);
        else out.headers[k] = v;
        return this;
      },
      setHeader(k, v) {
        out.headers[k] = v;
      },
      getHeader: (k) => out.headers[k],
      type(t) {
        out.headers['content-type'] = t;
        return this;
      },
      json(b) {
        out.body = JSON.parse(JSON.stringify(b));
        finish();
        return this;
      },
      send(b) {
        out.body = b;
        finish();
        return this;
      },
      end(b) {
        if (b !== undefined) out.body = b;
        finish();
      },
      write() {
        return true;
      },
      redirect(u) {
        out.status = 302;
        out.headers.location = u;
        finish();
      },
      cookie() {
        return this;
      },
      clearCookie() {
        return this;
      },
      sendFile(f) {
        out.file = f;
        finish();
      },
      on() {},
      once() {},
      headersSent: false,
    };
    const chain = routes.filter((r) =>
      r.method === 'USE' ? !r.path || p.startsWith(r.path) : r.method === method && r.re.test(p),
    );
    let i = 0;
    const next = (e) => {
      while (i < chain.length) {
        const r = chain[i++];
        if (r.method !== 'USE') {
          const m = p.match(r.re);
          req.params = Object.fromEntries(r.keys.map((k, j) => [k, decodeURIComponent(m[j + 1])]));
        }
        const fns = r.fns.slice();
        const run = (k, err) => {
          if (k >= fns.length) return next(err);
          const fn = fns[k];
          const isErr = fn.length === 4;
          try {
            if (err) {
              if (isErr) return fn(err, req, res, (e2) => run(k + 1, e2));
              return run(k + 1, err);
            }
            if (isErr) return run(k + 1);
            const r2 = fn(req, res, (e2) => run(k + 1, e2));
            if (r2 && r2.catch) r2.catch((e2) => run(k + 1, e2));
          } catch (e2) {
            run(k + 1, e2);
          }
        };
        return run(0, e);
      }
      if (!done) {
        out.status = e ? 500 : 404;
        out.body = { error: e ? String(e.message) : 'no route' };
        finish();
      }
    };
    next();
  });
}
/** Runs every repeating job the server set up with this period now, as if that much time had passed (e.g. tick(60_000)). */
const tick = (ms) => Promise.all(intervals.filter((i) => i.ms === ms).map((i) => i.fn()));
module.exports = { call, addUser, db, sent, tmp, ROOT, routes, tick };
