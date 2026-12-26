'use strict';
// A small client for Cloudflare R2 (it speaks Amazon S3's language): signing requests (AWS Signature Version 4),
// uploading a file in parts, deleting, listing, and making signed links that let a browser download one file for a
// few hours. Written here instead of pulling in Amazon's SDK, which is many megabytes for these few calls.
const crypto = require('crypto');
const fs = require('fs');

const hash = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const EMPTY_HASH = hash('');
const UNSIGNED = 'UNSIGNED-PAYLOAD';
// S3's own encoding: everything but letters, digits and -._~ (and the path's slashes) as %XX in capitals
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (p) => p.split('/').map(enc).join('/');
const amzDate = (d) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, ''); // 20130524T000000Z

/**
 * Signs one request (AWS Signature Version 4). query and headers are plain objects; returns what to send: the full
 * query (with the signature for a link) or the Authorization header. `link` makes a signed link instead (expires in seconds).
 */
function sign({
  method,
  host,
  path,
  query = {},
  headers = {},
  payloadHash = UNSIGNED,
  accessKey,
  secretKey,
  region = 'auto',
  service = 's3',
  date = new Date(),
  link = 0,
}) {
  const stamp = amzDate(date),
    day = stamp.slice(0, 8);
  const scope = `${day}/${region}/${service}/aws4_request`;
  const h = {
    host,
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])),
  };
  if (!link) {
    h['x-amz-date'] = stamp;
    h['x-amz-content-sha256'] = payloadHash;
  }
  const names = Object.keys(h).sort();
  const signedHeaders = names.join(';');
  const q = { ...query };
  if (link) {
    Object.assign(q, {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${accessKey}/${scope}`,
      'X-Amz-Date': stamp,
      'X-Amz-Expires': String(link),
      'X-Amz-SignedHeaders': signedHeaders,
    });
  }
  const canonicalQuery = Object.keys(q)
    .sort()
    .map((k) => `${enc(k)}=${enc(q[k])}`)
    .join('&');
  const canonical = [
    method,
    encPath(path),
    canonicalQuery,
    names.map((n) => `${n}:${h[n]}\n`).join(''),
    signedHeaders,
    link ? UNSIGNED : payloadHash,
  ].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, hash(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, day), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  if (link) return { query: `${canonicalQuery}&X-Amz-Signature=${signature}`, signature };
  return {
    headers: {
      ...headers,
      'x-amz-date': stamp,
      'x-amz-content-sha256': payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    query: canonicalQuery,
    signature,
  };
}

const xmlValue = (xml, tag) => {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml || '');
  return m
    ? m[1]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
    : '';
};
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** What went wrong, in words an admin can act on. */
function problem(status, body, what) {
  const code = xmlValue(body, 'Code');
  const said = xmlValue(body, 'Message');
  if (status === 403 || code === 'AccessDenied' || code === 'SignatureDoesNotMatch' || code === 'InvalidAccessKeyId')
    return `R2 refused the key (${code || status}): check the access key, the secret, and that the key may read and write this bucket`;
  if (status === 404 || code === 'NoSuchBucket') return `R2 has no bucket by that name (${code || status})`;
  return `R2 ${what} failed (${code || `HTTP ${status}`}${said ? `: ${said}` : ''})`;
}

/**
 * cfg: { endpoint: 'https://<account>.r2.cloudflarestorage.com', bucket, accessKey, secretKey }.
 * Objects are addressed by path (endpoint/bucket/key), which R2 always supports.
 */
function createR2(cfg, { fetchImpl = fetch, partBytes = 32 * 1024 * 1024 } = {}) {
  const base = new URL(cfg.endpoint);
  const host = base.host;
  const pathOf = (key) => `/${cfg.bucket}${key ? `/${key}` : ''}`;

  async function send(method, key, { query = {}, headers = {}, body = null, what = 'request', okStatus = [200] } = {}) {
    const payloadHash = body ? hash(body) : EMPTY_HASH;
    const s = sign({
      method,
      host,
      path: pathOf(key),
      query,
      headers,
      payloadHash,
      accessKey: cfg.accessKey,
      secretKey: cfg.secretKey,
    });
    const url = `${base.origin}${encPath(pathOf(key))}${s.query ? `?${s.query}` : ''}`;
    let res;
    try {
      // a 32 MB part on a slow home upload can take minutes
      res = await fetchImpl(url, {
        method,
        headers: s.headers,
        body: body || undefined,
        signal: AbortSignal.timeout(body && body.length > 1e6 ? 900_000 : 60_000),
      });
    } catch (e) {
      throw new Error(`Can't reach R2 at ${host}: ${e.cause ? e.cause.code || e.cause.message : e.message}`);
    }
    const text = method === 'HEAD' ? '' : await res.text();
    if (!okStatus.includes(res.status)) throw new Error(problem(res.status, text, what));
    return { status: res.status, text, headers: res.headers };
  }

  return {
    host,
    origin: base.origin,
    put: (key, body, type = 'application/octet-stream') =>
      send('PUT', key, { body, headers: { 'content-type': type }, what: 'upload' }),
    get: async (key) => (await send('GET', key, { what: 'download' })).text,
    del: (key) => send('DELETE', key, { what: 'delete', okStatus: [200, 204] }),
    /** Every key under a prefix (for deleting a movie's files). */
    async list(prefix) {
      const keys = [];
      let token = '';
      do {
        const query = { 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) };
        const { text } = await send('GET', '', { query, what: 'listing' });
        for (const m of text.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(m[1].replace(/&amp;/g, '&'));
        token = /<IsTruncated>true<\/IsTruncated>/.test(text) ? xmlValue(text, 'NextContinuationToken') : '';
      } while (token);
      return keys;
    },
    async delPrefix(prefix) {
      const keys = await this.list(prefix);
      for (const k of keys) await this.del(k);
      return keys.length;
    },
    /**
     * Uploads a file in parts (32 MB each), so a big movie neither needs to sit in memory nor start over after one
     * failed part (each part is tried three times). onProgress(fraction) after each part.
     */
    async upload(key, file, type, onProgress = () => {}) {
      const size = fs.statSync(file).size;
      if (size <= partBytes) {
        await this.put(key, fs.readFileSync(file), type);
        onProgress(1);
        return size;
      }
      const start = await send('POST', key, {
        query: { uploads: '' },
        headers: { 'content-type': type },
        what: 'upload',
      });
      const uploadId = xmlValue(start.text, 'UploadId');
      if (!uploadId) throw new Error('R2 upload failed (no upload id)');
      const parts = [];
      const fd = fs.openSync(file, 'r');
      try {
        for (let n = 1, at = 0; at < size; n++, at += partBytes) {
          const len = Math.min(partBytes, size - at);
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, at);
          let etag = '';
          for (let attempt = 1; !etag; attempt++) {
            try {
              const r = await send('PUT', key, {
                query: { partNumber: String(n), uploadId },
                body: buf,
                what: 'upload',
              });
              etag = r.headers.get('etag') || '';
              if (!etag) throw new Error('R2 upload failed (no ETag for a part)');
            } catch (e) {
              if (attempt >= 3) throw e;
              await new Promise((r) => setTimeout(r, 2000 * attempt));
            }
          }
          parts.push({ n, etag });
          onProgress((at + len) / size);
        }
        const xml = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.n}</PartNumber><ETag>${xmlEsc(p.etag)}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
        const done = await send('POST', key, {
          query: { uploadId },
          body: Buffer.from(xml),
          headers: { 'content-type': 'application/xml' },
          what: 'upload',
        });
        if (/<Error>/.test(done.text)) throw new Error(problem(200, done.text, 'upload'));
        return size;
      } catch (e) {
        await send('DELETE', key, { query: { uploadId }, what: 'cancel', okStatus: [200, 204, 404] }).catch(() => {});
        throw e;
      } finally {
        fs.closeSync(fd);
      }
    },
    /** A link that downloads one file for `seconds` (at most 7 days), with no sign-in: the signature is the permission. */
    link(key, seconds) {
      const s = sign({
        method: 'GET',
        host,
        path: pathOf(key),
        accessKey: cfg.accessKey,
        secretKey: cfg.secretKey,
        link: seconds,
      });
      return `${base.origin}${encPath(pathOf(key))}?${s.query}`;
    },
  };
}

/** The R2 address for an account ID (or a full address, e.g. one of R2's regional ones), checked. */
function endpointOf(account) {
  const t = String(account || '').trim();
  if (!t) return '';
  if (/^[a-f0-9]{32}$/i.test(t)) return `https://${t.toLowerCase()}.r2.cloudflarestorage.com`;
  let u = null;
  try {
    u = new URL(t);
  } catch {
    /* below */
  }
  if (!u || u.protocol !== 'https:' || u.pathname !== '/' || u.search)
    throw new Error(
      "The account ID is the 32 letters and numbers on R2's overview page (or the full https:// address of your R2 storage)",
    );
  return u.origin;
}

module.exports = { createR2, endpointOf, sign };
