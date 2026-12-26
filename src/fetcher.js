'use strict';
// Gets a picked movie's file through Radarr, then hands it to the app like a file an admin attached by hand.
//
//   1. Radarr already has the file in the main library   -> copy it from the read-only library mount into the media folder
//   2. Radarr knows the movie but has no file yet        -> switch it to the club's quality profile for now and search;
//                                                           once it lands in the library, copy it (1), and put the
//                                                           movie's own profile back
//   3. Radarr has never heard of it                      -> add it with the club's quality profile and the VHS Time folder as
//                                                           its root folder; Radarr downloads and imports it straight there
//
// While a download is waiting: big releases and disc images are cancelled, the search is repeated now and then, the movie can
// move to a second quality profile, and the admins get an email if nothing turns up. Everything is optional and stoppable,
// and adding a file by hand always still works.

const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

const ACTIVE = ['checking', 'copying', 'searching', 'downloading', 'importing'];
const SUB_EXT = new Set(['.srt', '.vtt']);
const HOUR = 3600e3;
const SPARE_BYTES = 2e9; // left free on the media folder's disk after a library copy
const gb = (n) => (n / 1e9).toFixed(1);
// Disc images (a Blu-ray or DVD copied as a whole disc) can't be played or converted: they're turned away
const DISC_NAME =
  /(^|[^a-z0-9])(iso|img|bdmv|video_ts|bd25|bd50|bd66|bd100|dvd5|dvd9|complete[ ._-]*(uhd[ ._-]*)?blu-?ray)([^a-z0-9]|$)/i;
/** Is this download in Radarr's queue a disc image? By Radarr's own quality (BR-DISK), or by its name. */
const discRelease = (item) =>
  /^br-?disk$/i.test(String((item.quality && item.quality.quality && item.quality.quality.name) || '')) ||
  DISC_NAME.test(String(item.title || ''));
/** Is this file (as Radarr names it) part of a disc image? An .iso/.img, or a file inside a disc's BDMV or VIDEO_TS folder. */
const discFile = (p) => /\.(iso|img)$/i.test(String(p)) || /[\\/](bdmv|video_ts)[\\/]/i.test(String(p));
/** Free space on the disk holding this folder, or Infinity if it can't be told. */
function freeBytes(dir) {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return Infinity;
  }
}

