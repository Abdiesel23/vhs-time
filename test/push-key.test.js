// The notification key: made only on first start. A damaged one is set aside and replaced (pages then sign devices up
// again by themselves); one that can't be read is never overwritten, and notifications stay off until it's fixed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadKeys, createPush } = require('../src/push');

const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-vapid-'));
const quiet = () => {
  const said = { warn: [], error: [] };
  return { said, log: { warn: (m) => said.warn.push(m), error: (m) => said.error.push(m), log() {} } };
};
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

test('first start makes the key; later starts read the same one', () => {
  const dir = fresh();
  dirs.push(dir);
  const a = loadKeys(dir, quiet().log);
  const b = loadKeys(dir, quiet().log);
  assert.ok(a && a.jwk.d);
  assert.deepEqual(b, a);
  assert.equal(fs.statSync(path.join(dir, '.vapid.json')).mode & 0o777, 0o600);
});

test('a damaged key file is set aside, replaced, and the log says so', () => {
  const dir = fresh();
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, '.vapid.json'), '{"jwk": {"d": "not a key"');
  const { said, log } = quiet();
  const k = loadKeys(dir, log);
  assert.ok(k && k.jwk.d);
  const aside = fs.readdirSync(dir).filter((f) => f.startsWith('.vapid.json.damaged-'));
  assert.equal(aside.length, 1, 'the old file is kept');
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), '{"jwk": {"d": "not a key"');
  assert.match(said.warn.join(' '), /was damaged, so a new one was made/);
});

test("a key file that can't be read is left alone, and notifications stay off", async () => {
  const dir = fresh();
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, '.vapid.json')); // reading it fails (EISDIR), like a permission problem would
  const { said, log } = quiet();
  assert.equal(loadKeys(dir, log), null);
  assert.ok(fs.statSync(path.join(dir, '.vapid.json')).isDirectory(), 'not replaced');
  assert.match(
    said.error.join(' '),
    /Phone notifications are off: can't read the notification key, .*It wasn't replaced/,
  );

  const push = createPush({ db: { prepare: () => assert.fail('nothing is read or sent') }, dataDir: dir, log });
  assert.equal(push.on(), false);
  assert.equal(push.publicKey(), null);
  assert.throws(() => push.save(1, {}), /Phone notifications are off on the server/);
  assert.deepEqual(await push.send([1], { title: 'Hi' }), { sent: 0, failed: 0, gone: 0 });
});

test('a key file that reads fine but holds no usable key is treated as damaged too', () => {
  const dir = fresh();
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, '.vapid.json'), JSON.stringify({ jwk: { d: 'x', x: 'y', y: 'z' } }));
  const { said, log } = quiet();
  const k = loadKeys(dir, log);
  assert.notEqual(k.jwk.d, 'x', 'a real key now');
  assert.match(said.warn.join(' '), /was damaged/);
});
