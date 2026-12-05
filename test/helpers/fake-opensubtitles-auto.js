const calls = [];
let mode = {};
const SRT = (t) => Buffer.from(`1\n00:00:01,000 --> 00:00:03,000\n${t}\n`);
global.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  calls.push({
    url: String(url),
    method: opts.method || 'GET',
    headers: opts.headers || {},
    body: opts.body ? JSON.parse(opts.body) : null,
  });
  const json = (status, b) => ({
    ok: status < 300,
    status,
    statusText: '',
    json: async () => b,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  if (u.pathname === '/api/v1/login')
    return opts.body && JSON.parse(opts.body).password === 'pw'
      ? json(200, { token: 'TOK', base_url: 'vip-api.opensubtitles.com' })
      : json(401, { message: 'Invalid username/password' });
  if (u.pathname === '/api/v1/infos/user')
    return json(200, { data: { level: 'Sub leecher', remaining_downloads: 19 } });
  if (u.pathname === '/api/v1/subtitles')
    return json(200, {
      data: (
        mode.results || [
          {
            attributes: {
              release: 'Arrival.2016.720p.HDTV.x264-OTHER',
              download_count: 90000,
              language: 'en',
              files: [{ file_id: 11, file_name: 'a.srt' }],
            },
          },
          {
            attributes: {
              release: 'Arrival.2016.1080p.BluRay.x264-SPARKS',
              download_count: 3000,
              language: 'en',
              from_trusted: true,
              files: [{ file_id: 22, file_name: 'b.srt' }],
            },
          },
          {
            attributes: {
              release: 'Arrival 2016 forced',
              download_count: 99999,
              language: 'en',
              foreign_parts_only: true,
              files: [{ file_id: 33, file_name: 'c.srt' }],
            },
          },
          {
            attributes: {
              release: 'Arrival.2016.WEBRip',
              download_count: 50,
              language: 'en',
              moviehash_match: true,
              files: [{ file_id: 44, file_name: 'd.srt' }],
            },
          },
          {
            attributes: {
              release: 'Arrival machine',
              download_count: 70000,
              language: 'en',
              machine_translated: true,
              files: [{ file_id: 55, file_name: 'e.srt' }],
            },
          },
          { attributes: { release: 'no files' } },
        ]
      ).map((d) => (mode.noHash && d.attributes ? { attributes: { ...d.attributes, moviehash_match: false } } : d)),
    });
  if (u.pathname === '/api/v1/download') {
    if (mode.limit) return json(406, { message: 'You have downloaded your allowed 20 subtitles for 24h' });
    const id = JSON.parse(opts.body).file_id;
    return json(200, {
      link: mode.evil ? 'https://evil.example.com/x.srt' : `https://www.opensubtitles.com/download/${id}.srt`,
      file_name: `${id}.srt`,
      remaining: 18,
      reset_time_utc: '2026-12-02T00:00:00Z',
    });
  }
  if (u.hostname === 'www.opensubtitles.com') {
    const id = u.pathname.split('/').pop();
    const b = SRT(`line from ${id}`);
    return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
  }
  return json(404, {});
};
module.exports = {
  calls,
  setMode: (m) => {
    mode = m;
  },
};
