'use strict';
// A movie's video file: where it is, how pages see it, attaching it, getting it ready to play (see transcode.js),
// subtitles, and deleting older picks' files. Everything about a round (who picks, when it opens) is in rounds.js.
const fs = require('fs');
const path = require('path');
const { MEDIA_DIR, CONVERT_DIR, VIDEO_EXT, AUTO_CLEANUP, KEEP_ROUNDS, LIBRARY_DIR } = require('./config');
const { HttpError, now } = require('./web');
const { osHash, autoPick, hasTimings } = require('./subtitles');

/**
 * onPlayable(movieId) is called once a movie can be played (rounds.js opens the watch room if the club is waiting on
 * it); broadcastState and pushStateSoon tell open pages that something changed; currentWeek is the round now on.
 */
function createVideos({
  db,
  settings,
  transcoder,
  subtitles,
  radarr,
  posters,
  broadcastState,
  pushStateSoon,
  onPlayable,
  currentWeek,
}) {
  // ───────────────────────── Paths and how pages see a movie ─────────────────────────
  // A file in the media folder may be a shortcut (symlink), say to a movie in the library, so where it really leads is
  // checked too: only inside the media folder or the movie library (LIBRARY_DIR, read-only). A shortcut to anywhere
  // else (the data folder, the key files) is treated as if the file weren't there, so it can't be attached, streamed or
  // read as subtitles.
  const within = (p, root) => p === root || p.startsWith(root + path.sep);
  const realOrNull = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  };
  function leadsInside(abs) {
    // a file that isn't there yet (about to be written) is judged by the folder it would go in
    const real =
      realOrNull(abs) ||
      (realOrNull(path.dirname(abs)) && path.join(realOrNull(path.dirname(abs)), path.basename(abs)));
    if (!real) return true; // nothing there at all: nothing to follow
    return [MEDIA_DIR, LIBRARY_DIR].some((root) => {
      if (!root) return false;
      const r = realOrNull(root) || path.resolve(root);
      return within(real, r);
    });
  }
  function mediaPath(rel) {
    if (!rel) return null;
    const abs = path.resolve(MEDIA_DIR, rel);
    if (abs !== MEDIA_DIR && !abs.startsWith(MEDIA_DIR + path.sep)) return null;
    if (!leadsInside(abs)) return null;
    return abs;
  }
  const isFile = (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };

  const convertedPath = (name) => (name ? path.join(CONVERT_DIR, path.basename(name)) : null);

  /**
   * Subtitle files that sit next to a video and share its name, in the usual naming styles:
   * Movie.srt, Movie.en.srt, Movie.eng.srt, Movie.English.srt, Movie.en.sdh.srt, Movie.en.forced.srt (and .vtt).
   * Best first: plain or English full subtitles, then other full subtitles, then forced-only ones.
   */
  function sideSubs(abs) {
    const dir = path.dirname(abs),
      base = path.basename(abs, path.extname(abs)).toLowerCase();
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const out = [];
    for (const n of names) {
      const ext = path.extname(n).toLowerCase();
      if (ext !== '.srt' && ext !== '.vtt') continue;
      if (!leadsInside(path.join(dir, n))) continue; // a shortcut out of the media folder is never read as subtitles
      const stem = n.slice(0, n.length - ext.length).toLowerCase();
      if (stem !== base && !stem.startsWith(base + '.')) continue;
      const tags = stem.slice(base.length).split('.').filter(Boolean);
      const english = !tags.length || tags.some((t) => /^(en|eng|english)$/.test(t));
      const forced = tags.includes('forced');
      out.push({
        file: path.join(dir, n),
        rank: (forced ? 20 : 0) + (english ? 0 : 10) + (tags.length ? 1 : 0) + (ext === '.vtt' ? 0 : 0.5),
      });
    }
    return out.sort((a, b) => a.rank - b.rank).map((x) => x.file);
  }

  function findSubs(m) {
    const abs = mediaPath(m.file);
    if (!abs) return null;
    const side = sideSubs(abs)[0]; // a subtitle file next to the movie wins over subtitles inside it
    if (side && isFile(side)) return side;
    const own = convertedPath(m.subs_file); // subtitles pulled out of the video file itself
    return own && isFile(own) ? own : null;
  }

  /**
   * What the disk says about a movie, for pages: is its video there, does it have subtitles, are its quality levels
   * there. Every open page asks after each change, so the answer is kept for a moment rather than looked up again for
   * each member. It's looked up afresh when the movie's own details change (file, subtitles, quality levels,
   * preparation), whenever pages are told something changed, and after 10 seconds in any case (for files changed on
   * the server by hand).
   */
  /** The language in a subtitle file's name ("Movie.de.srt" -> "de"), or null (none in the name, or from the video). */
  const subsLangOf = (file) => {
    const m = /\.([a-z]{2}(?:-[a-z]{2})?)\.(srt|vtt)$/i.exec(path.basename(file));
    return m ? m[1].toLowerCase() : null;
  };
  const DISK_FACTS_MS = 10e3;
  const diskCache = new Map(); // movie id -> { key, at, facts }
  function diskFacts(m) {
    const key = [m.file, m.subs_file, m.hls_dir, m.hls_levels, m.prep_status, m.play_file].join('|');
    const hit = diskCache.get(m.id);
    if (hit && hit.key === key && Date.now() - hit.at < DISK_FACTS_MS) return hit.facts;
    const abs = mediaPath(m.file);
    const subs = findSubs(m);
    const facts = {
      fileThere: !!abs && isFile(abs),
      hasSubs: !!subs,
      subsLang: subs ? subsLangOf(subs) : null,
      hlsMaster: !!m.hls_dir && isFile(path.join(CONVERT_DIR, m.hls_dir, 'master.m3u8')),
    };
    if (diskCache.size > 50) diskCache.clear(); // only a few movies are ever shown at once
    diskCache.set(m.id, { key, at: Date.now(), facts });
    return facts;
  }
  const forgetDiskFacts = () => diskCache.clear();

  const posterUrl = (m) => {
    if (!m.poster) return null;
    return /^https?:\/\//i.test(m.poster) ? posters.local(m.poster) : `/poster/${m.id}`;
  };
  /** 'ready' also covers files attached before automatic preparation existed. */
  const prepView = (m) => ({
    status: !m.file ? 'none' : m.prep_status || 'ready',
    progress: Math.round((m.prep_progress || 0) * 100),
    error: m.prep_error || '',
    note: m.prep_note || '',
  });
  const movieView = (m) =>
    m && {
      id: m.id,
      title: m.title,
      year: m.year,
      tmdbId: m.tmdb_id,
      runtime: m.runtime || null,
      description: m.description,
      posterUrl: posterUrl(m),
      hasFile: !!m.file,
      hasSubs: diskFacts(m).hasSubs,
      subsLang: diskFacts(m).subsLang, // for the player's and the TV's subtitle label
      prep: prepView(m),
      hls: hlsView(m),
    };
  /** Adaptive streaming, when the quality levels were made: the player picks between them (Auto) or the viewer does. */
  function hlsView(m) {
    if (!m.hls_dir || (m.prep_status || 'ready') !== 'ready') return null;
    let levels = [];
    try {
      levels = JSON.parse(m.hls_levels || '[]');
    } catch {
      /* none */
    }
    if (!levels.length || !diskFacts(m).hlsMaster) return null;
    return { url: `/hls/${m.id}/master.m3u8`, levels: levels.map((l) => l.label) };
  }

  const getMovie = (id) => db.prepare('SELECT * FROM movies WHERE id = ?').get(Number(id));
  /** A movie's title, year, poster and running time, for messages. */
  const movieBrief = (id) => db.prepare('SELECT title, year, poster, runtime FROM movies WHERE id = ?').get(id);
  /** Preparing the movie failed: keep why (shown to admins). */
  const prepFailed = (id, message) =>
    db.prepare("UPDATE movies SET prep_status = 'failed', prep_error = ? WHERE id = ?").run(message, id);

  const isReady = (m) => !!m.file && (m.prep_status || 'ready') === 'ready';

  // ───────────────────────── Attaching video files ─────────────────────────
  // A file in the media folder becomes a movie's video, by an admin's choice or from Radarr.

  function validFile(file, selfId) {
    const rel = String(file || '')
      .trim()
      .replace(/\\/g, '/');
    if (!rel) throw new HttpError(400, 'Choose a video file from the media folder');
    const ext = path.extname(rel).toLowerCase();
    if (ext === '.iso' || ext === '.img')
      throw new HttpError(
        400,
        `This is a disc image (${ext}), which can't be played. Use a rip of the movie instead (.mkv or .mp4).`,
      );
    if (!VIDEO_EXT.has(ext))
      throw new HttpError(
        400,
        `"${ext || 'No ending'}" isn't a video type the app can use. Choose a video file (.mkv, .mp4, .avi...).`,
      );
    const abs = mediaPath(rel);
    const inside = path.resolve(MEDIA_DIR, rel);
    if (!abs && (inside === MEDIA_DIR || inside.startsWith(MEDIA_DIR + path.sep)))
      throw new HttpError(
        400,
        "That file is a shortcut (link) to somewhere outside the media and library folders, which the app won't follow",
      );
    if (!abs || !isFile(abs))
      throw new HttpError(400, "Choose a video file from the media folder (that one isn't there)");
    const dup = db.prepare('SELECT title FROM movies WHERE file = ? AND id IS NOT ?').get(rel, selfId);
    if (dup) throw new HttpError(400, `That file is already attached to "${dup.title}"`);
    return rel;
  }

  /** Attach or change a movie's video file, then get it ready to play. */
  function attachFile(m, file, { fetched = false } = {}) {
    const rel = validFile(file, m.id);
    db.prepare('UPDATE movies SET file = ?, fetched = ? WHERE id = ?').run(rel, fetched ? 1 : 0, m.id);
    prepareMovie(getMovie(m.id));
  }

  // ───────────────────────── Video preparation ─────────────────────────
  // Converting files a browser can't play (see transcode.js), and what happens once one is ready.
  /** Once a movie is playable: if the club is waiting on it, the watch room opens (rounds.js). */
  function afterReady(movieId) {
    onPlayable(movieId);
    broadcastState();
    cleanupOldMovies(); // the new pick is in place, so the round before the last can go
  }

  /**
   * Checks the file and, if a browser could not play it as is, converts it in the background.
   * The movie only counts as loaded (and the watch room only opens) once it is playable.
   */
  function prepareMovie(m) {
    const abs = mediaPath(m.file);
    const fingerprint = subtitles.autoOn() ? osHash(abs) : null; // for automatic subtitles: the original may be deleted once converted
    const old = { play: m.play_file, subs: m.subs_file, hls: m.hls_dir };
    db.prepare(
      "UPDATE movies SET prep_status = 'preparing', prep_progress = 0, prep_error = '', prep_note = 'Checking the file...', play_file = NULL, subs_file = NULL, hls_dir = NULL, hls_levels = NULL WHERE id = ?",
    ).run(m.id);
    transcoder.remove(old.play);
    transcoder.remove(old.subs);
    transcoder.remove(old.hls);
    transcoder.submit(m.id, abs, path.extname(abs), {
      onPlan: (p) => {
        db.prepare('UPDATE movies SET prep_note = ? WHERE id = ?').run(
          p.action === 'direct' ? 'Checking the file...' : 'Converting file for stream',
          m.id,
        );
        broadcastState();
      },
      onProgress: (f) => {
        db.prepare('UPDATE movies SET prep_progress = ? WHERE id = ?').run(f, m.id);
        pushStateSoon();
      },
      onStage: (stage) => {
        if (stage === 'ladder') {
          db.prepare("UPDATE movies SET prep_note = 'Converting file for stream' WHERE id = ?").run(m.id);
          pushStateSoon();
        }
      },
      onDone: ({ action, shrink, file, subs, hls }) => {
        const note = shrink
          ? 'Made smaller for streaming'
          : {
              direct: 'Plays as is',
              remux: 'Repackaged for the browser',
              audio: 'Sound converted to stereo',
              video: 'Converted for the browser',
            }[action];
        db.prepare(
          "UPDATE movies SET prep_status = 'ready', prep_progress = 1, prep_error = '', prep_note = ?, play_file = ?, subs_file = ?, hls_dir = ?, hls_levels = ? WHERE id = ?",
        ).run(note, file, subs, hls ? hls.dir : null, hls ? JSON.stringify(hls.levels) : null, m.id);
        autoSubs(m.id, fingerprint); // takes a moment; the round doesn't wait for it
        if (file) keepOnlyConverted(getMovie(m.id));
        afterReady(m.id);
      },
      onFail: (message) => {
        prepFailed(m.id, String(message).slice(0, 300));
        broadcastState();
      },
    });
  }

  /**
   * For files the app got itself (Radarr download or library copy) with "delete the original" on: once converted, the
   * converted file takes the original's place in the media folder (same name, .mp4), so only one copy takes up space.
   * Files an admin added by hand are never touched.
   */
  function keepOnlyConverted(m) {
    if (!m || !m.fetched || !m.play_file || !radarr.config().deleteOriginal) return;
    const orig = mediaPath(m.file),
      conv = convertedPath(m.play_file);
    if (!orig || !conv || !isFile(conv)) return;
    const target = path.join(path.dirname(orig), path.basename(orig, path.extname(orig)) + path.extname(conv));
    const tmp = target + '.part';
    try {
      try {
        fs.renameSync(conv, tmp);
      } catch (e) {
        if (e.code !== 'EXDEV') throw e;
        fs.copyFileSync(conv, tmp);
        fs.unlinkSync(conv); // the converted folder is on another drive
      }
      if (isFile(orig)) fs.unlinkSync(orig);
      fs.renameSync(tmp, target);
    } catch (e) {
      console.warn(`Could not swap in the converted file for "${m.title}": ${e.message}. Keeping both.`);
      try {
        if (isFile(tmp) && !isFile(conv)) fs.renameSync(tmp, conv);
      } catch {
        /* leave it */
      }
      return;
    }
    const rel = path.relative(MEDIA_DIR, target).split(path.sep).join('/');
    db.prepare('UPDATE movies SET file = ?, play_file = NULL WHERE id = ?').run(rel, m.id);
    console.log(`Kept only the converted file for "${m.title}" (${rel}).`);
  }

  /** After a restart: finish any interrupted jobs, and check this round's movie if it predates automatic preparation. */
  function resumePreparation() {
    try {
      const rows = db.prepare("SELECT * FROM movies WHERE file IS NOT NULL AND prep_status = 'preparing'").all();
      const w = currentWeek();
      const cur = w && w.movie_id ? getMovie(w.movie_id) : null;
      if (cur && cur.file && !cur.prep_status && !rows.some((r) => r.id === cur.id)) rows.push(cur);
      for (const m of rows) {
        if (isFile(mediaPath(m.file) || '')) prepareMovie(m);
        else if (m.prep_status === 'preparing')
          // the file went missing while the app was off: say so, instead of "Checking the file..." forever
          prepFailed(m.id, 'The video file is no longer in the media folder. Attach it again.');
      }
    } catch (e) {
      console.error('Could not resume video preparation:', e.message);
    }
  }

  // ───────────────────────── Automatic cleanup ─────────────────────────
  // Only the current and the previous round's movie keep their files.
  const cleanupWarned = new Set();
  const UNUSED_LIMIT = 20;
  /**
   * Video files in the media folder that no club movie is attached to, counted no further than just past limit (so a
   * big library costs little to check). Shortcuts aren't followed.
   */
  function unusedVideos(limit) {
    const used = new Set(
      db
        .prepare('SELECT file FROM movies WHERE file IS NOT NULL')
        .all()
        .map((r) => r.file),
    );
    let n = 0;
    const stack = [[MEDIA_DIR, 0]];
    while (stack.length) {
      const [dir, depth] = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (depth < 8) stack.push([abs, depth + 1]);
        } else if (e.isFile() && VIDEO_EXT.has(path.extname(e.name).toLowerCase())) {
          const rel = path.relative(MEDIA_DIR, abs).split(path.sep).join('/');
          if (!used.has(rel) && ++n > limit) return n;
        }
      }
    }
    return n;
  }
  const cleanupStatus = { last: null }; // { at, removed } of the last cleanup, for the status card

  /**
   * Deletes the video files of older picks (the original in the media folder, any subtitles beside it, and the converted copy).
   * It only ever touches files that were attached to a club movie, never anything else in the media folder.
   * The movie stays in History with its reviews; only the file link is cleared.
   */
  function cleanupOldMovies() {
    const removed = [];
    if (!AUTO_CLEANUP) {
      sweepConverted(); // leftovers go even when old movies are kept
      return removed;
    }
    // A media folder full of videos the club isn't using looks like someone's main movie library (a club folder only
    // holds this round's and last round's movies, plus a few waiting to be attached). Then originals attached by hand
    // are never deleted (they'd be gone from that library), only the app's own copies and what it downloaded or copied
    // in itself. The movie's link to the file is still cleared.
    const sharedMedia = unusedVideos(UNUSED_LIMIT) > UNUSED_LIMIT;
    if (sharedMedia && !cleanupWarned.has('shared'))
      console.warn(
        `The media folder looks shared with your main library (more than ${UNUSED_LIMIT} videos the club isn't using), so cleanup doesn't delete movies attached by hand. Give the club its own media folder.`,
      );
    if (sharedMedia) cleanupWarned.add('shared');
    else cleanupWarned.delete('shared');
    try {
      // the current round and the one before it (by default): a new round that has no pick yet still counts as one,
      // so last round's movie stays until this round ends, and the one before that goes as soon as this round starts
      const keep = new Set(
        db
          .prepare('SELECT movie_id FROM weeks ORDER BY id DESC LIMIT ?')
          .all(KEEP_ROUNDS)
          .map((r) => r.movie_id)
          .filter(Boolean),
      );
      for (const m of db.prepare('SELECT * FROM movies WHERE file IS NOT NULL AND used = 1').all()) {
        if (keep.has(m.id)) continue;
        const keepOriginal = sharedMedia && !m.fetched; // attached by hand from what looks like the main library
        const abs = keepOriginal ? null : mediaPath(m.file);
        transcoder.cancel(m.id);
        if (abs && isFile(abs)) {
          try {
            fs.unlinkSync(abs);
          } catch (e) {
            if (!cleanupWarned.has(m.id)) {
              cleanupWarned.add(m.id);
              console.warn(
                `Could not delete the old file for "${m.title}" (${e.code || e.message}). The media folder needs to be writable by the app.`,
              );
            }
            continue; // leave everything as it was; it is retried later
          }
        }
        if (abs) {
          for (const f of sideSubs(abs)) {
            try {
              fs.unlinkSync(f);
            } catch {
              /* none */
            }
          }
          const dir = path.dirname(abs);
          if (dir !== MEDIA_DIR && dir.startsWith(MEDIA_DIR + path.sep)) {
            try {
              fs.rmdirSync(dir);
            } catch {
              /* not empty: leave it */
            }
          }
        }
        transcoder.remove(m.play_file);
        transcoder.remove(m.subs_file);
        transcoder.remove(m.hls_dir);
        db.prepare(
          "UPDATE movies SET file = NULL, play_file = NULL, subs_file = NULL, hls_dir = NULL, hls_levels = NULL, prep_status = NULL, prep_progress = 0, prep_error = '', prep_note = '' WHERE id = ?",
        ).run(m.id);
        removed.push(m.title);
      }
      sweepConverted();
    } catch (e) {
      console.error('Cleanup of old movies failed:', e.message);
    }
    cleanupStatus.last = { at: new Date().toISOString(), removed, sharedMedia };
    if (removed.length) {
      console.log(`Removed the files of older movies: ${removed.join(', ')}`);
      broadcastState();
    }
    return removed;
  }

  /**
   * Deletes what's in the converted folder that no movie refers to: left over from a failed, cancelled or replaced
   * conversion, or one cut off by a restart. Only after a day untouched, and never the files of the job running now.
   */
  function sweepConverted() {
    const used = new Set();
    for (const r of db.prepare('SELECT play_file, subs_file, hls_dir FROM movies').all()) {
      for (const k of ['play_file', 'subs_file', 'hls_dir']) if (r[k]) used.add(r[k]);
    }
    const { activeId } = transcoder.status();
    let names = [];
    try {
      names = fs.readdirSync(CONVERT_DIR);
    } catch {
      /* no folder yet */
    }
    const swept = [];
    for (const f of names) {
      if (used.has(f) || (activeId != null && f.startsWith(`${activeId}-`))) continue;
      try {
        if (Date.now() - fs.statSync(path.join(CONVERT_DIR, f)).mtimeMs > 24 * 3600e3) {
          fs.rmSync(path.join(CONVERT_DIR, f), { recursive: true, force: true });
          swept.push(f);
        }
      } catch {
        /* tried again on the next cleanup */
      }
    }
    if (swept.length) console.log(`Removed ${swept.length} leftover converted file(s) no movie uses.`);
    return swept;
  }

  // ───────────────────────── Subtitles ─────────────────────────
  // Subtitles: finding the file next to a movie, saving new ones, and fetching one automatically after preparation.
  /** Where a movie's subtitles come from: a file next to the video ('file'), the video itself ('embedded'), or none. */
  function subsInfo(m) {
    const abs = mediaPath(m.file);
    const side = abs ? sideSubs(abs).filter(isFile) : [];
    const own = convertedPath(m.subs_file);
    const embedded = !!(own && isFile(own));
    const auto = settings.get(`subs.auto.${m.id}`, null);
    return {
      has: !!(side.length || embedded),
      source: side.length ? 'file' : embedded ? 'embedded' : null,
      name: side[0] ? path.basename(side[0]) : null,
      note: side.length ? m.subs_note || '' : '',
      auto: !side.length && !embedded && auto && auto.result !== 'added' ? auto.text : '',
    };
  }
  /** Saves subtitles next to the video (replacing any that are there) as "<video name>.<language>.srt|.vtt". */
  function saveSubs(m, buf, { ext = '.srt', lang = 'en', note = '' }) {
    const abs = mediaPath(m.file);
    const dir = path.dirname(abs),
      base = path.basename(abs, path.extname(abs));
    fs.mkdirSync(dir, { recursive: true }); // the original video may have been deleted after conversion, folder and all
    for (const f of sideSubs(abs)) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* gone */
      }
    }
    const out = path.join(dir, `${base}.${lang}${ext}`);
    fs.writeFileSync(out, buf);
    db.prepare('UPDATE movies SET subs_note = ? WHERE id = ?').run(String(note).slice(0, 300), m.id);
    broadcastState();
    return out;
  }
  /**
   * After a movie is prepared: if it has no subtitles, fetch the closest English match from OpenSubtitles, but only a
   * safe one (see autoPick in subtitles.js). Nothing found or nothing close enough: it's skipped and the Library says so.
   */
  async function autoSubs(id, hash) {
    let m0 = null;
    const record = (result, text) =>
      settings.set(`subs.auto.${id}`, { at: now(), result, text: String(text).slice(0, 200) });
    try {
      m0 = getMovie(id);
      if (!m0 || !subtitles.autoOn() || !(m0.tmdb_id || m0.imdb_id) || !m0.file || findSubs(m0)) return;
      const fileName = path.basename(m0.file);
      const pick = autoPick(
        await subtitles.search({ tmdbId: m0.tmdb_id, imdbId: m0.imdb_id, lang: 'en', hash, fileName }),
        fileName,
      );
      if (!pick) {
        record('none', 'No close enough English match was found automatically');
        console.log(`Automatic subtitles for ${m0.title}: no close enough match, skipped`);
        return;
      }
      const d = await subtitles.download(pick.fileId);
      const m = getMovie(id);
      if (!m || !m.file || findSubs(m)) return; // someone added subtitles in the meantime
      if (!hasTimings(d.buf)) throw new Error("the download wasn't a subtitle file");
      saveSubs(m, d.buf, { ext: '.srt', lang: 'en', note: `OpenSubtitles (automatic): ${pick.release}` });
      record('added', pick.reason);
      console.log(`Automatic subtitles for ${m.title}: added ${pick.release} (${pick.reason})`);
    } catch (e) {
      try {
        record('error', `Couldn't fetch subtitles automatically: ${e.message}`);
      } catch {
        /* the note is only for the Library */
      }
      console.warn(`Automatic subtitles for ${m0 ? m0.title : `movie ${id}`} failed: ${e.message}`);
    }
  }

  // ───────────────────────── Streaming helpers ─────────────────────────
  // Used by the watching and cast routes.
  // adaptive streaming: the master playlist, each level's playlist, and each level's video file (fetched in byte ranges)
  const HLS_TYPES = { '.m3u8': 'application/vnd.apple.mpegurl', '.mp4': 'video/mp4' };

  /** The movie's subtitles as WebVTT text, or null. */
  function subsVtt(m) {
    const f = findSubs(m);
    if (!f) return null;
    const buf = fs.readFileSync(f);
    // UTF-16 files (some Windows tools save them so) start with a marker saying which way round: read them as such
    const utf16 =
      buf[0] === 0xff && buf[1] === 0xfe ? 'utf-16le' : buf[0] === 0xfe && buf[1] === 0xff ? 'utf-16be' : null;
    let text = utf16 ? new TextDecoder(utf16).decode(buf) : buf.toString('utf8');
    if (f.toLowerCase().endsWith('.vtt')) return text.replace(/^\ufeff/, '');
    // many .srt files are saved in Windows encoding rather than UTF-8: fall back so accents don't turn into junk
    if (!utf16 && text.includes('\ufffd')) text = new TextDecoder('windows-1252').decode(buf);
    const srt = text.replace(/^\ufeff/, '').replace(/\r+/g, '');
    return 'WEBVTT\n\n' + srt.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  }

  return {
    leadsInside,
    attachFile,
    cleanupOldMovies,
    cleanupStatus,
    sweepConverted,
    convertedPath,
    findSubs,
    getMovie,
    HLS_TYPES,
    movieBrief,
    isFile,
    isReady,
    mediaPath,
    movieView,
    diskFacts,
    forgetDiskFacts,
    posterUrl,
    prepareMovie,
    prepView,
    resumePreparation,
    saveSubs,
    sideSubs,
    subsInfo,
    subsVtt,
    validFile,
  };
}

module.exports = { createVideos };
