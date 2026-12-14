// The one test that runs the app with its real packages (Express, Socket.IO, better-sqlite3), the way the container
// does: it starts server.js for real on a spare port with empty folders, makes real HTTP requests, and stops it with
// a real stop signal. The other tests use stand-ins for those packages (test/helpers/harness.js), so this catches
// what they can't: start-up and shutdown, static files and their cache headers, request size limits, and a package
// update that changes how something behaves.
//
// Where it runs: on GitHub (the CI workflow installs the packages). Without them installed (npm install) it skips
// itself, except on CI, where missing packages are a failure.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  os = require('os'),
  path = require('path'),
  net = require('net'),
  crypto = require('crypto'),
  { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function packagesReady() {
  try {
    for (const p of ['express', 'socket.io', 'better-sqlite3']) require.resolve(p, { paths: [ROOT] });
    const Database = require(require.resolve('better-sqlite3', { paths: [ROOT] }));
    new Database(':memory:').close(); // the database driver's compiled part is there too
    return '';
  } catch (e) {
    return e.message.split('\n')[0];
  }
}
const notReady = packagesReady();
const skip = notReady && !process.env.CI ? `the app's packages aren't installed (${notReady})` : false;

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

test(
  'the real server starts, serves, refuses what it should, and stops cleanly',
  { skip, timeout: 60_000 },
  async (t) => {
    assert.equal(notReady, '', `On CI the app's packages must be installed: ${notReady}`);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-real-'));
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const env = {
      ...process.env,
      PORT: String(port),
      DATA_DIR: path.join(tmp, 'data'),
      MEDIA_DIR: path.join(tmp, 'media'),
      LIBRARY_DIR: path.join(tmp, 'library'),
      PUBLIC_URL: base,
      OIDC_ISSUER: 'https://127.0.0.1:9/', // never contacted: nobody signs in through it here
      OIDC_CLIENT_ID: 'test',
      OIDC_CLIENT_SECRET: 'test',
      OIDC_ADMIN_GROUP: 'admins',
      TMDB_API_KEY: '',
      FFMPEG_HWACCEL: 'none',
      AUTO_CLEANUP: 'true',
    };
    for (const k of ['SMTP_HOST', 'DISCORD_WEBHOOK_URL', 'RADARR_URL', 'TRUST_PROXY', 'REAL_IP_HEADER']) delete env[k];

    let out = '';
    const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
    t.after(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const log = () => `\n--- server output ---\n${out.slice(-3000)}`;

    // start-up: wait until it answers
    const until = Date.now() + 30_000;
    for (;;) {
      if (child.exitCode !== null)
        assert.fail(`The server stopped during start-up (exit code ${child.exitCode}).${log()}`);
      try {
        if ((await fetch(base + '/')).ok) break;
      } catch {
        /* not listening yet */
      }
      if (Date.now() > until) assert.fail(`The server didn't start within 30 seconds.${log()}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.match(out, /is running on/, `start-up message${log()}`);

    const ourSite = { Origin: base, 'Content-Type': 'application/json' };
    let cookie = ''; // set once a member is signed in, below
    let scriptsTag = ''; // from the page, below

    await t.test('the page, with security headers and the current files', async () => {
      const r = await fetch(base + '/');
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type'), /text\/html/);
      assert.equal(r.headers.get('cache-control'), 'no-cache');
      assert.match(r.headers.get('content-security-policy') || '', /default-src 'self'/);
      assert.equal(r.headers.get('x-frame-options'), 'DENY');
      const html = await r.text();
      assert.match(html, /href="\/style\.css\?v=[0-9a-f]+"/, 'the stylesheet is tagged by its contents');
      const tagged = /src="\/js\/([0-9a-f]{10})\/main\.js"/.exec(html);
      assert.ok(tagged, 'the scripts are under a tag made from their contents');
      scriptsTag = tagged[1];
    });

    await t.test('static files and how long browsers keep them', async () => {
      const css = await fetch(base + '/style.css');
      assert.equal(css.status, 200);
      assert.match(css.headers.get('content-type'), /text\/css/);
      const font = await fetch(base + '/fonts/inter-400.woff');
      assert.equal(font.status, 200);
      assert.equal(font.headers.get('cache-control'), 'private, max-age=2592000');
      const sw = await fetch(base + '/sw.js');
      assert.equal(sw.status, 200);
      assert.equal(sw.headers.get('cache-control'), 'no-cache');
      const mod = await fetch(`${base}/js/${scriptsTag}/home.js`);
      assert.equal(mod.status, 200);
      assert.match(mod.headers.get('content-type'), /javascript/, 'browsers only run modules sent as JavaScript');
      assert.equal(mod.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      assert.match(await mod.text(), /export function showSavedReview/);
      const older = await fetch(base + '/js/0123456789/home.js');
      assert.equal(older.status, 200);
      assert.equal(older.headers.get('cache-control'), 'no-cache');
      const outside = await fetch(`${base}/js/${scriptsTag}/..%2F..%2Fserver.js`);
      assert.notEqual(outside.status, 200, 'nothing outside the js folder');
      assert.doesNotMatch(await outside.text(), /require\(/);
      const plain = await fetch(base + '/js/main.js');
      assert.equal(plain.status, 200);
      assert.equal(plain.headers.get('cache-control'), 'no-cache');
    });

    await t.test('signed out, unknown and cross-site requests are refused', async () => {
      const state = await fetch(base + '/api/state');
      assert.equal(state.status, 401);
      assert.ok((await state.json()).error);
      const unknown = await fetch(base + '/api/no-such-thing');
      assert.equal(unknown.status, 404);
      const cross = await fetch(base + '/api/me/prefs', {
        method: 'PUT',
        headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(cross.status, 403, 'a change sent from another site is blocked');
    });

    await t.test('broken or oversized request bodies are refused', async () => {
      const broken = await fetch(base + '/api/me/prefs', { method: 'PUT', headers: ourSite, body: '{"not json' });
      assert.equal(broken.status, 400);
      const big = await fetch(base + '/api/me/prefs', {
        method: 'PUT',
        headers: ourSite,
        body: JSON.stringify({ filler: 'x'.repeat(200_000) }),
      });
      assert.equal(big.status, 413, 'more than 100 KB is refused');
    });

    await t.test('a signed-in member gets their page state from the real database', async () => {
      const Database = require(require.resolve('better-sqlite3', { paths: [ROOT] }));
      const dbFile = path.join(
        env.DATA_DIR,
        fs.readdirSync(env.DATA_DIR).find((f) => f.endsWith('.db')),
      );
      const db = new Database(dbFile);
      const token = crypto.randomBytes(16).toString('hex');
      const id = Number(
        db
          .prepare(
            "INSERT INTO users (username, is_admin, onboarded, oidc_sub, active) VALUES ('RealTest', 0, 1, 'sub-real', 1)",
          )
          .run().lastInsertRowid,
      );
      db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(
        crypto.createHash('sha256').update(token).digest('hex'),
        id,
        Date.now() + 3600e3,
      );
      db.close();
      cookie = `vhs_session=${token}`;
      const r = await fetch(base + '/api/state', { headers: { Cookie: cookie } });
      assert.equal(r.status, 200);
      const s = await r.json();
      assert.equal(s.me.username, 'RealTest');
      assert.ok(Array.isArray(s.members));
    });

    // Express 5 changed these: request bodies, async errors, route matching, hidden folders, cookies, HEAD requests
    await t.test('Express 5: a change sent with no body at all is handled, not a server error', async () => {
      const r = await fetch(base + '/api/me/prefs', { method: 'PUT', headers: { Origin: base, Cookie: cookie } });
      assert.ok(r.status < 500, `status ${r.status}`);
      assert.match(r.headers.get('content-type'), /json/);
    });

    await t.test('Express 5: an error thrown in an async route becomes a proper error reply', async () => {
      const r = await fetch(base + '/img/poster?u=' + encodeURIComponent('https://not-a-poster-site.example/x.jpg'), {
        headers: { Cookie: cookie },
      });
      assert.equal(r.status, 404);
      assert.deepEqual(await r.json(), { error: 'No poster' });
    });

    await t.test('Express 5: routes with a dot and a query string still match', async () => {
      const r = await fetch(base + '/api/week/watch-night.ics?n=2', { headers: { Cookie: cookie } });
      assert.equal(r.status, 404, 'no watch night yet, so the route answers "none planned"');
      assert.match((await r.json()).error, /no watch night planned/);
    });

    await t.test('Express 5: the video player script is served from the packages', async () => {
      const r = await fetch(base + '/vendor/hls.js');
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type'), /javascript/);
      assert.ok((await r.text()).length > 100_000, 'the whole library');
    });

    await t.test('Express 5: HEAD requests and signing out (the cookie is cleared)', async () => {
      const head = await fetch(base + '/', { method: 'HEAD' });
      assert.equal(head.status, 200);
      const out = await fetch(base + '/api/logout', { method: 'POST', headers: { Origin: base, Cookie: cookie } });
      assert.ok(out.status < 400, `status ${out.status}`);
      assert.match(out.headers.get('set-cookie') || '', /vhs_session=;.*Expires=Thu, 01 Jan 1970/i);
      const after = await fetch(base + '/api/state', { headers: { Cookie: cookie } });
      assert.equal(after.status, 401, 'the old session no longer works');
    });

    await t.test('live connections: our site may connect, another site may not', async () => {
      const ours = await fetch(base + '/socket.io/?EIO=4&transport=polling', { headers: { Origin: base } });
      assert.equal(ours.status, 200);
      assert.match(await ours.text(), /^0\{/, 'the live-connection handshake');
      const theirs = await fetch(base + '/socket.io/?EIO=4&transport=polling', {
        headers: { Origin: 'https://evil.example' },
      });
      assert.notEqual(theirs.status, 200, 'another site is turned away');
    });

    // shutdown: a real stop signal, as Docker sends on Compose Down
    child.kill('SIGTERM');
    const done = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 10_000))]);
    assert.ok(done, `The server didn't stop within 10 seconds of the stop signal.${log()}`);
    assert.equal(done.code, 0, `It stops cleanly (exit code 0).${log()}`);
    assert.doesNotMatch(out, /TypeError|ReferenceError|Unhandled|uncaught/i, `no errors in the server output${log()}`);
  },
);
