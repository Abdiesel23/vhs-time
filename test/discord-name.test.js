// Discord turns down webhook names containing "clyde" or "discord" (any case), or longer than 80 characters. Posts
// then go out without a name (Discord shows the webhook's own name) instead of every post failing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDiscord } = require('../src/discord');

const HOOK = 'https://discord.com/api/webhooks/123456789012/' + 'a'.repeat(60);
function discordFor(clubName) {
  const sent = [];
  const d = createDiscord({
    clubName,
    settings: { get: (k, def) => def, set() {}, getSecret: () => HOOK, setSecret() {} },
    fetchImpl: async (url, opts) => {
      sent.push(JSON.parse(opts.body));
      return { ok: true, status: 200 };
    },
    log: { warn() {} },
    env: {},
  });
  return { d, sent };
}

test('an ordinary club name is used', async () => {
  const { d, sent } = discordFor('VHS Time');
  await d.test();
  assert.ok(await d.post('voting', { title: 'Genre voting is open', text: 'Vote!' }));
  assert.deepEqual(
    sent.map((p) => p.username),
    ['VHS Time', 'VHS Time'],
  );
});

test('a name Discord would refuse is left off, for the test and for posts', async () => {
  for (const clubName of ['Discord Movie Night', 'The CLYDE club']) {
    const { d, sent } = discordFor(clubName);
    await d.test();
    await d.post('voting', { title: 'Genre voting is open', text: 'Vote!' });
    assert.deepEqual(
      sent.map((p) => 'username' in JSON.parse(JSON.stringify(p))),
      [false, false],
      clubName,
    );
    assert.match(
      sent[0].embeds[0].title,
      new RegExp(`^${clubName} is connected$`),
      'the message itself still names the club',
    );
  }
});

test('a long name is shortened to 80 characters', async () => {
  const { d, sent } = discordFor('M'.repeat(120));
  await d.test();
  assert.equal(sent[0].username, 'M'.repeat(80));
});
