# Sign-in (OIDC) and the front door

VHS Time has no passwords of its own. Members sign in through an **OpenID Connect (OIDC)** provider, and the app keeps its own member list from what the provider tells it (username, email, and whether they're an admin).

There are two separate layers, and you can use one or both:

| Layer | What it does | Required? |
|---|---|---|
| **OIDC sign-in, inside the app** | tells the app who each person is, and creates their member record the first time | **Yes** |
| **Forward auth, at the proxy** ("front door") | nobody reaches the app at all until the provider lets them in | Optional |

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

## Other OIDC providers

The sign-in code is standard OIDC (discovery, PKCE, nonce), so other providers such as Keycloak, Zitadel or Kanidm should work too. They need to:

- support the authorization code flow with a client secret sent in the request body (`client_secret_post`),
- send a **`groups`** claim (a list of group names) in the ID token or userinfo, so `OIDC_ADMIN_GROUP` can make someone an admin.

The app asks for the `openid profile email` scopes, plus `groups` when the provider lists that scope (Authelia and Pocket ID do; Authentik sends groups with `profile`). To ask for something else, set `OIDC_SCOPES`, for example `OIDC_SCOPES=openid profile email roles`. If a sign-in arrives without groups, the container log says so. Services that never send groups (plain Google or GitHub sign-in, or Auth0 without extra setup) can't make anyone an admin.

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
- **Removing someone:** use **Remove** on the Members page, and take away their access in the provider too, or they'll come back as a new member at their next sign-in.
