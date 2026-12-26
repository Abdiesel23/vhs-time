# Sign-in (OIDC) and the front door

VHS Time has no passwords of its own. Members sign in through an **OpenID Connect (OIDC)** provider, and the app keeps its own member list from what the provider tells it (username, email, and whether they're an admin).

There are two separate layers, and you can use one or both:

| Layer | What it does | Required? |
|---|---|---|
| **OIDC sign-in, inside the app** | tells the app who each person is, and creates their member record the first time | **Yes** |
| **Forward auth, at the proxy** ("front door") | nobody reaches the app at all until the provider lets them in | Optional |

---

## At a glance

In every case, `.env` needs `PUBLIC_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `OIDC_ADMIN_GROUP`, `OIDC_ISSUER` should be the provider's public `https://` address (with `http://`, sign-in isn't encrypted and every page shows a warning, so use it only for testing), the provider's redirect (callback) URL is `https://your-site/auth/callback`, and admins are the members of the `OIDC_ADMIN_GROUP` group.

| Provider | Good for | Step-by-step guide |
|---|---|---|
| **Authentik** | Full-featured: enrollment, invitations, forward auth | [Authentik](#oidc-sign-in-with-authentik) |
| **Authelia** | Lightweight, configured in a YAML file; often already in front of other apps | [Authelia](#oidc-sign-in-with-authelia) |
| **Pocket ID** | The simplest: one small container, passkeys only, set up in its web page | [Pocket ID](#oidc-sign-in-with-pocket-id) |
| Others (Keycloak, Zitadel, ...) | Anything that sends a `groups` claim | [Other providers](#other-oidc-providers) |

In short, per provider:

- **Authentik:** an OAuth2/OpenID **Confidential** provider with the `openid`, `profile` and `email` scopes, and an application for it. `OIDC_ISSUER` is the provider's "OpenID Configuration Issuer".
- **Authelia:** a client with the `groups` scope and **`token_endpoint_auth_method: 'client_secret_post'`** (Authelia's default is refused). `OIDC_ISSUER` is Authelia's address.
- **Pocket ID:** an OIDC client (not public) with the callback URL, and groups under **User Groups**. **Allowed User Groups** on the client limits who can join. `OIDC_ISSUER` is Pocket ID's `APP_URL`.

The app asks for the `groups` scope by itself when the provider offers it. Putting a sign-in "front door" (forward auth) in front of the app with NPM, Traefik or Cloudflare is under [Forward auth](#forward-auth-the-front-door).

## An example setup (how the author runs it)


I run Authentik both in front of the club and inside it:

- **Authentik at the front door, facing the internet.** The club sits behind my reverse proxy (Nginx Proxy Manager) with Authentik's forward auth, so nobody reaches the app at all until Authentik lets them in. Authentik handles everything about accounts:
  - onboarding new members (invitations and enrollment)
  - passwords (I use MFA only for logging in so I don't store passwords or make users have to remember one)
  - logging in and out
  - who is allowed in
- **OIDC inside the app.** Past the front door, the app signs people in with the same Authentik over OIDC (the steps below). It takes one click ("Click to continue"), since they're already logged in to Authentik, and it's how the app learns who each person is. The first time someone comes through, the app creates their member record (username, email, admin or not) in its own database. Their votes, picks, reviews and settings are tied to that record.

So Authentik decides *who gets in*, and OIDC lets the app *know who they are* and keep a member list. If you use forward auth too, leave `/cast/` outside it (see [Casting](using-the-club.md#cast-to-tv-solo-only)) so TVs can play cast links.

The env settings I adjust:

```
CONTAINER_NAME=…           # my own container name
PORT=…                     # the port Nginx Proxy Manager forwards to
CLUB_TIMEZONE=America/New_York
DOCKER_RUNTIME=nvidia      # NVIDIA card (Unraid "Nvidia Driver" plugin)
FFMPEG_HWACCEL=nvenc
DATA_PATH=…  MEDIA_PATH=…  LIBRARY_PATH=…
OIDC_ADMIN_GROUP=…         # my Authentik admin group
TRUST_PROXY=true           # behind NPM…
REAL_IP_HEADER=x-real-ip   # …and Cloudflare's orange cloud (NPM checks Cloudflare's header and fills this in)
```

The NPM side (forward auth, the `/cast/` exception, `proxy_buffering off`) is the [NPM with Authentik](reverse-proxy.md#npm-with-authentik-in-front-forward-auth) example.

<p align="center"><img src="../screenshots/install-first.jpg" alt="On a phone: install to the home screen first" width="300">&nbsp;&nbsp;<img src="../screenshots/welcome.jpg" alt="Then: how the club works" width="520"></p>
<p align="center"><sub>A new member's first visit: install to the home screen (phones), then how the club works, then their settings</sub></p>

## Authentik: who gets in, and leaving


Everything Authentik-specific in one place. The step-by-step OIDC setup is in [docs/authentication.md](#oidc-sign-in-with-authentik), and the front door (forward auth with NPM, Traefik or Cloudflare) in [docs/reverse-proxy.md](reverse-proxy.md).

### Who can get in

- **Who can open the club** is decided in Authentik, not in the app: bind a group (for example `vhstime`) to the VHS Time **Application** (**Applications > Applications > VHS Time > Policy / Group / User Bindings**). Anyone not in it is stopped by Authentik before the app sees them.
- **Admins** are the members of `OIDC_ADMIN_GROUP` (for example `vhstime-admins`), checked at every sign-in. Put admins in both groups.
- **New members** join however your Authentik enrolls people: an invitation link, an enrollment flow, or accounts you create. Whatever the flow, end it by adding them to the club group. They become a club member the first time they open the club.
- **Usernames** in the club are Authentik usernames, so ask for real names at enrollment if you want them on the pick line.

### Removing someone

Use **Remove** on the Manage members page, then in Authentik either delete the user or take them out of the club group. If you only do the first, they'll come back as a new member the next time they sign in.

### Letting members leave

Members can leave from **My settings > Leave the club**. The app removes them straight away (the same as **Remove**). With `LEAVE_URL` set, it then sends them to an Authentik flow that deletes their Authentik account, so if they want to come back later, your normal sign-up (for example your invitation link) works again instead of saying the account already exists.

Authentik does the deleting itself: the app never holds an Authentik admin token. Setting it up takes a few minutes:

1. **Create the flow:** **Flows and Stages > Flows > Create**.
   - **Name / Title:** `Leave VHS Time`. **Slug:** `vhs-time-leave`.
   - **Designation:** *Unenrollment*.
   - **Authentication:** *Require authentication*, so only someone signed in can use it, and only on their own account.
2. **Bind its stages,** in this order (on the flow's **Stage Bindings** tab):
   1. **A confirmation:** a **Prompt** stage with one required **Checkbox** field, like "Yes, delete my account". Authentik's delete stage doesn't ask first, so this step matters.
   2. **Prove it's them:** the same verification your login uses (for example your **Email** code stage or **Authenticator Validation** stage), so someone on a borrowed, still signed-in phone can't do it.
   3. **A User Delete stage** (create one; it has no settings). It deletes their account and signs them out of Authentik.
3. **In `.env`:** `LEAVE_URL=https://auth.example.com/if/flow/vhs-time-leave/` (your Authentik address with the flow's slug), then Compose Down / Compose Up.
4. **Optional:** set it as the brand's **Unenrollment flow** (**System > Brands**), so members can also delete their account from Authentik's own user settings.

What members see: in My settings, the Leave section says their Authentik account will be deleted too. They type "leave", the club removes them, and Authentik asks them to confirm and verify. If they close Authentik's page instead, they've still left the club, and their Authentik account stays. They can sign in again to rejoin, or you can delete the account yourself.

**Only use this if Authentik accounts are just for the club.** Deleting an Authentik account removes it everywhere, including any other apps behind the same Authentik. If your members use Authentik for other things, leave `LEAVE_URL` empty: leaving then only removes them from the club, and you take them out of the club group in Authentik.

These steps follow Authentik's documentation for unenrollment flows and the User Delete stage. Check the flow once with a test account before telling members about it.

### Signing out

By default, **Sign out** only signs you out of the club. Your sign-in provider still remembers you, so on a shared or family computer the next person who opens the club gets in as you, with no password.

To sign members out of both, set `OIDC_SIGNOUT_URL` to the provider's own sign-out page. Sign out then signs them out of the club and sends them straight there:

| Provider  | `OIDC_SIGNOUT_URL`                                         |
| --------- | ---------------------------------------------------------- |
| Authentik | `https://auth.example.com/flows/-/default/invalidation/`   |
| Authelia  | `https://auth.example.com/logout`                          |
| Others    | the provider's sign-out or logout page, see its own docs   |

The Authentik link runs its standard sign-out, which ends the whole Authentik session (every app behind it on that browser, including a forward-auth front door). The app only sends the browser there; it never contacts it itself. Test it once: sign out, open the club again, and you should be asked for your Authentik password.

### Other Authentik notes

- **Signing out of the club** doesn't sign anyone out of Authentik unless `OIDC_SIGNOUT_URL` is set (see [Signing out](#signing-out)), and sessions re-check with Authentik every `SESSION_HOURS` (default 12). Removing someone in Authentik locks them out within that time.
- **Admin changes** (adding or removing someone from `OIDC_ADMIN_GROUP`) take effect at their next sign-in.
- **Two-factor sign-in, email codes, invitations and brute-force protection** are all set up in Authentik; the app doesn't need to know.

---

## OIDC sign-in with Authentik

1. In Authentik, go to **Applications > Providers > Create** and choose **OAuth2/OpenID Provider**. Set the client type to **Confidential**. Under **Redirect URIs/Origins**, add exactly `https://your-site/auth/callback` (your `PUBLIC_URL` plus `/auth/callback`, strict matching).
2. Keep the `openid`, `profile` and `email` scopes. `profile` is what carries the user's groups. Any signing key works.
3. Create an **Application** that uses this provider. Control who can open the club with Authentik's usual policy and group bindings on that application.
4. Create a group for admins (for example `vhstime-admins`) and put yourself in it.
5. In `.env`: `PUBLIC_URL`, `OIDC_ISSUER` (the provider page's "OpenID Configuration Issuer", like `https://auth.example.com/application/o/vhs-time/`), `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `OIDC_ADMIN_GROUP`.

**The app container must be able to reach `OIDC_ISSUER`.** It swaps the login code with the provider directly, server to server. If both run on one host and the container can't reach your public hostname, put them on the same Docker network, or use your proxy's hairpin or local DNS options.

## OIDC sign-in with Authelia

You need Authelia's OpenID Connect provider switched on first (the `identity_providers.oidc` section with its `hmac_secret` and `jwks`); see Authelia's [OpenID Connect 1.0 Provider](https://www.authelia.com/configuration/identity-providers/openid-connect/provider/) guide. Then add VHS Time as a client.

1. **Make a client secret.** Authelia stores only a hash of it:
   ```bash
   docker run --rm authelia/authelia:latest authelia crypto hash generate pbkdf2 --variant sha512 --random --random.length 72 --random.charset rfc3986
   ```
   It prints a **Random Password** (for VHS Time's `.env`) and a **Digest** (for Authelia's configuration).
2. **Add the client** to Authelia's `configuration.yml`, under `identity_providers.oidc`:
   ```yaml
   identity_providers:
     oidc:
       clients:
         - client_id: 'vhs-time'
           client_name: 'VHS Time'
           client_secret: '$pbkdf2-sha512$310000$...' # the Digest from step 1
           public: false
           authorization_policy: 'one_factor' # or 'two_factor'
           consent_mode: 'implicit' # no "allow this app?" screen at every sign-in
           require_pkce: true
           pkce_challenge_method: 'S256'
           redirect_uris:
             - 'https://movies.example.com/auth/callback' # your PUBLIC_URL + /auth/callback
           scopes: ['openid', 'profile', 'email', 'groups']
           response_types: ['code']
           grant_types: ['authorization_code']
           token_endpoint_auth_method: 'client_secret_post' # required: Authelia's default (client_secret_basic) is refused
   ```
   Restart Authelia.
3. **Admins:** put yourself in a group such as `vhstime-admins` (the `groups:` list in Authelia's users file, or your LDAP groups).
4. **Who can join** (optional): by default anyone with an Authelia account can sign in. To allow only one group, add a policy and use its name as the client's `authorization_policy`:
   ```yaml
   identity_providers:
     oidc:
       authorization_policies:
         vhs-time:
           default_policy: 'deny'
           rules:
             - policy: 'one_factor'
               subject: 'group:vhstime'
   ```
   Put members in `vhstime`, and admins in both `vhstime` and `vhstime-admins`.
5. **In VHS Time's `.env`:**
   ```
   OIDC_ISSUER=https://auth.example.com          # Authelia's address
   OIDC_CLIENT_ID=vhs-time
   OIDC_CLIENT_SECRET=...                        # the Random Password from step 1
   OIDC_ADMIN_GROUP=vhstime-admins
   OIDC_PROVIDER_NAME=Authelia
   ```

If sign-in fails with "Client authentication failed", the client is missing `token_endpoint_auth_method: 'client_secret_post'`.

## OIDC sign-in with Pocket ID

[Pocket ID](https://pocket-id.org) is a small OIDC provider where everyone signs in with a passkey (no passwords). Install it with its own [installation guide](https://pocket-id.org/docs/setup/installation); it must be reached over HTTPS, and its `APP_URL` must be the exact address you open it at.

1. **Groups:** in **Administration > User Groups**, create `vhstime-admins` (and, to limit who can join, `vhstime` for members). Add yourself to `vhstime-admins`. The group's **name** (not its friendly name) is what VHS Time sees.
2. **The client:** in **Administration > OIDC Clients > Add OIDC Client**:
   - **Name:** VHS Time
   - **Callback URLs:** `https://movies.example.com/auth/callback` (your `PUBLIC_URL` + `/auth/callback`)
   - **Public client:** off. **PKCE:** on (VHS Time always uses it).

   Save, then copy the **Client ID** and **Client Secret**.
3. **Who can join** (optional): on the client, set **Allowed User Groups** to `vhstime` and `vhstime-admins`. Anyone else is refused by Pocket ID.
4. **Members:** add each person in **Administration > Users**, put them in the right group, and send them a one-time login link so they can add a passkey.
5. **In VHS Time's `.env`:**
   ```
   OIDC_ISSUER=https://id.example.com            # Pocket ID's APP_URL
   OIDC_CLIENT_ID=...
   OIDC_CLIENT_SECRET=...
   OIDC_ADMIN_GROUP=vhstime-admins
   OIDC_PROVIDER_NAME=Pocket ID
   ```

## Who may join

With **Authentik, Authelia or Pocket ID**, the provider decides who has an account, and `OIDC_ADMIN_GROUP` decides who is an admin. You don't need anything else.

**Google, Microsoft and Apple** are different: anyone in the world can make an account there, so "can sign in" would mean "anyone with a Gmail address". For these, and for any provider used without `OIDC_ADMIN_GROUP`, the club keeps its own list in `.env`:

```
ADMIN_EMAILS=you@gmail.com
ALLOWED_EMAILS=friend1@gmail.com, friend2@gmail.com
```

- **The app won't start without both lists** in these cases, and the container log says why. A club can't be opened to everyone by mistake.
- **Admins are always allowed in**, so they don't need to be on `ALLOWED_EMAILS` too.
- **Only verified email addresses count.** The provider must say the address is verified (`email_verified`); Google does.
- **Anyone else sees a page that says only "This club is invite-only."** There's no way to ask for an invite, and you aren't notified. The container log notes the refused address (so you can check which one a friend used), each address at most once a day and only the last 20 addresses.
- **Changes** take effect when you restart the container, at each person's next sign-in. Someone taken off the list is cut off within `SESSION_HOURS` (default 12); remove them in **Manage members** to cut them off at once.
- You can also use the lists with Authentik and the others, as an extra lock: with `ALLOWED_EMAILS` set, only those addresses (and the admins) can join, whatever the provider allows.

### Google

1. In the [Google Cloud console](https://console.cloud.google.com), create a project, then go to **APIs & Services > OAuth consent screen**. Choose **External**, fill in the app name and your email, and keep the default scopes.
2. Go to **Credentials > Create credentials > OAuth client ID**. Choose **Web application** and add `https://your-site/auth/callback` under **Authorized redirect URIs**.
3. In `.env`:

```
OIDC_ISSUER=https://accounts.google.com
OIDC_CLIENT_ID=…apps.googleusercontent.com
OIDC_CLIENT_SECRET=…
OIDC_PROVIDER_NAME=Google
ADMIN_EMAILS=you@gmail.com
ALLOWED_EMAILS=friend1@gmail.com, friend2@gmail.com
```

Leave `OIDC_ADMIN_GROUP` out: Google has no groups. While the consent screen is in **Testing**, Google only lets in the test users you add there; choose **Publish app** when you're ready (a sign-in that only asks for name and email usually doesn't need Google's review).

## Other OIDC providers

The sign-in code is standard OIDC (discovery, PKCE, nonce), so other providers such as Keycloak, Zitadel or Kanidm should work too. They need to:

- support the authorization code flow with a client secret sent in the request body (`client_secret_post`),
- send a **`groups`** claim (a list of group names) in the ID token or userinfo, so `OIDC_ADMIN_GROUP` can make someone an admin, or else use the [email lists](#who-may-join).

The app asks for the `openid profile email` scopes, plus `groups` when the provider lists that scope (Authelia and Pocket ID do; Authentik sends groups with `profile`). To ask for something else, set `OIDC_SCOPES`, for example `OIDC_SCOPES=openid profile email roles`. If a sign-in arrives without groups, the container log says so. Services that never send groups use the [email lists](#who-may-join) instead.

Authentik is what the author runs. The Authelia and Pocket ID steps follow their official documentation and are checked against simulated servers in the tests; if something differs on yours, please open an issue.

---

## Forward auth (the front door)

With forward auth, the reverse proxy asks the provider about every request first. Strangers never reach the app, which also hides the sign-in page and the app's existence. Members then sign in to the app with one more click, since they're already signed in to the provider.

Ready-to-use configurations are in [reverse-proxy.md](reverse-proxy.md):

- **Nginx Proxy Manager + Authentik:** [NPM with Authentik in front](reverse-proxy.md#npm-with-authentik-in-front-forward-auth)
- **Traefik + Authentik:** [Traefik with Authentik in front](reverse-proxy.md#traefik-with-authentik-in-front-forward-auth)
- **Cloudflare Access** (with Cloudflare's orange cloud in front): [Cloudflare Access](reverse-proxy.md#cloudflare-access-instead-of-forward-auth-optional)

In Authentik, forward auth uses a second provider: a **Proxy Provider** in *Forward auth (single application)* mode for the club's domain, added to an application and to the embedded outpost (Applications > Outposts). It's separate from the OIDC provider above, and both can sit on the same Authentik application group.

**Two rules for any front door:**

1. **Leave `/cast/` outside it.** TVs can't sign in, so cast links must reach the app directly; the app checks them itself. All the examples include this.
2. **Leave `/auth/callback` inside it** (the default): the app's sign-in finishes there, and the member is already signed in at the front door.

---

## How the app uses what the provider sends

- **A member is created at their first sign-in to the app**, at the back of the pick line.
- **Admins** are whoever is in `OIDC_ADMIN_GROUP` *at their last sign-in*.
- **Usernames** come from `preferred_username` (or the email's first part).
- **Sessions:** the app keeps its own sign-in for `SESSION_HOURS` (default 12), then quietly re-checks with the provider. Someone whose access you remove is out within that window.
- **Removing someone:** use **Remove** on the Manage members page, and take away their access in the provider too, or they'll come back as a new member at their next sign-in.
