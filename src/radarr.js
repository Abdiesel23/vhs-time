'use strict';
// Talks to Radarr (v3 API, which Radarr 3, 4 and 5 all serve). Radarr does the hard parts: searching the
// indexers, picking a release that fits a quality profile, sending it to SABnzbd/NZBGet, and importing the file.
// This module only holds the settings and makes the calls; fetcher.js decides what to do with them.

const DEFAULTS = {
  enabled: false,
  url: '',
  autoStart: true, // start as soon as a movie is picked (off: an admin presses "Get it with Radarr")
  useLibrary: true, // if the library already has the movie, copy that file instead of downloading
  profileId: null, // quality profile for club downloads
  fallbackProfileId: null, // optional second profile, tried when the first finds nothing for a while
  fallbackAfterHours: 6,
  rootFolder: '', // the VHS Time media folder, as Radarr sees it (one of Radarr's root folders)
  libraryPath: '', // where the main movie library is, as Radarr sees it (e.g. /movies)
  maxSizeGB: 16, // safety net: a download bigger than this is cancelled and that release is blocked
  alertAfterHours: 12, // email the admins if nothing has started downloading by then
  retrySearchHours: 6, // ask Radarr to search again this often while nothing is found
  removeAfterImport: true, // forget the movie in Radarr once it has been handed over (keeps Radarr's list clean)
  deleteOriginal: true, // after converting a downloaded/copied file, keep only the converted one
};

class RadarrError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function createRadarr({ settings, fetchImpl = (...a) => fetch(...a), env = process.env }) {
  let last = null; // { ok, at, error, version } for the admin status card

  const envUrl = () => String(env.RADARR_URL || '').trim();
  const envKey = () => String(env.RADARR_API_KEY || '').trim();

  function config() {
    const c = { ...DEFAULTS, ...(settings.get('radarr', {}) || {}) };
    if (envUrl()) c.url = envUrl();
    return c;
  }
  const apiKey = () => envKey() || settings.getSecret('radarr.key') || '';
  const configured = () => !!(config().url && apiKey());
  const enabled = () => config().enabled && configured();

