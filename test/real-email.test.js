// One of the app's real emails, built by the real nodemailer package (the other tests use a stand-in for it). Nothing
// is sent: nodemailer's "stream" transport writes the finished message to memory, and the test reads it back. This is
// what checks a nodemailer upgrade: the sender's name, the subject and text with its settings link, the "Unsubscribe"
// header mail apps show, and the calendar invite attachment.
//
// Where it runs: on GitHub (the CI installs the packages). Without them it skips itself, except on CI, where missing
// packages are a failure.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
let nodemailer = null,
  notReady = '';
try {
  nodemailer = require(require.resolve('nodemailer', { paths: [ROOT] }));
} catch (e) {
  notReady = e.message.split('\n')[0];
}
const skip = notReady && !process.env.CI ? `nodemailer isn't installed (${notReady})` : false;

test('a real email, built by the real nodemailer', { skip }, async () => {
  assert.equal(notReady, '', `On CI the app's packages must be installed: ${notReady}`);
  const { createNotifier } = require('../src/notify');

  const built = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  let raw = '';
  const notifier = createNotifier({
    settings: { get: (_k, d) => d, getSecret: () => '', hasSecret: () => false, set() {}, setSecret() {} },
    env: {
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '587',
      SMTP_USER: 'club@example.com',
      SMTP_PASSWORD: 'app password',
      SMTP_FROM_NAME: 'VHS Club',
    },
    publicUrl: 'https://club.example',
    log: { log() {}, warn() {}, error() {} },
    // the app's own message, handed to the real nodemailer, which builds it but doesn't send it
    makeTransport: () => ({
      sendMail: async (msg) => {
        const info = await built.sendMail(msg);
        raw = info.message.toString('utf8');
        return info;
      },
    }),
  });

  const ics = 'BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nSUMMARY:Movie night\nEND:VEVENT\nEND:VCALENDAR\n';
  await notifier.sendEmail('member@example.com', {
    subject: 'VHS Club: Heat is ready',
    text: 'Heat is ready to watch.',
    attachments: [
      { filename: 'watch-night.ics', content: ics, contentType: 'text/calendar; charset=utf-8; method=PUBLISH' },
    ],
  });

  // Email wraps long lines: headers continue on an indented next line, and body lines may end in a soft break ("=").
  // Unwrap both before checking, so the test doesn't depend on where nodemailer chose to wrap.
  const [rawHead] = raw.split('\n\n');
  const head = rawHead.replace(/\n[ \t]+/g, ' ');
  const all = raw.replace(/=\n/g, '').replace(/\n[ \t]+/g, ' ');
  assert.match(head, /^From: "?VHS Club"? <club@example\.com>$/m, 'from the club, with its name');
  assert.match(head, /^To: member@example\.com$/m);
  assert.match(head, /^Subject: VHS Club: Heat is ready$/m);
  assert.match(head, /^List-Unsubscribe: <https:\/\/club\.example\/#\/me>/m, 'the "Unsubscribe" link mail apps show');
  assert.match(all, /Heat is ready to watch\./);
  assert.match(all, /Turn them off in My settings: https:\/\/club\.example\/#\/me/, 'the settings link at the end');
  assert.match(all, /Content-Type: text\/calendar;[^\n]*method=PUBLISH/i, 'the calendar invite');
  assert.match(all, /filename="?watch-night\.ics"?/);

  // a refused login still becomes the friendly message
  const refusing = createNotifier({
    settings: { get: (_k, d) => d, getSecret: () => '', hasSecret: () => false, set() {}, setSecret() {} },
    env: { SMTP_HOST: 'smtp.example.com', SMTP_USER: 'club@example.com', SMTP_PASSWORD: 'x' },
    log: { log() {}, warn() {}, error() {} },
    makeTransport: () => ({
      sendMail: async () => {
        throw Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 });
      },
    }),
  });
  await assert.rejects(refusing.sendEmail('member@example.com', { subject: 's', text: 't' }), /rejected the login/);
});
