# Video storage (Cloudflare R2)

Movie night can take a lot of upload: each viewer streams up to the bitrate limit in **Settings > Video quality** (6 Mbps by default), so ten people need about 60 Mbps from your home connection. With video storage on, the app copies each movie to a private [Cloudflare R2](https://www.cloudflare.com/developer-platform/products/r2/) bucket once, and members' players download it from there. Your home connection uploads each movie once instead of once per viewer.

It also keeps video off Cloudflare's proxy, which Cloudflare's terms don't allow for video on plans below Enterprise. R2 is one of Cloudflare's paid services, which is the kind those terms allow.

It works on its own, or together with the [direct video address](reverse-proxy.md#direct-video-address-video-around-cloudflare). The player tries video storage first, then the direct video address, then the club's own address, so a movie still plays if one of them doesn't answer.

## What it costs

R2 charges for what's stored, not for downloads:

- **Storage:** the first 10 GB a month are free, then about 1.5 to 2 cents per GB a month. The app keeps only this round's and last round's movie (like cleanup), so with 1080p plus the 720p and 480p versions that's usually 5 to 15 GB.
- **Downloads:** free. Ten people watching costs the same as one.
- **Requests:** the free tier (a million uploads and ten million downloads a month) is far more than a club uses.

Check [R2's pricing page](https://developers.cloudflare.com/r2/pricing/) for current prices. R2 needs a payment method on your Cloudflare account, even if you stay in the free tier.

## How it works

- **Uploading:** once a movie is picked and prepared, the app uploads its video to the bucket (the quality levels too), in 32 MB parts. Settings > Video storage shows how far it's got. A failed upload is tried again every 10 minutes, or straight away with **Try uploading again**.
- **Playing:** the Watch page gets a private link to the movie in the bucket, good for **6 hours**. Links are only made for signed-in members, but unlike the direct video address, a link keeps working for those 6 hours even if the member signs out. The playlists for the quality levels stay on your server, behind the sign-in.
- **TVs:** a cast link still points at your server, which checks it (revoked, expired, used from too many places) and then sends the TV on to the bucket.
- **Until it's uploaded:** video comes from the direct video address or the club's own address, as before.
- **Cleanup:** when a round ends, the movie from two rounds back is deleted from the bucket. A movie that's prepared again is uploaded again, and its old copy deleted. Switching storage off empties the bucket's `vhs-time/` folder.
- **Streams page:** viewers playing from storage show there marked **from storage, estimated**. Their video doesn't pass through your server, so the app estimates it from where they are in the movie. They aren't counted in **Live bandwidth** or **Sent**, which are what your server sends. TVs playing from storage aren't shown.

## Setting it up

### 1. Make a bucket

1. In the Cloudflare dashboard, open **R2 Object Storage**. The first time, R2 asks you to add a payment method.
2. Select **Create bucket**. Give it a name, such as `vhs-time`. Leave **Location** on Automatic and **Default storage class** on Standard.
3. Leave the bucket **private**: don't switch on its public development URL or add a custom domain. The app makes its own private links.

### 2. Let the club's pages read from it (CORS)

Computers play the quality levels with a player that fetches the video the way a page fetches data, which a bucket only allows for the addresses you list.

1. Open the bucket, then **Settings**.
2. Under **CORS Policy**, select **Add CORS policy**, and on the **JSON** tab paste this, with your club's address in place of `https://movies.example.com`:

```json
[
  {
    "AllowedOrigins": ["https://movies.example.com"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["Range"],
    "ExposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges"],
    "MaxAgeSeconds": 3600
  }
]
```

3. Select **Save**.

### 3. Make a key for the app

1. On the **R2 Object Storage** overview page, select **Manage API tokens** (under Account details), then **Create API token** (an *Account API token* keeps working if your own Cloudflare user changes).
2. **Permissions:** Object Read & Write.
3. **Specify bucket(s):** apply to this bucket only.
4. Create it, then copy the **Access Key ID** and the **Secret Access Key**. The secret is shown only once.
5. Note your **Account ID**, also on the R2 overview page (32 letters and numbers).

### 4. Fill it in

In **Settings > Video storage (Cloudflare R2)**, type the account ID, bucket name, access key ID and secret, tick **Play movies from video storage**, and save. The secret is stored encrypted, like the app's other passwords. The page reloads (the browser may then load video from the bucket).

Then select **Check storage**. The app puts a small file in the bucket and reads it back, and your browser then reads it through a private link. It says:

- **Working:** the app can upload, and browsers can play from it.
- **R2 refused the key:** check the access key ID, the secret, and that the token can read and write this bucket.
- **R2 has no bucket by that name:** check the bucket name (and the account ID).
- **Browsers can't read from it:** the CORS policy in step 2 is missing, or has a different address than the one you opened the club with.

This round's and last round's movies are uploaded within a minute or so. Settings shows each one, and how much space they use.

### Setting it in `.env` instead

You can set it in `.env` (or the Unraid template) instead. Set like this, it's on, and the fields in Settings can't be changed:

```bash
R2_ACCOUNT_ID=0123456789abcdef0123456789abcdef
R2_BUCKET=vhs-time
R2_ACCESS_KEY_ID=...
R2_SECRET_ACCESS_KEY=...
```

## Checking it on movie night

- On the Streams page, viewers playing from storage show **from storage, estimated**, and Live bandwidth stays near zero.
- In your router or Unraid's network stats, your upload stays low while people watch.
- If something's wrong with the bucket, players fall back to your server without anyone noticing, and Settings > Video storage shows what failed.