  const num = (v, lo, hi, name) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name} must be between ${lo} and ${hi}`);
    return Math.round(n * 10) / 10;
  };
  const cleanPath = (p) =>
    String(p || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/\/+$/, '');

  /** Admin form -> stored settings. Throws an Error with a friendly message on bad input. */
  function save(body) {
    const c = { ...DEFAULTS, ...(settings.get('radarr', {}) || {}) };
    const next = { ...c };
    for (const k of ['enabled', 'autoStart', 'useLibrary', 'removeAfterImport', 'deleteOriginal'])
      if (typeof body[k] === 'boolean') next[k] = body[k];
    if (body.url !== undefined && !envUrl()) {
      const u = String(body.url).trim().replace(/\/+$/, '');
      if (u && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(u))
        throw new Error('The Radarr address should look like http://192.168.1.50:7878');
      next.url = u;
    }
    if (body.profileId !== undefined) next.profileId = body.profileId ? Number(body.profileId) : null;
    if (body.fallbackProfileId !== undefined)
      next.fallbackProfileId = body.fallbackProfileId ? Number(body.fallbackProfileId) : null;
    if (next.fallbackProfileId && next.fallbackProfileId === next.profileId) next.fallbackProfileId = null;
    if (body.rootFolder !== undefined) next.rootFolder = cleanPath(body.rootFolder);
    if (body.libraryPath !== undefined) next.libraryPath = cleanPath(body.libraryPath);
    if (body.fallbackAfterHours !== undefined)
      next.fallbackAfterHours = num(body.fallbackAfterHours, 1, 168, 'Hours before the second profile');
    if (body.maxSizeGB !== undefined) next.maxSizeGB = num(body.maxSizeGB, 0, 500, 'The size limit (GB)');
    if (body.alertAfterHours !== undefined)
      next.alertAfterHours = num(body.alertAfterHours, 1, 336, 'Hours before you get an email');
    if (body.retrySearchHours !== undefined)
      next.retrySearchHours = num(body.retrySearchHours, 1, 72, 'Hours between searches');
    if (next.enabled && !next.profileId && body.enabled === true)
      throw new Error('Choose a quality profile first (press "Test connection" to load them)');
    if (next.enabled && !next.rootFolder && body.enabled === true)
      throw new Error("Choose the VHS Time folder from Radarr's root folders first");
    if (typeof body.apiKey === 'string' && body.apiKey.trim() && !envKey()) {
      const k = body.apiKey.trim();
      if (!/^[A-Za-z0-9]{20,64}$/.test(k))
        throw new Error('That does not look like a Radarr API key (Settings > General > Security in Radarr)');
      settings.setSecret('radarr.key', k);
    }
    if (body.clearApiKey === true && !envKey()) settings.setSecret('radarr.key', '');
    settings.set('radarr', next); // an address in .env always wins over this one (see config())
  }

  /** For "Test connection": try the typed address and key, and put the old ones back if Radarr can't be reached with them. */
  async function tryTyped(body, check) {
    const before = { cfg: settings.get('radarr', null), key: settings.getSecret('radarr.key'), last };
    save(body);
    try {
      return await check();
    } catch (e) {
      settings.set('radarr', before.cfg || {});
      settings.setSecret('radarr.key', before.key || '');
      last = before.last;
      throw e;
    }
  }

  function view() {
    const c = config();
    return {
      ...c,
      hasApiKey: !!apiKey(),
      urlFromEnv: !!envUrl(),
      keyFromEnv: !!envKey(),
      configured: configured(),
      ready: enabled(),
      last,
    };
  }

  async function call(method, path, { query, body } = {}) {
    const c = config();
    const key = apiKey();
    if (!c.url || !key) throw new RadarrError('Radarr is not set up yet (address and API key)');
    const qs = query
      ? '?' +
        new URLSearchParams(
          Object.entries(query)
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => [k, String(v)]),
        ).toString()
      : '';
    let res;
    try {
      res = await fetchImpl(`${c.url}/api/v3${path}${qs}`, {
        method,
        headers: {
          'X-Api-Key': key,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
        // Never follow a redirect: the API key travels in a header that isn't dropped when a redirect leads to another
        // server (a proxy's sign-in page, say), so it would go wherever the redirect points.
        redirect: 'manual',
      });
    } catch (e) {
      last = { ok: false, at: new Date().toISOString(), error: `Could not reach Radarr at ${c.url}` };
      throw new RadarrError(
        `Could not reach Radarr at ${c.url}. Use the address the server can reach it on, e.g. http://192.168.1.50:7878`,
      );
    }
    if (res.status >= 300 && res.status < 400) {
      let to = '';
      try {
        to = new URL(res.headers.get('location') || '', c.url).origin; // where to (just the address, no details)
      } catch {
        /* no usable Location */
      }
      last = { ok: false, at: new Date().toISOString(), error: "The address redirects, so it isn't Radarr's own" };
      throw new RadarrError(
        `${c.url} sends requests on${to ? ` to ${to}` : ' somewhere else'}, so it isn't Radarr's own address (the API key was not sent there). Use the address Radarr has on your network, e.g. http://192.168.1.50:7878`,
        502,
      );
    }
    if (res.status === 401) {
      last = { ok: false, at: new Date().toISOString(), error: 'API key refused' };
      throw new RadarrError(
        'Radarr refused the API key. Copy it again from Radarr: Settings > General > Security.',
        401,
      );
    }
    if (!res.ok) {
      let detail = '';
      try {
        const j = await res.json();
        detail = Array.isArray(j)
          ? j
              .map((x) => x.errorMessage || x.message)
              .filter(Boolean)
              .join('; ')
          : j.message || j.errorMessage || '';
      } catch {
        /* not JSON */
      }
      throw new RadarrError(`Radarr answered with an error (${res.status})${detail ? `: ${detail}` : ''}`, res.status);
    }
    // Read the reply before calling the connection good: an address that goes through a proxy or sign-in page answers
    // "200 OK" with a web page, not Radarr's data
    let data = null;
    if (res.status !== 204) {
      const text = await res.text();
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        last = { ok: false, at: new Date().toISOString(), error: "The address answered, but it isn't Radarr" };
        throw new RadarrError(
          `${c.url} answered, but not the way Radarr does. Use Radarr's own address on your network, not one that goes through Authentik or another proxy, e.g. http://192.168.1.50:7878`,
          502,
        );
      }
    }
    last = { ...(last || {}), ok: true, at: new Date().toISOString(), error: '' };
    return data;
  }

  return {
    config,
    view,
    save,
    tryTyped,
    enabled,
    configured,
    call,
    DEFAULTS,
    async test() {
      const st = await call('GET', '/system/status');
      const [profiles, roots] = await Promise.all([call('GET', '/qualityprofile'), call('GET', '/rootfolder')]);
      last = { ok: true, at: new Date().toISOString(), error: '', version: st.version };
      return {
        version: st.version,
        profiles: (profiles || []).map((p) => ({ id: p.id, name: p.name })),
        rootFolders: (roots || []).map((r) => ({
          path: cleanPath(r.path),
          freeSpace: r.freeSpace || null,
          accessible: r.accessible !== false,
        })),
      };
    },
    byTmdb: async (tmdbId) => ((await call('GET', '/movie', { query: { tmdbId } })) || [])[0] || null,
    movie: (id) => call('GET', `/movie/${id}`),
    lookup: (tmdbId) => call('GET', '/movie/lookup/tmdb', { query: { tmdbId } }),
    lookupImdb: async (imdbId) => {
      const r = await call('GET', '/movie/lookup/imdb', { query: { imdbId } });
      return Array.isArray(r) ? r[0] || null : r || null;
    },
    add: (movie) => call('POST', '/movie', { body: movie }),
    update: (movie) => call('PUT', `/movie/${movie.id}`, { body: movie }),
    remove: (id, deleteFiles) =>
      call('DELETE', `/movie/${id}`, { query: { deleteFiles: !!deleteFiles, addImportExclusion: false } }),
    search: (id) => call('POST', '/command', { body: { name: 'MoviesSearch', movieIds: [id] } }),
    command: (id) => call('GET', `/command/${id}`),
    history: async (movieId) => (await call('GET', '/history/movie', { query: { movieId } })) || [],
    rootFolders: async () => (await call('GET', '/rootfolder')) || [],
    profiles: async () => (await call('GET', '/qualityprofile')) || [],
    systemHealth: async () => (await call('GET', '/health')) || [],
    // Radarr only asks SABnzbd/NZBGet for progress about once a minute on its own; this makes it ask now
    refreshDownloads: () => call('POST', '/command', { body: { name: 'RefreshMonitoredDownloads' } }),
    queue: async (movieId) => (await call('GET', '/queue/details', { query: { movieId, includeMovie: false } })) || [],
    dropFromQueue: (queueId, blocklist) =>
      call('DELETE', `/queue/${queueId}`, {
        query: { removeFromClient: true, blocklist: !!blocklist, skipRedownload: true },
      }),
  };
}