function createFetcher({
  db,
  radarr,
  mediaDir,
  libraryDir,
  getMovie,
  attach,
  onChange = () => {},
  notifyAdmins = () => {},
  log = console,
  now = () => Date.now(),
  freeSpace = freeBytes,
}) {
  const copies = new Map(); // movieId -> AbortController for a copy in progress
  let lastRefresh = 0;
  const busy = new Set(); // movies being worked on right now (no overlapping ticks)
  const iso = (t = now()) => new Date(t).toISOString();

  const row = (movieId) => db.prepare('SELECT * FROM fetches WHERE movie_id = ?').get(movieId);
  function put(movieId, fields) {
    const cur = row(movieId);
    const next = {
      ...(cur || {
        status: 'checking',
        radarr_id: null,
        owned: 0,
        stage: 1,
        progress: 0,
        size: null,
        release: '',
        note: '',
        error: '',
        alerted: 0,
        started_at: iso(),
        stage_at: iso(),
        searched_at: null,
        restore: null,
      }),
      ...fields,
      updated_at: iso(),
    };
    db.prepare(
      `INSERT INTO fetches(movie_id, status, radarr_id, owned, stage, progress, size, release, note, error, alerted, started_at, stage_at, searched_at, updated_at, restore)
      VALUES (@movie_id, @status, @radarr_id, @owned, @stage, @progress, @size, @release, @note, @error, @alerted, @started_at, @stage_at, @searched_at, @updated_at, @restore)
      ON CONFLICT(movie_id) DO UPDATE SET status=@status, radarr_id=@radarr_id, owned=@owned, stage=@stage, progress=@progress, size=@size, release=@release,
        note=@note, error=@error, alerted=@alerted, started_at=@started_at, stage_at=@stage_at, searched_at=@searched_at, updated_at=@updated_at, restore=@restore`,
    ).run(
      Object.fromEntries(
        [
          'status',
          'radarr_id',
          'owned',
          'stage',
          'progress',
          'size',
          'release',
          'note',
          'error',
          'alerted',
          'started_at',
          'stage_at',
          'searched_at',
          'updated_at',
          'restore',
        ]
          .map((k) => [k, next[k] ?? null])
          .concat([['movie_id', movieId]]),
      ),
    );
    return next;
  }

  // ── paths: Radarr's view of a file -> where this container sees it ──
  const norm = (p) =>
    String(p || '')
      .replace(/\\/g, '/')
      .replace(/\/+$/, '');
  const under = (p, root) => !!root && (norm(p) === norm(root) || norm(p).startsWith(norm(root) + '/'));
  function toLocal(radarrPath, radarrRoot, localRoot) {
    const rest = norm(radarrPath).slice(norm(radarrRoot).length).replace(/^\/+/, '');
    const abs = path.resolve(localRoot, rest);
    return abs === localRoot || abs.startsWith(localRoot + path.sep) ? abs : null;
  }
  const isFile = (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const safeName = (s) =>
    String(s)
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'Movie';

  /** Asks Radarr to search, and remembers its job id so we can tell later whether the search ran and what it found. */
  async function searchNow(movieId, radarrId) {
    const cmd = await radarr.search(radarrId);
    db.prepare('UPDATE fetches SET search_cmd = ? WHERE movie_id = ?').run(cmd && cmd.id ? cmd.id : null, movieId);
  }

  function fail(movieId, error) {
    put(movieId, { status: 'failed', error: String(error).slice(0, 300), note: '' });
    log.warn(`Radarr: ${error}`);
    onChange();
    restoreProfile(movieId).catch(() => {}); // a movie from your own list goes back to its own profile
  }

  /**
   * A movie from your own Radarr list (outside the VHS Time folder) was switched to the club's profile for the club's
   * download: once that's over (copied, failed or stopped), it goes back to its own profile and monitoring. Kept in the
   * database until it's done, so a restart midway doesn't lose it (tick() tries again).
   */
  async function restoreProfile(movieId) {
    const f = row(movieId);
    if (!f || !f.restore) return;
    let was = null;
    try {
      was = JSON.parse(f.restore);
    } catch {
      /* unreadable: nothing to put back */
    }
    const clear = () => db.prepare('UPDATE fetches SET restore = NULL WHERE movie_id = ?').run(movieId);
    if (!was || !f.radarr_id) return clear();
    try {
      const rm = await radarr.movie(f.radarr_id);
      await radarr.update({ ...rm, qualityProfileId: was.profileId, monitored: !!was.monitored });
      clear();
      log.log(`Radarr: "${rm.title}" is back on its own quality profile.`);
    } catch (e) {
      if (e.status === 404) return clear(); // removed from Radarr meanwhile: nothing to put back
      log.warn(
        `Radarr: could not put "${getMovie(movieId)?.title || movieId}" back on its own profile yet: ${e.message}`,
      );
    }
  }
  const profileName = async (id) => {
    try {
      const p = (await radarr.profiles()).find((x) => x.id === id);
      return p ? p.name : `profile #${id}`;
    } catch {
      return `profile #${id}`;
    }
  };

  /** Movies picked through OMDb only have an IMDb id. Radarr can translate it; remember the answer on the movie. */
  async function tmdbFromImdb(m) {
    const found = await radarr.lookupImdb(m.imdb_id);
    const tmdbId = found && Number(found.tmdbId);
    if (!tmdbId) throw new Error(`Radarr couldn't find IMDb movie ${m.imdb_id}`);
    try {
      db.prepare(
        'UPDATE movies SET tmdb_id = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM movies WHERE tmdb_id = ?)',
      ).run(tmdbId, m.id, tmdbId);
    } catch {
      /* kept just for this run */
    }
    return { ...m, tmdb_id: tmdbId };
  }

  /** Start getting this movie. Returns quietly if it is already under way. */
  async function start(movieId) {
    if (!radarr.enabled()) throw new Error('Radarr is switched off (Settings > Radarr)');
    let m = getMovie(movieId);
    if (!m || !(m.tmdb_id || m.imdb_id)) throw new Error('That movie has no TMDB or IMDb ID to look it up by');
    const cur = row(movieId);
    if (cur && ACTIVE.includes(cur.status)) return cur;
    const c = radarr.config();
    await restoreProfile(movieId); // anything left from an earlier try goes back first
    db.prepare('DELETE FROM fetches WHERE movie_id = ?').run(movieId);
    put(movieId, { status: 'checking', note: 'Checking Radarr...' });
    onChange();
    try {
      if (!m.tmdb_id) m = await tmdbFromImdb(m); // picked through OMDb: Radarr works with TMDB ids, so ask it for this one
      const rm = await radarr.byTmdb(m.tmdb_id);
      if (rm && rm.hasFile) {
        const full = rm.movieFile ? rm : await radarr.movie(rm.id);
        return handOver(movieId, full, under(full.path, c.rootFolder));
      }
      if (rm) {
        const owned = under(rm.path, c.rootFolder); // left over from an earlier club download
        // On your own list (outside the VHS Time folder): it's searched with the club's profile too, so a profile like
        // "Any" can't bring in a disc image or a 50 GB remux. Its own profile is noted and put back afterwards.
        const switching = rm.qualityProfileId !== c.profileId || !rm.monitored;
        const restore =
          !owned && switching ? JSON.stringify({ profileId: rm.qualityProfileId, monitored: !!rm.monitored }) : null;
        const own = restore ? await profileName(rm.qualityProfileId) : '';
        if (switching) await radarr.update({ ...rm, qualityProfileId: c.profileId, monitored: true });
        put(movieId, {
          status: 'searching',
          radarr_id: rm.id,
          owned: owned ? 1 : 0,
          searched_at: iso(),
          note: '',
          restore,
        });
        await searchNow(movieId, rm.id);
        put(movieId, {
          note: owned
            ? 'Searching Usenet...'
            : restore
              ? `Already on your Radarr list without a file: searching with the club's profile for now (it goes back to "${own}" afterwards). It will be copied over once Radarr has it.`
              : "Already on your Radarr list without a file: searching with the club's profile. It will be copied over once Radarr has it.",
        });
        onChange();
        return row(movieId);
      }
      // before adding: make sure Radarr can actually put a download in the VHS Time folder
      const roots = await radarr.rootFolders();
      const root = roots.find((r) => norm(r.path) === norm(c.rootFolder));
      if (!root)
        throw new Error(
          `The VHS Time folder (${c.rootFolder}) is not one of Radarr's root folders any more. Add it again in Radarr (Settings > Media Management > Root Folders), then press Try again.`,
        );
      if (root.accessible === false)
        throw new Error(
          `Radarr can't reach the VHS Time folder (${c.rootFolder}). Check the path in Radarr's Docker template and the folder's permissions, then press Try again.`,
        );
      const found = await radarr.lookup(m.tmdb_id);
      if (!found || !found.tmdbId) throw new Error(`Radarr couldn't find TMDB movie ${m.tmdb_id}`);
      const added = await radarr.add({
        ...found,
        qualityProfileId: c.profileId,
        rootFolderPath: c.rootFolder,
        monitored: true,
        minimumAvailability: 'released',
        addOptions: { searchForMovie: true, monitor: 'movieOnly' },
      });
      put(movieId, {
        status: 'searching',
        radarr_id: added.id,
        owned: 1,
        searched_at: iso(),
        note: 'Searching Usenet...',
      });
      log.log(`Radarr: added "${m.title}" and started a search.`);
      onChange();
      return row(movieId);
    } catch (e) {
      fail(movieId, e.message);
      return row(movieId);
    }
  }

  /** Radarr has the file: use it where it is (VHS Time folder) or copy it from the library. */
  async function handOver(movieId, rm, owned) {
    const c = radarr.config();
    const file = rm.movieFile && rm.movieFile.path ? rm.movieFile.path : null;
    if (!file) return fail(movieId, 'Radarr says it has the file but did not say where it is');
    if (discFile(file))
      return fail(
        movieId,
        `Radarr's file for "${rm.title}" is a disc image (${path.basename(file)}), which can't be played. In Radarr, open the movie: delete that file (Files tab) and mark its download as failed (History tab) so it isn't grabbed again, then press Try again.`,
      );
    if (owned) {
      const abs = toLocal(file, c.rootFolder, mediaDir);
      if (!abs || !isFile(abs))
        return fail(
          movieId,
          `Radarr saved the movie to ${file}, but VHS Time can't see it in its media folder. Make sure Radarr's "${c.rootFolder}" folder is the same folder as VHS Time's media folder.`,
        );
      await attachHere(movieId, abs);
      try {
        if (c.removeAfterImport)
          await radarr.remove(rm.id, false); // keep the file, forget the movie: no re-downloads after cleanup
        else await radarr.update({ ...rm, monitored: false });
      } catch (e) {
        log.warn(`Radarr: could not tidy up "${rm.title}" in Radarr: ${e.message}`);
      }
      return row(movieId);
    }
    if (!c.useLibrary)
      return fail(
        movieId,
        `"${rm.title}" is already in your Radarr library, and copying from the library is switched off. Attach a file by hand or switch "Use movies already in my library" on.`,
      );
    if (!libraryDir || !c.libraryPath)
      return fail(
        movieId,
        'The movie is in your library, but the library folder is not set up yet (LIBRARY_DIR mount and "Library folder in Radarr").',
      );
    const src = under(file, c.libraryPath) ? toLocal(file, c.libraryPath, libraryDir) : null;
    if (!src || !isFile(src))
      return fail(
        movieId,
        `The movie is in your library at ${file}, but VHS Time can't read it at ${src || libraryDir}. Check the read-only library mount and the "Library folder in Radarr" setting.`,
      );
    return copyIn(movieId, src, rm);
  }

  /** Copies a library file (and subtitles named like it) into its own folder in the media folder. */
  async function copyIn(movieId, src, rm) {
    const m = getMovie(movieId);
    const dir = path.join(mediaDir, safeName(m.year ? `${m.title} (${m.year})` : m.title));
    const dest = path.join(dir, path.basename(src));
    const size = fs.statSync(src).size;
    put(movieId, {
      status: 'copying',
      progress: 0,
      size,
      radarr_id: rm ? rm.id : null,
      owned: 0,
      note: 'Copying from your library...',
      error: '',
    });
    onChange();
    const ac = new AbortController();
    copies.set(movieId, ac);
    try {
      const have = isFile(dest) && fs.statSync(dest).size === size;
      // room for the movie plus some to spare, so a big copy never fills the disk (other apps may share it)
      const free = have ? Infinity : freeSpace(mediaDir);
      if (free < size + SPARE_BYTES) {
        copies.delete(movieId);
        return fail(
          movieId,
          `Not enough free space in the media folder to copy "${m.title}": it needs ${gb(size + SPARE_BYTES)} GB (${gb(size)} GB plus ${gb(SPARE_BYTES)} GB to spare) and ${gb(free)} GB is free. Free up space, then press Try again.`,
        );
      }
      fs.mkdirSync(dir, { recursive: true });
      if (!have) {
        const part = dest + '.part';
        let done = 0,
          lastSave = 0;
        const meter = new Transform({
          transform(chunk, _enc, cb) {
            done += chunk.length;
            if (now() - lastSave > 2000) {
              lastSave = now();
              db.prepare('UPDATE fetches SET progress = ? WHERE movie_id = ?').run(done / size, movieId);
              onChange();
            }
            cb(null, chunk);
          },
        });
        try {
          await pipeline(fs.createReadStream(src), meter, fs.createWriteStream(part), { signal: ac.signal });
        } catch (e) {
          try {
            fs.unlinkSync(part);
          } catch {
            /* nothing to remove */
          }
          throw e;
        }
        fs.renameSync(part, dest);
      }
      // subtitle files that go with it: Movie.srt, Movie.en.srt, ...
      const base = path.basename(src, path.extname(src)).toLowerCase();
      for (const n of fs.readdirSync(path.dirname(src))) {
        const ext = path.extname(n).toLowerCase();
        if (!SUB_EXT.has(ext)) continue;
        const stem = n.slice(0, -ext.length).toLowerCase();
        if (stem === base || stem.startsWith(base + '.')) {
          try {
            fs.copyFileSync(path.join(path.dirname(src), n), path.join(dir, n));
          } catch {
            /* optional */
          }
        }
      }
    } catch (e) {
      copies.delete(movieId);
      if (ac.signal.aborted) return row(movieId);
      return fail(movieId, `Could not copy the file from your library: ${e.message}`);
    }
    copies.delete(movieId);
    await attachHere(movieId, dest);
    return row(movieId);
  }

  async function attachHere(movieId, abs) {
    const rel = path.relative(mediaDir, abs).split(path.sep).join('/');
    try {
      attach(movieId, rel);
    } catch (e) {
      return fail(movieId, `Got the file, but could not attach it: ${e.message}`);
    }
    put(movieId, { status: 'done', progress: 1, note: '', error: '' });
    log.log(`Radarr: "${getMovie(movieId).title}" is in place (${rel}).`);
    onChange();
  }

  /** Checks one download in progress. */
  async function check(f) {
    const c = radarr.config();
    let rm;
    try {
      rm = await radarr.movie(f.radarr_id);
    } catch (e) {
      if (e.status === 404)
        return fail(
          f.movie_id,
          'The movie was removed from Radarr, so the download stopped. Start it again or attach a file by hand.',
        );
      put(f.movie_id, { note: `Can't reach Radarr right now: ${e.message}` });
      return;
    }
    if (rm.hasFile) {
      put(f.movie_id, { status: 'importing', note: 'Handing the file over...' });
      return handOver(f.movie_id, rm, !!f.owned);
    }
    const q = (await radarr.queue(f.radarr_id)) || [];
    const item = q[0];
    if (item) {
      // Every club download (into the VHS Time folder, or one of your own list's movies) is checked as it starts:
      // too big, or a disc image, and it's cancelled and blocked, so Radarr picks a different release.
      const cap = Number(c.maxSizeGB) || 0;
      const tooBig = cap > 0 && item.size > cap * 1e9;
      const disc = discRelease(item);
      if (tooBig || disc) {
        await radarr.dropFromQueue(item.id, true); // block that release so Radarr picks a different one
        await searchNow(f.movie_id, f.radarr_id);
        put(f.movie_id, {
          status: 'searching',
          searched_at: iso(),
          release: '',
          progress: 0,
          size: null,
          note: disc
            ? `Skipped "${item.title}": it's a disc image, which can't be played. Searching for a different release...`
            : `Skipped "${item.title}" (${gb(item.size)} GB is over the ${cap} GB limit). Searching for a smaller one...`,
        });
        log.log(
          disc
            ? `Radarr: cancelled a disc image release for "${rm.title}".`
            : `Radarr: cancelled a ${gb(item.size)} GB release for "${rm.title}" (limit ${cap} GB).`,
        );
        return onChange();
      }
      const progress = item.size ? Math.max(0, Math.min(1, 1 - (item.sizeleft || 0) / item.size)) : 0;
      const state = String(item.trackedDownloadState || '').toLowerCase();
      const warn = ['warning', 'error'].includes(String(item.trackedDownloadStatus || '').toLowerCase())
        ? (item.statusMessages || [])
            .flatMap((s) => s.messages || [])
            .concat(item.errorMessage || [])
            .filter(Boolean)
            .join(' ')
            .slice(0, 250)
        : '';
      const dl = String(item.status || '').toLowerCase();
      const importing = state.startsWith('import') || dl === 'completed';
      const waiting =
        dl === 'queued'
          ? 'Waiting in the download queue...'
          : dl === 'paused'
            ? 'The download is paused in the downloader.'
            : dl === 'delay'
              ? 'Waiting out a Radarr delay profile before downloading...'
              : '';
      put(f.movie_id, {
        status: importing ? 'importing' : 'downloading',
        progress,
        size: item.size || null,
        release: String(item.title || '').slice(0, 200),
        note: warn ? `Radarr says: ${warn}` : importing ? 'Downloaded. Radarr is moving it into place...' : waiting,
      });
      return onChange();
    }
    // nothing downloading yet
    const t = now();
    if (f.status !== 'searching') put(f.movie_id, { status: 'searching', progress: 0, size: null, release: '' });
    if (
      (f.owned || f.restore) &&
      f.stage === 1 &&
      c.fallbackProfileId &&
      t - Date.parse(f.stage_at) >= c.fallbackAfterHours * HOUR
    ) {
      await radarr.update({ ...rm, qualityProfileId: c.fallbackProfileId });
      await searchNow(f.movie_id, f.radarr_id);
      put(f.movie_id, {
        stage: 2,
        stage_at: iso(t),
        searched_at: iso(t),
        note: 'Nothing found with the main profile yet. Now also trying the second profile...',
      });
      log.log(`Radarr: switched "${rm.title}" to the second quality profile.`);
    } else if (t - Date.parse(f.searched_at || f.started_at) >= c.retrySearchHours * HOUR) {
      await searchNow(f.movie_id, f.radarr_id);
      put(f.movie_id, { searched_at: iso(t) });
    } else {
      const why = await whyNothing(f, t);
      if (why !== null && why !== row(f.movie_id).note) put(f.movie_id, { note: why });
    }
    const latest = row(f.movie_id);
    if (!latest.alerted && t - Date.parse(f.started_at) >= c.alertAfterHours * HOUR) {
      put(f.movie_id, { alerted: 1 });
      const m = getMovie(f.movie_id);
      notifyAdmins(
        `Radarr hasn't found "${m.title}" yet`,
        `It has been ${Math.round((t - Date.parse(f.started_at)) / HOUR)} hours and Radarr hasn't started downloading "${m.title}${m.year ? ` (${m.year})` : ''}". It will keep looking.\n\nIf you'd rather not wait, add the file by hand: copy it into the media folder and attach it in the app. That stops the Radarr search.`,
      );
    }
    onChange();
  }

  /**
   * Nothing is downloading: find out why, so the page says something useful instead of "Searching..." forever.
   * Looks at Radarr's search job and the movie's history (grabbed, failed downloads). Returns a note, or null to leave it.
   */
  const lastWhy = new Map(); // movieId -> time of the last look (history calls are kept to one a minute)
  async function whyNothing(f, t) {
    const key = `${f.movie_id}:${f.search_cmd}:${f.searched_at}`; // a new search is looked at straight away
    if (t - (lastWhy.get(key) || 0) < 55e3) return null;
    lastWhy.set(key, t);
    const since = Date.parse(f.searched_at || f.started_at);
    if (f.search_cmd) {
      try {
        const cmd = await radarr.command(f.search_cmd);
        const st = String(cmd.status || '').toLowerCase();
        if (st === 'failed' || st === 'aborted' || st === 'orphaned')
          return `Radarr's search didn't run properly (${st}${cmd.message ? `: ${cmd.message}` : ''}). Check Radarr's indexers, then press Search again.`;
        if (st === 'queued' || st === 'started')
          return t - since > 15 * 60e3
            ? 'Radarr has been busy with this search for a while. Check Radarr: Activity > Queue and System > Tasks.'
            : 'Radarr is searching...';
      } catch {
        /* old job ids disappear after a Radarr restart: fall through to the history */
      }
    }
    let events = [];
    try {
      events = (await radarr.history(f.radarr_id)).filter((e) => Date.parse(e.date) >= Date.parse(f.started_at) - 60e3);
    } catch {
      return null;
    }
    const latest = events.sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0];
    const type = latest ? String(latest.eventType || '').toLowerCase() : '';
    if (type === 'downloadfailed')
      return `The last download failed${latest.data && latest.data.message ? `: ${String(latest.data.message).slice(0, 200)}` : ''}. Radarr will try another release.`;
    if (type === 'grabbed' && t - Date.parse(latest.date) > 5 * 60e3)
      return `Radarr sent "${String(latest.sourceTitle || 'a release').slice(0, 120)}" to the downloader, but it isn't showing in the download queue. Check SABnzbd or NZBGet, and Radarr's download client settings.`;
    if (t - since > 10 * 60e3) {
      const mins = Math.round((t - since) / 60e3);
      return `Radarr searched ${mins >= 120 ? `${Math.round(mins / 60)} hours` : `${mins} minutes`} ago and found nothing that fits the profile yet. It keeps watching for new posts${radarr.config().retrySearchHours ? ` and searches again every ${radarr.config().retrySearchHours} hours` : ''}.`;
    }
    return null;
  }

  /** Runs every minute. */
  async function tick() {
    if (!radarr.enabled()) return;
    // movies from your own list whose club download is over, still to be put back on their own profile
    for (const f of db.prepare('SELECT * FROM fetches WHERE restore IS NOT NULL').all())
      if (!ACTIVE.includes(f.status)) await restoreProfile(f.movie_id);
    const rows = db.prepare("SELECT * FROM fetches WHERE status IN ('searching','downloading','importing')").all();
    // while something is downloading, have Radarr fetch fresh numbers from the downloader each round, so the bar keeps up
    if (rows.some((f) => f.status !== 'searching') && now() - lastRefresh >= 14e3) {
      lastRefresh = now();
      try {
        await radarr.refreshDownloads();
      } catch {
        /* the regular checks below report connection problems */
      }
    }
    for (const f of rows) {
      if (busy.has(f.movie_id) || !f.radarr_id) continue;
      busy.add(f.movie_id);
      try {
        await check(f);
      } catch (e) {
        put(f.movie_id, { note: `Radarr check failed: ${e.message}` });
        log.warn(`Radarr check failed: ${e.message}`);
      } finally {
        busy.delete(f.movie_id);
      }
    }
  }

  /**
   * Stop getting this movie (a file was attached by hand, the pick changed, or an admin pressed Stop). keepFiles: a file
   * was attached by hand, maybe from Radarr's own folder for this movie (say after a stuck import), so Radarr must not
   * delete anything there.
   */
  async function stop(movieId, { forget = false, keepFiles = false } = {}) {
    const f = row(movieId);
    const ac = copies.get(movieId);
    if (ac) {
      ac.abort();
      copies.delete(movieId);
    }
    if (f && f.owned && f.radarr_id && f.status !== 'done') {
      try {
        for (const item of (await radarr.queue(f.radarr_id)) || []) await radarr.dropFromQueue(item.id, false);
        await radarr.remove(f.radarr_id, !keepFiles); // only ever files in the VHS Time folder: this movie was added there by us
      } catch (e) {
        if (e.status !== 404) log.warn(`Radarr: could not cancel the download: ${e.message}`);
      }
    }
    // one of your own list's movies: Radarr may finish the download for your library as usual; only its profile goes back
    if (f && f.restore) await restoreProfile(movieId);
    if (forget) db.prepare('DELETE FROM fetches WHERE movie_id = ?').run(movieId);
    else if (f && ACTIVE.includes(f.status)) put(movieId, { status: 'stopped', note: '', progress: 0 });
    onChange();
  }

  function view(movieId) {
    const f = row(movieId);
    if (!f) return null;
    return {
      status: f.status,
      progress: Math.round((f.progress || 0) * 100),
      sizeGB: f.size ? Math.round(f.size / 1e8) / 10 : null,
      release: f.release,
      note: f.note,
      error: f.error,
      owned: !!f.owned,
      stage: f.stage,
      startedAt: f.started_at,
      active: ACTIVE.includes(f.status),
    };
  }

  /** After a restart: copies that were cut off start over; downloads are simply checked again on the next tick. */
  function resume() {
    for (const f of db.prepare("SELECT * FROM fetches WHERE status IN ('checking','copying')").all()) {
      db.prepare("UPDATE fetches SET status = 'stopped' WHERE movie_id = ?").run(f.movie_id);
      start(f.movie_id).catch((e) => log.warn(`Radarr: could not resume: ${e.message}`));
    }
  }

  return {
    start,
    stop,
    tick,
    view,
    resume,
    isActive: (id) => {
      const f = row(id);
      return !!f && ACTIVE.includes(f.status);
    },
  };
}

module.exports = { createFetcher };
