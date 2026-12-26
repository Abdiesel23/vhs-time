# Notifications: email, phone and Discord


## Email (SMTP)

The app sends email through any SMTP server (Gmail, Fastmail, your own…). There are two places to put the login:

- **In `.env` (recommended):** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_NAME`. The Settings page then shows them read-only, so nobody can see or change them from the app.
- **In Settings > Email:** leave `SMTP_HOST` empty in `.env`. The password is then stored encrypted in the data folder, with a key in `data/.settings.key` (or your own `SETTINGS_KEY`).

For Gmail, turn on 2-Step Verification and create an **app password** (Google Account > Security > App passwords). Use your full address as the username. **Save and send test** checks it.

**What gets emailed.** Members get these only if they turned on email reminders, and never while on a break:

| Who | When |
|---|---|
| Members | Genre voting opens |
| The picker | It's their turn, and again 24 hours before their pick time runs out |
| Members | The movie is ready, with the watch night(s) and calendar invites attached |
| Admins | A movie was picked (load it, or Radarr is getting it) |
| Admins | Radarr needs attention |

There's no email for the second watch night or the last hours of voting. Those only show in the app and on Discord.

**Choosing which events email or notify.** In **Settings > Notifications**, each event above has its own **Email** and **Push** switch, so you can, say, keep "voting opens" as a notification only, or stop admin emails about picks. Changes apply from the next event. Members' own choices still count on top, and **Email members**, **Notify members** and test messages always send.

**Emailing members yourself.** On the Manage members page, **✉ Email members** sends your own message to any of these:

- members with reminders on
- everyone with an address
- members you choose

Everyone gets their own copy, replies come to you, and it's limited to 10 sends an hour.

## Phone and browser notifications (push)

Members can get notifications on their phone or computer, like any app's, even with the browser closed. There's nothing to set up on the server: no account, no `.env` setting.

**For members, it's on by default:**

- **Android, and Chrome, Edge or Firefox on a computer:** "Notify me on this device" is ticked on the welcome card. When they save, the browser asks **Allow?**, and that's it.
- **iPhone and iPad (iOS 16.4 or newer):** Apple only allows notifications for sites added to the Home Screen. In a Safari tab, the welcome card shows the steps (Share → **Add to Home Screen**). The first time they open VHS Time from the new icon, it offers once to turn them on.
- **Members who joined before notifications existed** are offered them once on each device.
- **Turning them off, or sending a test,** is in **My settings** under *Notifications on this device*. Each device is separate, so someone can have them on their phone but not their laptop.

**What they're told** (nobody on a break gets any):

| Who | When |
|---|---|
| Members | Genre voting opens |
| The picker | It's their turn, 24 hours before their pick time runs out, and if their turn was skipped |
| Members | The movie is ready, with the watch night |
| Admins | A movie was picked, and when Radarr needs attention |

Tapping a notification opens the club. Notifications are separate from email, so each member can have either, both or neither.

**Sending your own.** On the Manage members page, **🔔 Notify members** works like Email members. You can send to everyone with notifications on, or to members you choose (members on a break are left out). Give it a title (up to 80 characters) and a short message (up to 300); your name is added at the end. It's limited to 10 sends an hour.

**How it works (standard Web Push):**

1. **Keys.** On first start, the app makes its own key pair and keeps it in the data folder (`.vapid.json`, readable only by the app).
2. **Signing up.** When a member allows notifications, their browser gives the app an address at its own push service (Google, Apple, Mozilla or Microsoft).
3. **Sending.** To notify them, the app encrypts the message so only that device can read it, signs it with its key, and hands it to that service, which delivers it. The services can't read the messages.
4. **Cleanup.** Devices that were uninstalled or turned off are forgotten automatically. The app only ever sends to those four services.

Notifications go out from your server, and nothing new comes in, so your proxy and sign-in setup don't change.

## Discord (optional)

The app can post club updates to a channel through a webhook. Voting and picking still happen in the app; Discord is where people hear about it.

1. In Discord, go to **Server Settings > Integrations > Webhooks > New Webhook**, choose a channel, and **Copy Webhook URL**.
2. Put it in `.env` as `DISCORD_WEBHOOK_URL`, or paste it in **Settings > Discord**. Posting is on as soon as a webhook is set.
3. Optional: set an invite link (`DISCORD_INVITE`, set to never expire). Members then see **Join the club on Discord** in the welcome card and My settings.

Posts can cover any of these, and you choose which:

- voting opens
- whose turn it is
- the pick (with its poster)
- the movie being ready
- the second watch night
- a recap with the average score when the round ends

Nobody is pinged by default, but you can turn on `@here` for "voting is open" and "the movie is ready". The webhook is stored encrypted and never shown again. If Discord is down, the club carries on.
