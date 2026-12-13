'use strict';
// Downloading something with a size limit (posters, subtitle files): the size the server announces is checked before
// anything is downloaded, and the bytes are counted as they arrive too (that announcement is optional and could be
// wrong), so past the limit the download stops instead of the whole thing landing in memory first.

/** Whether the server says the body is bigger than max (false when it doesn't say). Cancels the body if so. */
function announcedTooBig(res, max) {
  const announced = Number(res.headers && res.headers.get && res.headers.get('content-length'));
  if (!(announced > max)) return false;
  dropBody(res);
  return true;
}

/** Stop a download that won't be read. */
function dropBody(res) {
  if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
}

/** The response body, or null as soon as it passes max bytes (the rest isn't downloaded). */
async function readUpTo(res, max) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const b = Buffer.from(await res.arrayBuffer());
    return b.length > max ? null : b;
  }
  const reader = res.body.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

module.exports = { readUpTo, announcedTooBig, dropBody };
