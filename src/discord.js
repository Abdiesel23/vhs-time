'use strict';
// Posts club updates to a Discord channel through a webhook (Server Settings > Integrations > Webhooks).
// One-way: the website stays the place where people vote and pick; Discord is where they hear about it.

const WEBHOOK_RE =
  /^https:\/\/(?:(?:ptb|canary)\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,120}$/;
const INVITE_RE =
  /^https:\/\/(?:discord\.gg\/[A-Za-z0-9-]{2,40}|(?:www\.)?discord\.com\/invite\/[A-Za-z0-9-]{2,40})\/?$/;

const EVENTS = {
  voting: 'Genre voting opens',
  turn: 'Whose turn it is to pick',
  picked: 'A movie is picked',
  ready: 'The movie is ready to watch (with the watch night)',
  recap: 'Round recap (average score) when a round ends',
};
// On by default: as soon as there is a webhook (here or in .env), club updates are posted. The admin can switch it off.
const DEFAULTS = {
  enabled: true,
  invite: '',
  ping: false,
  events: Object.fromEntries(Object.keys(EVENTS).map((k) => [k, true])),
};

function createDiscord({
  settings,
  fetchImpl = (...a) => fetch(...a),
  log = console,
  clubName = 'VHS Time',
  env = process.env,
}) {
  let last = null; // { ok, at, error } for the admin status card
  // Discord refuses webhook names that contain "clyde" or "discord" (any case) or are longer than 80 characters, which
  // would turn down every post. Then the name is left off and Discord uses the name the webhook was given in Discord.
  const name = String(clubName || '')
    .trim()
    .slice(0, 80);
  const postAs = name && !/clyde|discord/i.test(name) ? name : undefined;
  // DISCORD_WEBHOOK_URL / DISCORD_INVITE in .env win over what is saved in the app (the Settings page then shows them read-only)
  const envWebhook = String(env.DISCORD_WEBHOOK_URL || '').trim();
  const envInvite = String(env.DISCORD_INVITE || '').trim();
  if (envWebhook && !WEBHOOK_RE.test(envWebhook))
    log.warn &&
      log.warn(
        'DISCORD_WEBHOOK_URL in .env does not look like a Discord webhook URL (https://discord.com/api/webhooks/...). Discord posts are off until it is fixed.',
      );
  if (envInvite && !INVITE_RE.test(envInvite))
    log.warn &&
      log.warn(
        'DISCORD_INVITE in .env does not look like an invite link (https://discord.gg/...). It is not shown to members.',
      );

  function config() {
    const c = settings.get('discord', {}) || {};
    return { ...DEFAULTS, ...c, events: { ...DEFAULTS.events, ...(c.events || {}) } };
  }
  const webhook = () =>
    envWebhook ? (WEBHOOK_RE.test(envWebhook) ? envWebhook : '') : settings.getSecret('discord.webhook') || '';
  const ready = () => config().enabled && !!webhook();
  const invite = () => (envInvite ? (INVITE_RE.test(envInvite) ? envInvite : '') : config().invite || '');

  /** Admin form -> stored settings. Throws an Error with a friendly message on bad input. */
  function save(body) {
    const c = config();
    const inv = envInvite ? c.invite : String(body.invite ?? c.invite).trim();
    if (inv && !INVITE_RE.test(inv)) throw new Error('The invite link should look like https://discord.gg/abc123');
    const events = { ...c.events };
    for (const k of Object.keys(EVENTS))
      if (body.events && typeof body.events[k] === 'boolean') events[k] = body.events[k];
    if (typeof body.webhook === 'string' && body.webhook.trim() && !envWebhook) {
      const w = body.webhook.trim();
      if (!WEBHOOK_RE.test(w))
        throw new Error(
          'That does not look like a Discord webhook URL. It starts with https://discord.com/api/webhooks/',
        );
      settings.setSecret('discord.webhook', w);
    }
    if (body.clearWebhook === true && !envWebhook) settings.setSecret('discord.webhook', '');
    settings.set('discord', {
      enabled: body.enabled === undefined ? c.enabled : body.enabled === true,
      invite: inv,
      ping: body.ping === undefined ? c.ping : body.ping === true,
      events,
    });
  }

  function view() {
    const c = config();
    return {
      enabled: c.enabled,
      invite: invite(),
      ping: c.ping,
      events: c.events,
      hasWebhook: !!webhook(),
      ready: ready(),
      eventLabels: EVENTS,
      webhookFromEnv: !!envWebhook,
      inviteFromEnv: !!envInvite,
      envWebhookBad: !!envWebhook && !WEBHOOK_RE.test(envWebhook),
    };
  }

  async function send(payload) {
    const url = webhook();
    if (!url) throw new Error('Add the Discord webhook URL first');
    let res;
    try {
      res = await fetchImpl(`${url}?wait=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      last = { ok: false, at: new Date().toISOString(), error: 'Could not reach Discord' };
      throw new Error('Could not reach Discord. Check the server can get to discord.com.');
    }
    if (!res.ok) {
      const msg =
        res.status === 404 || res.status === 401
          ? 'Discord says this webhook does not exist any more. Create a new one and paste it here.'
          : res.status === 429
            ? 'Discord is rate limiting us. Try again in a minute.'
            : `Discord answered with an error (${res.status})`;
      last = { ok: false, at: new Date().toISOString(), error: msg };
      throw new Error(msg);
    }
    last = { ok: true, at: new Date().toISOString() };
  }

  const clip = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '...' : String(s));

  /** Posts one club update if Discord is on and that kind of update is switched on. Never throws. */
  function post(event, { title, text, url, image, ping = false }) {
    const c = config();
    if (!ready() || !c.events[event]) return Promise.resolve(false);
    const mention = ping && c.ping;
    const payload = {
      username: postAs,
      content: mention ? '@here' : undefined,
      allowed_mentions: { parse: mention ? ['everyone'] : [] }, // never pings anyone unless the admin turned it on
      embeds: [
        {
          title: clip(title, 250),
          description: clip(text, 3500),
          url: url || undefined,
          color: 0xf5c518,
          thumbnail: image ? { url: image } : undefined,
        },
      ],
    };
    return send(payload)
      .then(() => true)
      .catch((e) => {
        log.warn && log.warn(`Discord post failed: ${e.message}`);
        return false;
      });
  }

  async function test() {
    await send({
      username: postAs,
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: `${clubName} is connected`,
          description: 'Club updates will show up in this channel.',
          color: 0xf5c518,
        },
      ],
    });
  }

  return { config, view, save, ready, invite, post, test, lastResult: () => last };
}

module.exports = { createDiscord, WEBHOOK_RE, INVITE_RE, EVENTS };
