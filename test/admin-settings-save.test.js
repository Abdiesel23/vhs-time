// Settings' Save sends every card at once: a value refused in any card saves nothing at all (not some cards and not
// others). And email passwords are saved as typed, except Google's grouped app passwords, which lose their spaces.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { call, addUser, db, tmp, ROOT } = require('./helpers/harness');
const { createSettings } = require(path.join(ROOT, 'src', 'settings.js'));

const ann = addUser('Ann', { admin: true });
const secrets = createSettings(db, { dataDir: path.join(tmp, 'data') });
const get = async () => (await call(ann, 'GET', '/api/admin/settings')).body;
const everything = (over = {}) => ({
  discord: { invite: 'https://discord.gg/abc123', webhook: '', ping: false, events: {} },
  mail: {
    host: 'smtp.example.com',
    port: 587,
    secure: false,
    user: 'club@example.com',
    from: 'club@example.com',
    fromName: 'VHS Time',
  },
  password: 'hunter two three',
  timing: { voteHours: 48, pickHours: 48, remindHoursBefore: 12 },
  video: { maxMbps: 8, maxHeight: 1080, ladder: true },
  ...over,
});

test('a refused value in one card saves nothing from any card', async () => {
  const before = await get();
  for (const [what, bad, why] of [
    [
      'the last card',
      { timing: { voteHours: 48, pickHours: 10, remindHoursBefore: 12 } },
      /The reminder must come before the deadline/,
    ],
    ['a middle card', { video: { maxMbps: 8, maxHeight: 1234 } }, /Pick a maximum size from the list/],
    ['the email card', { mail: { host: 'smtp example com', port: 587 } }, /Enter the SMTP server address/],
  ]) {
    const r = await call(ann, 'PUT', '/api/admin/settings', everything(bad));
    assert.equal(r.status, 400, what);
    assert.match(r.body.error, why, what);
    const after = await get();
    assert.deepEqual(after.discord.invite, before.discord.invite, `${what}: Discord (saved first) unchanged`);
    assert.deepEqual(after.mail, before.mail, `${what}: email unchanged`);
    assert.equal(secrets.getSecret('mail.pass'), '', `${what}: no password saved`);
    assert.deepEqual(after.timing, before.timing, `${what}: timing unchanged`);
    assert.deepEqual(after.video, before.video, `${what}: video unchanged`);
  }
});

test('when every card is fine, everything is saved', async () => {
  const r = await call(ann, 'PUT', '/api/admin/settings', everything());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = await get();
  assert.equal(s.discord.invite, 'https://discord.gg/abc123');
  assert.equal(s.mail.host, 'smtp.example.com');
  assert.equal(s.mail.hasPassword, true);
  assert.deepEqual(s.timing, { voteHours: 48, pickHours: 48, remindHoursBefore: 12, endEarly: true }); // not sent: kept on
  assert.equal(s.video.maxHeight, 1080);
});

test('email passwords are saved as typed; only Google app passwords lose their spaces', async () => {
  const save = (password) => call(ann, 'PUT', '/api/admin/settings', { mail: everything().mail, password });
  await save('hunter two three');
  assert.equal(secrets.getSecret('mail.pass'), 'hunter two three', 'spaces kept');
  await save('abcd efgh ijkl mnop');
  assert.equal(secrets.getSecret('mail.pass'), 'abcdefghijklmnop', 'a Google app password, as Google shows it');
  await save(' ABCD  EFGH IJKL MNOP ');
  assert.equal(secrets.getSecret('mail.pass'), 'ABCDEFGHIJKLMNOP');
  await save('abcd efgh ijkl mnop2');
  assert.equal(secrets.getSecret('mail.pass'), 'abcd efgh ijkl mnop2', 'not that shape: as typed');
});
