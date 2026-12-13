// Emails to the whole club share one pooled mail connection (at most 2 at once), so providers like Gmail don't refuse
// them for opening too many connections. When the mail settings change, the old connection is closed.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const made = [];
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'nodemailer')
    return {
      createTransport(opts) {
        const t = {
          opts,
          closed: false,
          close() {
            t.closed = true;
          },
          sendMail: async () => ({}),
        };
        made.push(t);
        return t;
      },
    };
  return realLoad.call(this, request, ...rest);
};
const { createNotifier } = require('../src/notify');
test.after(() => {
  Module._load = realLoad;
});

function notifier(store) {
  return createNotifier({
    settings: {
      get: (k, d) => (k in store ? store[k] : d),
      getSecret: () => store.pass,
      hasSecret: () => !!store.pass,
      set() {},
      setSecret() {},
    },
    env: {},
    log: { log() {}, warn() {}, error() {} },
  });
}

test('bulk emails share a pooled connection, and changing the mail settings closes the old one', async () => {
  const store = { mail: { host: 'smtp.example.com', port: 587, user: 'club@example.com' }, pass: 'secret' };
  const n = notifier(store);
  await Promise.all(
    ['a', 'b', 'c', 'd', 'e'].map((x) => n.sendEmail(`${x}@example.com`, { subject: 'Hi', text: 'Hi' })),
  );
  assert.equal(made.length, 1, 'five emails used one connection setup');
  assert.equal(made[0].opts.pool, true);
  assert.equal(made[0].opts.maxConnections, 2);

  store.mail = { ...store.mail, host: 'smtp.other.example.com' };
  await n.sendEmail('a@example.com', { subject: 'Hi', text: 'Hi' });
  assert.equal(made.length, 2, 'new settings get a new connection');
  assert.equal(made[0].closed, true, 'the old connection was closed');
  assert.equal(made[1].closed, false);
});
