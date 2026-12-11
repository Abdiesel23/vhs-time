// BACKUP_EMAIL_ADMINS=no: backups work as usual, and nobody is emailed about them.
process.env.SMTP_HOST = 'smtp.example.com';
process.env.SMTP_USER = 'club@example.com';
process.env.SMTP_PASSWORD = 'app password';
process.env.BACKUP_EMAIL_ADMINS = 'no';
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser, db, sent } = require('./helpers/harness');

test('switched off: the backup is saved, and no email goes out', async () => {
  const ann = addUser('Ann', { admin: true });
  db.prepare("UPDATE users SET contact_email = 'ann@example.com', notify_email = 1").run();
  sent.length = 0;
  assert.equal((await call(ann, 'POST', '/api/admin/backups')).status, 200);
  await new Promise((res) => setTimeout(res, 50));
  assert.deepEqual(
    sent.filter((m) => /backup/i.test(String(m.subject))),
    [],
  );
});
