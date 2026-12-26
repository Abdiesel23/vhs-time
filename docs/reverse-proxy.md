# Reverse proxy, HTTPS and visitor addresses

VHS Time listens on plain HTTP (port 3000 in the container). Put it behind a reverse proxy that adds HTTPS. HTTPS is required for phone installs, notifications and casting.

**Not through a Cloudflare Tunnel.** Cloudflare's terms prohibit streaming video through it, so a tunnel isn't practical for the app itself. Your sign-in provider (Authentik, Authelia, Pocket ID…) is fine behind a Cloudflare Tunnel: it only serves sign-in pages, and the app talks to it like any other address.

Whatever you use, the proxy has to:

1. **Pass WebSockets through.** Group watch, chat and live updates use them.
2. **Stream video without buffering it.** Turn buffering off for the app (`proxy_buffering off;` in nginx), or the proxy saves big chunks of video to disk before sending them on. That shows up as stalls, jumpy bandwidth charts and spikes of hundreds of Mbps on the Streams page.
3. **Tell the app the visitor's real address** (below), so rate limits and cast-link checks work per member.
4. **Let `/cast/` through without the sign-in gate**, if you use forward auth and want casting (see [Cast links](#cast-links-and-forward-auth)).

---

## Visitor addresses: `TRUST_PROXY` and `REAL_IP_HEADER`

Behind a proxy, every request seems to come from the proxy. Two settings in `.env` fix that:

| Setting | What it does |
|---|---|
| `TRUST_PROXY=true` | Believe the proxy's `X-Forwarded-For` header (one proxy hop). With two proxies in a row, set the number of hops instead, e.g. `2`. |
| `REAL_IP_HEADER=…` | Read the address from this one header instead. Only used when `TRUST_PROXY` is on. `x-forwarded-for` is ignored here (its first address is whatever the visitor sends): `TRUST_PROXY` already reads it safely. |

**Only name a header your proxy always sets itself.** Visitors can send any header they like, so a header the proxy just passes along could be faked.

| Your setup | `.env` |
|---|---|
| Caddy, Traefik or nginx, no Cloudflare | `TRUST_PROXY=true` |
| Caddy, Traefik or nginx, behind Cloudflare's orange cloud | `TRUST_PROXY=2` (Cloudflare and your proxy) |
| Nginx Proxy Manager, with or without Cloudflare's orange cloud | `TRUST_PROXY=true` and `REAL_IP_HEADER=x-real-ip` |

On Unraid's template, these are **Behind a reverse proxy** (`TRUST_PROXY`) and **Real visitor address header** (`REAL_IP_HEADER`, under Show more settings). Restart the app after changing them.

**Check it:** open **Settings > Status > Visitor addresses** from a phone on mobile data (not your home Wi-Fi). It says what kind of address the app sees (never the address itself), and should say **a public address**.
- **A private network address** (192.168…, 10…, 172.16–31…): the app sees the proxy, so every member looks the same. A TV link then can't tell places apart (a link passed on to someone else keeps working), and sign-in limits are shared. Set `TRUST_PROXY`, or a higher number of proxies.
- **One of Cloudflare's addresses**: the app sees Cloudflare. Cloudflare reaches the app from many addresses, and a TV link only works from two places, so a TV's link may **switch itself off partway through a movie**. Use the table: `REAL_IP_HEADER=x-real-ip` with Nginx Proxy Manager, or `TRUST_PROXY=2` with another proxy.

The card says exactly what to change for what it sees.

The app only uses addresses in the moment, to limit how fast one visitor can send requests and to tell TV links' places apart. It never saves them, writes them to its log, or shows them. (Your reverse proxy and Cloudflare keep their own logs, which you control there.)

> **Upgrading from 1.0?** Version 1.0 read Cloudflare's `CF-Connecting-IP` header automatically whenever `TRUST_PROXY` was on. That header can be faked by anyone who reaches your proxy without going through Cloudflare, so it's now only read when you ask for it with `REAL_IP_HEADER`.

---

## Caddy

The simplest option: automatic HTTPS, WebSockets and no buffering out of the box.

```caddyfile
movies.example.com {
    reverse_proxy vhs-time:3000 {
        flush_interval -1
    }
}
```

`.env`: `TRUST_PROXY=true`.

---

## Nginx Proxy Manager (NPM)

1. **Add a Proxy Host:** your domain, scheme `http`, forward to the app's address and port. Switch on **Websockets Support** and **Block Common Exploits**.
2. **SSL tab:** request a Let's Encrypt certificate, and turn on **Force SSL** and **HTTP/2**.
3. **Advanced tab:** add

   ```nginx
   proxy_buffering off;
   proxy_request_buffering off;
   ```

4. **`.env`:** `TRUST_PROXY=true` and `REAL_IP_HEADER=x-real-ip`.

NPM fills in `X-Real-IP` itself on every request, so visitors can't fake it.

### NPM behind Cloudflare's orange cloud

With Cloudflare proxying your domain, NPM sees Cloudflare's address unless it's told to trust Cloudflare's header. NPM already knows Cloudflare's address ranges (it downloads them on start), so this one line in the **Advanced** tab is enough:

```nginx
real_ip_header CF-Connecting-IP;
```

NPM then only believes `CF-Connecting-IP` when the request really came from Cloudflare, and puts the result in `X-Real-IP`. (If you've written your own `location /` block in the Advanced tab, it must set `X-Real-IP` itself: see the forward-auth example below.) Keep `REAL_IP_HEADER=x-real-ip` in the app: don't use `cf-connecting-ip` here, because NPM passes that header along unchecked, so someone who reaches your server directly could fake it.

To also stop people from skipping Cloudflare, only allow Cloudflare's addresses to reach port 443 (in your router or firewall, or with `allow`/`deny` lines in NPM).

**Video over Cloudflare.** Cloudflare's terms don't allow serving video through its proxy on plans below Enterprise, and it doesn't let you turn off its own buffering. Plenty of people stream to a small group this way, but it's Cloudflare's call. To keep the pages on Cloudflare and send only the video around it, set up a [direct video address](#direct-video-address-video-around-cloudflare), or [video storage on Cloudflare R2](video-storage.md), or both.

#### Cloudflare Access instead of forward auth (optional)

Instead of Authentik forward auth, Cloudflare can check who gets in: **Zero Trust > Access > Applications > Add an application > Self-hosted**, for your club's domain, with a policy for your members' emails. Then add a **second application** for the path `/cast/` on the same domain with a **Bypass** policy (Everyone), so TVs can play cast links. Members still sign in to the app itself with OIDC (any provider, see [authentication.md](authentication.md)).

### NPM with Authentik in front (forward auth)

This is Authentik's own NPM setup, plus the extra lines VHS Time needs. Put it all in the **Advanced** tab (replace `authentik-server:9000` with your Authentik address):

```nginx
proxy_buffers 8 16k;          # Authentik sends large headers
proxy_buffer_size 32k;
port_in_redirect off;

location / {
    proxy_pass $forward_scheme://$server:$port;
    # NPM's own settings don't apply inside a custom "location /", so the address headers,
    # WebSockets and streaming are all set here
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $http_connection;
    proxy_buffering off;
    proxy_request_buffering off;

    auth_request /outpost.goauthentik.io/auth/nginx;
    error_page 401 = @goauthentik_proxy_signin;
    auth_request_set $auth_cookie $upstream_http_set_cookie;
    add_header Set-Cookie $auth_cookie;
}

# TVs can't sign in: cast links skip Authentik (the app checks them itself)
location ^~ /cast/ {
    proxy_pass $forward_scheme://$server:$port;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_buffering off;
}

location /outpost.goauthentik.io {
    proxy_pass http://authentik-server:9000/outpost.goauthentik.io;
    proxy_set_header Host $host;
    proxy_set_header X-Original-URL $scheme://$http_host$request_uri;
    add_header Set-Cookie $auth_cookie;
    auth_request_set $auth_cookie $upstream_http_set_cookie;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
}

location @goauthentik_proxy_signin {
    internal;
    add_header Set-Cookie $auth_cookie;
    return 302 /outpost.goauthentik.io/start?rd=$scheme://$http_host$request_uri;
}
```

Add `real_ip_header CF-Connecting-IP;` at the top too if Cloudflare's orange cloud is on. In Authentik, create a **Proxy Provider** in *Forward auth (single application)* mode for the domain, add it to an application and to the embedded outpost. See [authentication.md](authentication.md) for how this front door and the app's own sign-in work together.

---

## Direct video address (video around Cloudflare)

Keep the club's address on Cloudflare (pages, sign-in, chat), and send **only the video** from a second address that points straight at your server. The app gives each member's browser a private link for the movie (good for 12 hours, and only while they're signed in), and sends TVs there too. That address answers nothing but video and TV links: every other page there is "not found".

**What it costs you:** the second address shows your home's internet address publicly (DNS records are public, and sites keep their history). Someone could then aim traffic straight at your connection, which Cloudflare would otherwise absorb. Only that address is exposed, and it serves nothing without a valid link. A blocker like CrowdSec in front of NPM (NPMplus has it built in) adds a layer against scanners and brute-force attempts.

### 1. DNS (Cloudflare)

Add an `A` record, for example `video`, pointing to your home's internet address, with the proxy status **DNS only** (grey cloud). If your internet address changes from time to time, run a dynamic DNS updater for that record (for example the `cloudflare-ddns` apps on Unraid), set to keep it **not proxied**.

### 2. Nginx Proxy Manager

Add a **Proxy Host** for `video.example.com`, forwarding to the app (the same address and port as the club's host):

1. **Details:** scheme `http`, the app's address and port. **Websockets Support** isn't needed. Don't add Authentik here: the link is the permission.
2. **SSL:** a Let's Encrypt certificate. With the grey cloud, the HTTP challenge works if port 80 reaches NPM; otherwise use the **DNS challenge** with a Cloudflare API token. Turn on **Force SSL**.
3. **Advanced:** only video and TV links get through:

   ```nginx
   location / { return 404; }
   location ~ ^/(v|cast)/ {
       proxy_pass $forward_scheme://$server:$port;
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
       proxy_http_version 1.1;
       proxy_buffering off;
       proxy_request_buffering off;
   }
   ```

Your router already forwards port 443 to NPM for the club's address, so nothing changes there. (If you limited port 443 to Cloudflare's addresses, members' players now need to reach it directly: keep that limit on the club's host in NPM instead of on the router.)

### 3. The app

**Settings > Direct video address:** type `https://video.example.com` and save (or set `VIDEO_URL=https://video.example.com` in `.env`). The page reloads, and the card checks the address from your browser:

- **Working:** video now comes straight from your server.
- **Through Cloudflare:** it works, but the DNS record is still proxied. Switch it to DNS only.
- **Not working:** the address doesn't reach the app, or a sign-in page is in the way. Check the DNS record, the proxy host and its certificate.

While the address can't be reached, members' players quietly fall back to the club's own address, so movie night still works.

**Check from outside:** open `https://video.example.com/` on a phone using mobile data. It should say `Not found`: nothing of the club is there without a link.

---

## Traefik

Traefik streams responses without buffering by default, and passes WebSockets automatically. Labels on the VHS Time service (add a `docker-compose.override.yml` next to `docker-compose.yml`, so app updates never overwrite them):

```yaml
services:
  vhs-time:
    labels:
      traefik.enable: "true"
      traefik.http.routers.vhs.rule: Host(`movies.example.com`)
      traefik.http.routers.vhs.entrypoints: websecure
      traefik.http.routers.vhs.tls.certresolver: letsencrypt
      traefik.http.services.vhs.loadbalancer.server.port: "3000"
    networks: [proxy]
networks:
  proxy:
    external: true
```

`.env`: `TRUST_PROXY=true`. (Don't add Traefik's `buffering` middleware: it would hold video back.)

### Traefik with Authentik in front (forward auth)

Add a forward-auth middleware, a router for Authentik's outpost path, and a router for `/cast/` without the middleware:

```yaml
services:
  vhs-time:
    labels:
      traefik.enable: "true"
      # the club, behind Authentik
      traefik.http.routers.vhs.rule: Host(`movies.example.com`)
      traefik.http.routers.vhs.entrypoints: websecure
      traefik.http.routers.vhs.tls.certresolver: letsencrypt
      traefik.http.routers.vhs.middlewares: authentik@docker
      # cast links skip Authentik (the longer rule wins)
      traefik.http.routers.vhs-cast.rule: Host(`movies.example.com`) && PathPrefix(`/cast/`)
      traefik.http.routers.vhs-cast.entrypoints: websecure
      traefik.http.routers.vhs-cast.tls.certresolver: letsencrypt
      traefik.http.routers.vhs-cast.service: vhs
      traefik.http.services.vhs.loadbalancer.server.port: "3000"
      # the forward-auth middleware
      traefik.http.middlewares.authentik.forwardauth.address: http://authentik-server:9000/outpost.goauthentik.io/auth/traefik
      traefik.http.middlewares.authentik.forwardauth.trustForwardHeader: "true"
      traefik.http.middlewares.authentik.forwardauth.authResponseHeaders: X-authentik-username,X-authentik-groups,X-authentik-email,X-authentik-name,X-authentik-uid
```

And on the Authentik server's service, a router so `/outpost.goauthentik.io/` on your club's domain reaches Authentik:

```yaml
      traefik.http.routers.vhs-outpost.rule: Host(`movies.example.com`) && PathPrefix(`/outpost.goauthentik.io/`)
      traefik.http.routers.vhs-outpost.entrypoints: websecure
      traefik.http.routers.vhs-outpost.tls.certresolver: letsencrypt
```

In Authentik, create a **Proxy Provider** in *Forward auth (single application)* mode for the domain and add it to the embedded outpost.

---

## Cast links and forward auth

A TV can't sign in, so cast links (`/cast/…`) have to skip a forward-auth gate. The app checks them itself: each link plays one movie, expires after the movie's length plus 3 hours, stops working if used from more than 2 addresses, and admins can revoke them all. The NPM and Traefik setups above already include the `/cast/` exception.

**Test it:** `curl -I https://movies.example.com/cast/test/master.m3u8` should get a **404** from the app, not a redirect to Authentik. Or use **Test TV links** in Settings.

Without forward auth (the app's own OIDC sign-in only), nothing extra is needed.