/**
 * Everything that would stop a club download, in plain words. Each problem: { level: 'error' | 'warning', text }.
 * Checks Radarr itself (its own health page), the VHS Time root folder, and this container's side (library mount,
 * media folder writable). Never throws.
 */
async function radarrHealth(radarr, { libraryMounted, mediaWritable } = {}) {
  const c = radarr.config();
  const problems = [];
  const add = (level, text) => {
    if (!problems.some((p) => p.text === text)) problems.push({ level, text });
  };
  if (!mediaWritable)
    add(
      'error',
      "VHS Time can't write to its media folder, so nothing can be copied or converted there. Check the folder's permissions (see RADARR.md).",
    );
  if (c.useLibrary && c.libraryPath && !libraryMounted)
    add(
      'warning',
      'Your movie library is not mounted in VHS Time (/library), so movies you already have will be downloaded again instead of copied. Set LIBRARY_PATH in your .env file and recreate the container.',
    );
  let roots;
  try {
    roots = await radarr.rootFolders();
  } catch (e) {
    add('error', `Can't reach Radarr: ${e.message}`);
    return problems;
  }
  const norm = (p) =>
    String(p || '')
      .replace(/\\/g, '/')
      .replace(/\/+$/, '');
  const root = roots.find((r) => norm(r.path) === norm(c.rootFolder));
  if (c.rootFolder && !root)
    add(
      'error',
      `The VHS Time folder (${c.rootFolder}) is no longer one of Radarr's root folders. Add it again in Radarr: Settings > Media Management > Root Folders.`,
    );
  else if (root && root.accessible === false)
    add(
      'error',
      `Radarr can't reach the VHS Time folder (${c.rootFolder}). Check the path mapping in Radarr's Docker template and the folder's permissions.`,
    );
  else if (root && root.freeSpace != null && root.freeSpace < 30e9)
    add('warning', `The VHS Time folder is almost full (${(root.freeSpace / 1e9).toFixed(0)} GB free).`);
  try {
    for (const h of await radarr.systemHealth()) {
      const type = String(h.type || '').toLowerCase();
      // Radarr's own checks that matter for getting a movie: indexers, download clients, root folders, importing
      if (
        type === 'error' ||
        (type === 'warning' && /Indexer|DownloadClient|RootFolder|Import|RemotePath|Mount/i.test(h.source || ''))
      ) {
        add(type === 'error' ? 'error' : 'warning', `Radarr says: ${String(h.message || '').slice(0, 300)}`);
      }
    }
  } catch {
    /* older Radarr without /health: the checks above still run */
  }
  return problems;
}

/**
 * Decides which of Radarr's problems are worth telling the admins about. A problem has to show up on `after` checks in
 * a row (3 checks, 5 minutes apart: about 15 minutes), so a short blip, like a nightly backup or update restarting
 * Radarr, never sends an email. Then the same problem isn't told again for `quietHours`.
 * "Can't reach Radarr" counts as one problem whatever the reason given (refused, timed out...), since that can change
 * from one check to the next while Radarr is down.
 */
function createAlertGate({ after = 3, quietHours = 12 } = {}) {
  const streak = new Map(); // problem -> checks in a row it's been there
  const told = new Map(); // problem -> when the admins were last told
  const keyOf = (text) => (/^Can't reach Radarr\b/.test(text) ? "Can't reach Radarr" : text);
  return {
    /** Takes this check's problems; returns the ones to tell the admins about now. */
    check(list, now = Date.now()) {
      const seen = new Set(list.filter((p) => p.level === 'error').map((p) => keyOf(p.text)));
      for (const k of [...streak.keys()]) if (!seen.has(k)) streak.delete(k); // gone: the count starts over
      for (const k of seen) streak.set(k, (streak.get(k) || 0) + 1);
      return list.filter((p) => {
        const k = keyOf(p.text);
        if (p.level !== 'error' || streak.get(k) !== after || (told.has(k) && now - told.get(k) <= quietHours * 3600e3))
          return false;
        told.set(k, now);
        return true;
      });
    },
  };
}

module.exports = { createRadarr, createAlertGate, radarrHealth, RadarrError, RADARR_DEFAULTS: DEFAULTS };
