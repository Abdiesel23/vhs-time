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

### Other OIDC providers

The sign-in code is standard OIDC (discovery, PKCE, nonce), so other providers should work: Authelia, Keycloak, Pocket ID, Zitadel, Kanidm… They need to:

- support the authorization code flow with a client secret,
- send a **`groups`** claim (a list of group names) in the ID token or userinfo, so `OIDC_ADMIN_GROUP` can make someone an admin.

Set `OIDC_PROVIDER_NAME` to the name shown on the sign-in button. Only Authentik has been tested. Services that don't send groups (plain Google or GitHub sign-in, or Auth0 without extra setup) can't make anyone an admin yet.

---

## Forward auth (the front door)

With forward auth, the reverse proxy asks the provider about every request first. Strangers never reach the app, which also hides the sign-in page and the app's existence. Members then sign in to the app with one more click, since they're already signed in to the provider.

Ready-to-use configurations are in [reverse-proxy.md](reverse-proxy.md):

- **Nginx Proxy Manager + Authentik:** [NPM with Authentik in front](reverse-proxy.md#npm-with-authentik-in-front-forward-auth)
- **Traefik + Authentik:** [Traefik with Authentik in front](reverse-proxy.md#traefik-with-authentik-in-front-forward-auth)
- **Cloudflare Tunnel + Cloudflare Access:** [Cloudflare Tunnel](reverse-proxy.md#cloudflare-tunnel)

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
