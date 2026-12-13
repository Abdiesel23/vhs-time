// Subtitles for a movie (admins, from the Library): search OpenSubtitles, upload, delete.
import { state } from './state.js';
import { $, $$, api, ask, esc, modal, plural, post, toast } from './helpers.js';
import { renderLibrary } from './library.js';

const SUB_LANGS = [
  ['en', 'English'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['it', 'Italian'],
  ['pt-br', 'Portuguese (Brazil)'],
  ['pt-pt', 'Portuguese'],
  ['tl', 'Tagalog'],
  ['ar', 'Arabic'],
  ['hi', 'Hindi'],
  ['zh-cn', 'Chinese (simplified)'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['ru', 'Russian'],
  ['vi', 'Vietnamese'],
];
const refreshLibrary = () => {
  if (state.route === 'library') renderLibrary();
};
export async function manageSubs(id) {
  const m = ((state.lib && state.lib.movies) || []).find((x) => x.id === id) || { id, title: 'this movie' };
  let info;
  try {
    info = await api(`/api/movies/${id}/subs`);
  } catch (e) {
    return toast(e.message, 'err');
  }
  const can = info.search && info.search.configured;
  const now = info.has
    ? `<p><b>This movie has subtitles</b> <span class="muted">${info.source === 'embedded' ? '(from inside the video file)' : `(${esc(info.note || info.name || 'a file next to the video')})`}</span></p>`
    : `<p><b>No subtitles yet.</b>${info.auto ? ` <span class="muted">${esc(info.auto)}.</span>` : ''}</p>`;
  const dlg = modal(
    `<h3 class="mt-0">Subtitles: ${esc(m.title)}</h3>${now}
      <div class="subs-actions">
        <button type="button" class="primary" data-sub="add">Add subtitles</button>
        ${info.has ? '<button type="button" class="danger" data-sub="delete">Delete subtitles</button>' : ''}
      </div>
      <p class="muted small mb-0">${can ? '<b>Add subtitles</b> searches OpenSubtitles, closest match first, or lets you upload an .srt or .vtt file.' : '<b>Add subtitles</b> uploads an .srt or .vtt file. To search OpenSubtitles instead, add your API key in <b>Settings > Subtitles</b>.'}${info.has ? ' A movie has one set of subtitles, so adding new ones replaces these.' : ''} Members see the change after reloading the player.</p>`,
    null,
    { cancel: 'Close' },
  );
  const close = () => {
    const d = $('dialog[open]');
    if (d) {
      d.close();
      d.remove();
    }
  };
  $$('[data-sub]').forEach((b) =>
    b.addEventListener('click', async () => {
      const what = b.dataset.sub;
      if (what === 'add') {
        if (can) {
          close();
          searchSubs(m);
        } else uploadSubs(m, close);
      }
      if (what === 'delete') {
        if (
          !(await ask({
            title: 'Delete these subtitles?',
            body: 'The movie will play without subtitles until you add new ones.',
            ok: 'Delete',
            danger: true,
          }))
        )
          return;
        try {
          await api(`/api/movies/${m.id}/subs`, { method: 'DELETE' });
          toast('Subtitles deleted', 'ok');
          close();
          refreshLibrary();
        } catch (e) {
          toast(e.message, 'err');
        }
      }
    }),
  );
  return dlg;
}
/** lang: the language chosen in the search window (the file is saved as that language); English otherwise. */
function uploadSubs(m, done, lang = 'en') {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.srt,.vtt';
  input.addEventListener('change', async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) return toast('That file is too big for a subtitle file', 'err');
    const bytes = new Uint8Array(await f.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    try {
      await post(`/api/movies/${m.id}/subs/upload`, { name: f.name, data: btoa(bin), lang });
      toast('Subtitles added', 'ok');
      if (done) done();
      refreshLibrary();
    } catch (e) {
      toast(e.message, 'err', 6000);
    }
  });
  input.click();
}
function searchSubs(m, lang = 'en') {
  const langOpts = SUB_LANGS.map(([c, n]) => `<option value="${c}" ${c === lang ? 'selected' : ''}>${n}</option>`).join(
    '',
  );
  modal(
    `<h3 class="mt-0">Find subtitles: ${esc(m.title)}</h3>
      <div class="row gap-2 items-end wrap">
        <div class="field m-0"><label for="subLang">Language</label><select id="subLang" name="lang">${langOpts}</select></div>
        <span class="muted small" id="subMeta"></span>
        <button type="button" class="sm ml-auto" id="subUpload">Upload a file instead</button>
      </div>
      <div id="subResults" class="sub-results"><p class="muted">Searching OpenSubtitles...</p></div>`,
    async (d) => {
      const fileId = Number(d.pick);
      if (!fileId) throw new Error('Choose subtitles from the list');
      const chosen = (searchSubs.last || []).find((x) => x.fileId === fileId) || {};
      const r = await post(`/api/movies/${m.id}/subs/download`, {
        fileId,
        lang: d.lang,
        release: chosen.release || '',
      });
      toast(
        `Subtitles added${r.remaining != null ? `. ${plural(r.remaining, 'download')} left today` : ''}`,
        'ok',
        5000,
      );
      refreshLibrary();
    },
    { wide: true, submit: 'Use selected subtitles' },
  );
  let searchNo = 0; // each search is numbered: an answer to an older one (an earlier language) is ignored
  const load = async () => {
    const box = $('#subResults'),
      meta = $('#subMeta');
    if (!box) return;
    const mine = ++searchNo;
    box.innerHTML = '<p class="muted">Searching OpenSubtitles...</p>';
    try {
      const r = await api(`/api/movies/${m.id}/subs/search?lang=${encodeURIComponent($('#subLang').value)}`);
      if (mine !== searchNo) return;
      searchSubs.last = r.results;
      meta.textContent = `${r.hashUsed ? 'Checked against your video file. ' : ''}${r.quota && r.quota.remaining != null ? `${plural(r.quota.remaining, 'download')} left today.` : ''}`;
      box.innerHTML = r.results.length
        ? r.results
            .map(
              (x, i) => `
          <label class="sub-row">
            <input type="radio" name="pick" value="${x.fileId}" ${i === 0 ? 'checked' : ''}>
            <span class="grow">
              <b class="sub-rel">${esc(x.release || x.fileName || 'Untitled')}</b>
              ${i === 0 ? '<span class="badge good">Best match</span>' : ''}
              ${x.why.map((w) => `<span class="badge${/exactly|Same release/.test(w) ? ' accent' : ''}">${esc(w)}</span>`).join(' ')}
              <span class="muted small sub-meta">${Number(x.downloads).toLocaleString()} downloads${x.uploaded ? ` · uploaded ${esc(new Date(x.uploaded).toLocaleDateString())}` : ''}${x.fps ? ` · ${x.fps} fps` : ''}</span>
            </span>
          </label>`,
            )
            .join('')
        : '<p class="muted">No subtitles found in this language. Try another language, or upload a file instead.</p>';
    } catch (e) {
      if (mine === searchNo) box.innerHTML = `<p class="error">${esc(e.message)}</p>`;
    }
  };
  $('#subLang').addEventListener('change', load);
  $('#subUpload').addEventListener('click', () =>
    uploadSubs(
      m,
      () => {
        const d = $('dialog[open]');
        if (d) {
          d.close();
          d.remove();
        }
      },
      $('#subLang').value, // saved as the language chosen here
    ),
  );
  load();
}
