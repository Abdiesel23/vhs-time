'use strict';
// Sends reminders by email (any SMTP server, Gmail by default).
// The SMTP details come from the environment (.env) when SMTP_HOST is set there; otherwise from the admin Settings page.
const fs = require('node:fs');

const DEFAULT_MAIL = { host: 'smtp.gmail.com', port: 587, secure: false, user: '', from: '', fromName: '' };
const DEFAULT_TIMING = { voteHours: 48, pickHours: 48, remindHoursBefore: 24 };

// At most 254 characters, the longest an email address can be.
const EMAIL_RE = /^(?=.{3,254}$)[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** SMTP settings from the environment, or null when they aren't set there. The password may come from a file (Docker secret). */
function mailFromEnv(env = process.env) {
  if (!String(env.SMTP_HOST || '').trim()) return null;
  let pass = env.SMTP_PASSWORD || '';
  if (!pass && env.SMTP_PASSWORD_FILE) {
    try {
      pass = fs.readFileSync(env.SMTP_PASSWORD_FILE, 'utf8').trim();
    } catch {
      pass = '';
    }
  }
  const port = Number(env.SMTP_PORT) || 587;
  const secure =
    env.SMTP_SECURE === undefined || env.SMTP_SECURE === '' ? port === 465 : /^(1|true|yes)$/i.test(env.SMTP_SECURE);
  return {
    config: {
      host: env.SMTP_HOST.trim(),
      port,
      secure,
      user: String(env.SMTP_USER || '').trim(),
      from: String(env.SMTP_FROM || '').trim(),
      fromName: String(env.SMTP_FROM_NAME || '').trim(),
    },
    pass: pass.replace(/\s+/g, ''), // Google shows app passwords with spaces
  };
}

/**
 * @param {object} o
 * @param {{ get: Function, getSecret: Function, hasSecret: Function }} o.settings the admin's saved settings (mail
 *   server, timing), used when SMTP_HOST isn't set in .env
 * @param {(config: object, pass: string) => object} [o.makeTransport] builds the mail sender (tests pass a fake one);
 *   nodemailer when left out
 * @param {Console} [o.log] where warnings go
 * @param {Record<string, string | undefined>} [o.env] the environment to read the SMTP_ settings from
 * @param {string} [o.publicUrl] the club's address, for the "turn off these emails" link at the end of each email
 */
function createNotifier({ settings, makeTransport, log = console, env = process.env, publicUrl = '' } = {}) {
  let cached = null; // { sig, transport }
  const fromEnv = mailFromEnv(env);
  const usingEnv = !!fromEnv;
  if (usingEnv && !fromEnv.pass)
    log.warn && log.warn('SMTP_HOST is set but there is no SMTP_PASSWORD (or SMTP_PASSWORD_FILE), so email is off');

  const mailConfig = () =>
    usingEnv ? { ...DEFAULT_MAIL, ...fromEnv.config } : { ...DEFAULT_MAIL, ...(settings.get('mail', {}) || {}) };
  const password = () => (usingEnv ? fromEnv.pass : settings.getSecret('mail.pass'));
  const hasPassword = () => (usingEnv ? !!fromEnv.pass : settings.hasSecret('mail.pass'));
  const timing = () => ({ ...DEFAULT_TIMING, ...(settings.get('timing', {}) || {}) });

  const emailReady = () => {
    const m = mailConfig();
    return Boolean(m.host && m.user && hasPassword());
  };

  function transport() {
    const m = mailConfig();
    const pass = password();
    const sig = JSON.stringify([m.host, m.port, m.secure, m.user, pass]);
    if (cached && cached.sig === sig) return cached.t;
    let t;
    if (makeTransport) t = makeTransport(m, pass);
    else {
      let nodemailer;
      try {
        nodemailer = require('nodemailer');
      } catch {
        throw new Error('The nodemailer package is not installed. Run npm install.');
      }
      t = nodemailer.createTransport({
        host: m.host,
        port: Number(m.port),
        secure: Boolean(m.secure),
        requireTLS: !m.secure,
        auth: { user: m.user, pass },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      });
    }
    cached = { sig, t };
    return t;
  }

  function friendly(e) {
    const code = e && (e.responseCode || e.code);
    if (code === 535 || code === 'EAUTH')
      return 'The mail server rejected the login. For Gmail use an app password (not your normal password) and your full address as the username.';
    if (
      code === 'ECONNREFUSED' ||
      code === 'ENOTFOUND' ||
      code === 'ETIMEDOUT' ||
      code === 'ESOCKET' ||
      code === 'ECONNECTION'
    )
      return `Could not connect to the mail server (${code}). Check the host, port and the TLS setting.`;
    return (
      'Could not send: ' +
      String((e && e.message) || e)
        .replace(/\s+/g, ' ')
        .slice(0, 160)
    );
  }

  let last = null; // { ok, at, to, error } of the most recent send, for the admin status card

  // The line at the end of each email, and the matching List-Unsubscribe header (mail apps show it as an "Unsubscribe"
  // link). Both open the settings page: members' My settings, or the admin Settings for admin emails.
  const base = String(publicUrl || '').replace(/\/+$/, '');
  const FOOTERS = {
    member: base && {
      text: `Don't want these emails? Turn them off in My settings: ${base}/#/me`,
      url: `${base}/#/me`,
    },
    backup: base && {
      text: `You get this as an admin. Backup emails are switched on or off with BACKUP_EMAIL_ADMINS in the server's .env file.`,
      url: `${base}/#/settings`,
    },
    admin: base && {
      text: `You get this as an admin. Choose which admin emails you get in Settings: ${base}/#/settings`,
      url: `${base}/#/settings`,
    },
  };

  async function sendRaw({ to, subject, text, html, icalEvent, attachments, replyTo, footer }) {
    if (!emailReady()) throw new Error('Email is not set up yet. An admin can add the SMTP details in Settings.');
    const m = mailConfig();
    const address = m.from || m.user;
    try {
      await transport().sendMail({
        from: m.fromName ? { name: m.fromName, address } : address,
        to,
        subject,
        text: footer ? `${text}\n\n${footer.text}` : text,
        html,
        ...(footer ? { list: { unsubscribe: { url: footer.url, comment: 'Email settings' } } } : {}),
        ...(replyTo ? { replyTo } : {}),
        ...(icalEvent ? { icalEvent } : {}),
        ...(attachments && attachments.length ? { attachments } : {}),
      });
      last = { ok: true, at: new Date().toISOString(), to };
    } catch (e) {
      const msg = friendly(e);
      last = { ok: false, at: new Date().toISOString(), to, error: msg };
      throw new Error(msg);
    }
  }

  /** kind: 'member' (the default) or 'admin' picks the settings link at the end; 'none' leaves it off (test emails). */
  async function sendEmail(to, { subject, text, html, icalEvent, attachments, replyTo, kind = 'member' }) {
    if (!EMAIL_RE.test(String(to || ''))) throw new Error('That email address does not look right.');
    await sendRaw({
      to,
      subject,
      text,
      html,
      icalEvent,
      attachments,
      replyTo: replyTo && EMAIL_RE.test(replyTo) ? replyTo : undefined,
      footer: FOOTERS[kind] || null,
    });
  }

  /** Tell a member by email if they turned it on. Never throws; returns what happened. */
  async function notifyUser(user, { subject, text }) {
    const out = { email: 'off' };
    if (user.notify_email && user.contact_email) {
      if (!emailReady()) out.email = 'not set up';
      else
        try {
          await sendEmail(user.contact_email, { subject, text });
          out.email = 'sent';
        } catch (e) {
          out.email = e.message;
          log.warn && log.warn(`Email to ${user.username} failed: ${e.message}`);
        }
    }
    return out;
  }

  return { emailReady, mailConfig, hasPassword, usingEnv, timing, sendEmail, notifyUser, lastResult: () => last };
}

module.exports = { mailFromEnv, createNotifier, DEFAULT_MAIL, DEFAULT_TIMING, EMAIL_RE };
