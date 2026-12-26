// The admin Streams page: who is watching, and how much bandwidth it takes.
import { state } from './state.js';
import { TV_ICON } from './cast.js';
import { $, $$, api, esc, view } from './helpers.js';

let streamsTimer = null,
  streamsData = null,
  streamsHover = null;
const fmtRate = (bps) =>
  bps >= 1e6
    ? `${(bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1)} Mbps`
    : bps >= 1e3
      ? `${Math.round(bps / 1e3)} kbps`
      : `${Math.round(bps)} bps`;
const fmtBytes = (n) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.round(n / 1e3)} kB`;
export function stopStreams() {
  clearInterval(streamsTimer);
  streamsTimer = null;
  streamsData = null;
}
export async function renderStreams() {
  stopStreams();
  view.innerHTML = '<div class="empty">Loading...</div>';
  const load = async () => {
    try {
      streamsData = await api('/api/admin/streams');
    } catch (e) {
      if (state.route === 'streams' && !streamsData) view.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
      return;
    }
    if (state.route === 'streams') drawStreams();
  };
  await load();
  streamsTimer = setInterval(() => {
    if (state.route !== 'streams') return stopStreams();
    if (document.visibilityState === 'visible') load();
  }, 3000);
}
/** Line chart: one series (bits per second over time), recessive grid, crosshair + tooltip on hover. */
function lineChart(series, { w = 760, h = 220, id, small = false, yMax } = {}) {
  if (!series.length) return `<div class="muted small py-4">No data yet: it fills in every few seconds.</div>`;
  const padL = small ? 0 : 56,
    padB = small ? 0 : 24,
    padT = small ? 2 : 10,
    padR = small ? 0 : 8;
  const t0 = series[0][0],
    t1 = Math.max(series[series.length - 1][0], t0 + 1);
  // Scale to normal traffic, not to the odd burst: a reverse proxy reading ahead (e.g. Nginx Proxy Manager filling its
  // buffer) can briefly pull hundreds of Mbps from the app, which would squash the rest of the line flat. Bursts far
  // above the usual level are cut off at the top edge and marked; hovering still shows their real value.
  const vals = series
    .map((p) => p[1])
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  const peak = vals.length ? vals[vals.length - 1] : 0;
  const usual = vals.length ? vals[Math.floor(0.9 * (vals.length - 1))] : 0;
  const floor = Math.max(yMax || 0, 1e6);
  const capped = Math.max(floor, usual * 1.6);
  const clip = peak > capped * 2;
  const top = (clip ? capped : Math.max(floor, peak)) * 1.15;
  // nice round ticks in Mbps
  const stepM = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500].find((s) => top / 1e6 / s <= 4) || 1000;
  const ticks = [];
  for (let v = 0; v <= top / 1e6; v += stepM) ticks.push(v * 1e6);
  const X = (t) => padL + ((t - t0) / (t1 - t0)) * (w - padL - padR),
    Y = (v) => padT + (1 - v / top) * (h - padT - padB);
  const line = series
    .map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(Math.min(p[1], top)).toFixed(1)}`)
    .join('');
  const spikes = clip && !small ? series.filter((p) => p[1] > top) : [];
  const peakAt = clip ? series.find((p) => p[1] === peak) : null;
  const area = `${line}L${X(series[series.length - 1][0]).toFixed(1)},${Y(0)}L${X(series[0][0]).toFixed(1)},${Y(0)}Z`;
  const timeLbl = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `<svg class="chart ${small ? 'spark' : ''}" ${id ? `id="${id}"` : ''} viewBox="0 0 ${w} ${h}" role="img" aria-label="Bandwidth over time"
        data-t0="${t0}" data-t1="${t1}" data-top="${top}" data-padl="${padL}" data-padr="${padR}" data-padt="${padT}" data-padb="${padB}" data-w="${w}" data-h="${h}">
      ${small ? '' : ticks.map((v) => `<line class="grid" x1="${padL}" x2="${w - padR}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${padL - 8}" y="${Y(v) + 4}" text-anchor="end">${v / 1e6} Mbps</text>`).join('')}
      ${small ? '' : `<text class="axis" x="${padL}" y="${h - 6}">${timeLbl(t0)}</text><text class="axis" x="${w - padR}" y="${h - 6}" text-anchor="end">${timeLbl(t1)}</text>`}
      <path class="area" d="${area}"/><path class="line" d="${line}"/>
      ${spikes.map((p) => `<path class="spike" d="M${X(p[0]).toFixed(1)},${padT - 1}l-4,7h8z"><title>${fmtRate(p[1])}</title></path>`).join('')}
      ${small ? '' : '<line class="xhair hidden" y1="0" y2="0"/><circle class="dot hidden" r="4"/>'}
    </svg>${clip && !small ? `<p class="muted small chart-note">▲ Short bursts above ${fmtRate(top)} are cut off so the rest stays readable (highest ${fmtRate(peak)} at ${new Date(peakAt[0]).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}). They're usually your reverse proxy reading ahead from the app over the local network, not internet traffic. Hover to see any point's real value.</p>` : ''}`;
}
/** Data sent per day for the last 30 days: a bar a day, labels under each, the busiest days' amounts on top. */
function dayChart(days, w) {
  const small = w < 600,
    padL = small ? 40 : 52,
    padB = small ? 26 : 40,
    padT = 20,
    padR = 6,
    h = small ? 230 : 250;
  const max = Math.max(1e9, ...days.map((x) => x.bytes)) * 1.12;
  const step = [0.5, 1, 2, 5, 10, 20, 50].find((g) => max / 1e9 / g <= 7) || 100;
  const ticks = [];
  for (let v = 0; v <= max / 1e9; v += step) ticks.push(v);
  const bw = (w - padL - padR) / days.length,
    Y = (v) => padT + (1 - v / max) * (h - padT - padB);
  const sorted = days.map((x) => x.bytes).sort((a, b) => b - a);
  const labelFrom = Math.max(sorted[Math.min(5, sorted.length - 1)], 1); // the busiest few get their amount on top
  const gb = (n) => (n >= 10e9 ? Math.round(n / 1e9) : (n / 1e9).toFixed(1));
  return `<svg class="chart days" id="dayChart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Data sent per day, last 30 days">
    ${ticks.map((v) => `<line class="grid" x1="${padL}" x2="${w - padR}" y1="${Y(v * 1e9)}" y2="${Y(v * 1e9)}"/><text class="axis" x="${padL - 6}" y="${Y(v * 1e9) + 4}" text-anchor="end">${v} GB</text>`).join('')}
    ${days
      .map((x, i) => {
        const d = dayDate(x.day),
          cx = padL + i * bw + bw / 2,
          first = i === 0 || d.getDate() === 1,
          today = i === days.length - 1;
        const label = !small || i % 2 === (days.length - 1) % 2;
        return `<g class="day" data-i="${i}">
          <rect class="hit" x="${padL + i * bw}" y="${padT}" width="${bw}" height="${h - padT - padB}"/>
          <rect class="b${today ? ' today' : ''}" x="${padL + i * bw + (small ? 1 : 2)}" y="${Y(x.bytes)}" width="${Math.max(1, bw - (small ? 2 : 4))}" height="${Math.max(x.bytes ? 1 : 0, Y(0) - Y(x.bytes))}" rx="${small ? 2 : 3}"/>
          ${!small && x.bytes >= labelFrom ? `<text class="axis val" x="${cx}" y="${Y(x.bytes) - 5}" text-anchor="middle">${gb(x.bytes)}</text>` : ''}
          ${label ? `<text class="axis${today ? ' strong' : ''}" x="${cx}" y="${h - padB + 15}" text-anchor="middle">${d.getDate()}</text>` : ''}
          ${small ? '' : `<text class="axis wd" x="${cx}" y="${h - padB + 29}" text-anchor="middle">${d.toLocaleDateString([], { weekday: 'narrow' })}</text>`}
          ${first && i ? `<line class="month" x1="${padL + i * bw}" x2="${padL + i * bw}" y1="${padT - 4}" y2="${h - padB + 4}"/>` : ''}
          ${first ? `<text class="axis month-lbl" x="${padL + i * bw + 4}" y="${padT - 6}">${d.toLocaleDateString([], { month: 'long' })}</text>` : ''}
        </g>`;
      })
      .join('')}
  </svg>`;
}
const dayDate = (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const when = (iso) =>
  new Date(iso).toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
const lastSeen = (iso) => {
  const t = new Date(iso);
  return Date.now() - t < 6 * 864e5
    ? t.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
    : t.toLocaleDateString([], { month: 'short', day: 'numeric' });
};
const duration = (secs) =>
  secs < 60
    ? '< 1 min'
    : secs < 3600
      ? `${Math.round(secs / 60)} min`
      : `${Math.floor(secs / 3600)} h ${Math.round((secs % 3600) / 60)} min`;

const liveBadge = (m) => `<span class="badge good">Live${m.liveBps ? ` · ${fmtRate(m.liveBps)}` : ''}</span>`;
/** This round: one line per member (and per TV link) for the current movie, who hasn't streamed it, and the rest. */
function roundCard(r) {
  if (!r) return '';
  const others = r.others.length
    ? `<p class="small muted also">Also this round: ${r.others
        .map(
          (o) =>
            `${o.streams} ${o.streams === 1 ? 'stream' : 'streams'} of <i>${esc(o.title)}</i>, ${fmtBytes(o.bytes)}${o.live ? ` · ${o.live} watching now` : ''}`,
        )
        .join('; ')}.</p>`
    : '';
  if (!r.movie)
    return `<div class="card"><h3 class="mt-0">This round</h3><p class="muted mb-0">${
      {
        voting: 'Voting on the genre. ',
        picking: 'Picking a movie. ',
        awaiting: 'Waiting for the movie to be ready. ',
      }[r.status] || ''
    }Once the movie is ready, who has streamed it shows here.</p>${others}</div>`;
  const t = r.totals;
  const row = (m) => `<tr>
      <td><b>${m.live ? '<span class="live-dot" aria-label="Watching now"></span>' : ''}${esc(m.username)}</b>
        <div class="muted small">${m.kind === 'tv' ? `${TV_ICON} TV link · ` : ''}${esc(m.device)}${m.devices > 1 ? ` +${m.devices - 1} more` : ''}</div></td>
      <td class="num">${duration(m.seconds)}
        <div class="meta-sm small">${m.live ? `${liveBadge(m)} ` : `<span class="muted">${esc(lastSeen(m.lastSeen))} · </span>`}<span class="muted">${fmtBytes(m.bytes)}</span></div></td>
      <td class="num hide-sm">${fmtBytes(m.bytes)}</td>
      <td class="num hide-sm">${m.live ? liveBadge(m) : `<span class="muted small">${esc(lastSeen(m.lastSeen))}</span>`}</td>
    </tr>`;
  const notYet = r.notYet.length
    ? `<p class="small notyet"><b>Hasn't streamed it yet:</b> ${r.notYet.map((u) => esc(u.username)).join(', ')}${r.notYet
        .filter((u) => u.away)
        .map(
          (u) =>
            ` <span class="muted">· ${esc(u.username)} is on a break${u.awayUntil ? ` until ${esc(new Date(u.awayUntil).toLocaleDateString([], { month: 'short', day: 'numeric' }))}` : ''}</span>`,
        )
        .join('')}</p>`
    : `<p class="small notyet">Everyone has streamed it.</p>`;
  return `<div class="card">
      <div class="row between mt-0 mb-2"><h3 class="m-0">This round: ${esc(r.movie.title)}${r.movie.year ? ` (${r.movie.year})` : ''}</h3>
        <span class="muted small">${r.readyAt ? `ready since ${esc(new Date(r.readyAt).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}` : ''}${r.endsAt ? ` · ends ${esc(new Date(r.endsAt).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}` : ''}</span></div>
      <div class="round-sum small"><span><b>${t.streamed} of ${t.members}</b> ${t.members === 1 ? 'member has' : 'members have'} streamed it</span>${t.watchingNow ? `<span><b>${t.watchingNow}</b> watching now</span>` : ''}<span><b>${fmtBytes(t.bytes)}</b> sent this round</span></div>
      ${
        r.members.length
          ? `<div class="tablewrap"><table class="streams round">
        <thead><tr><th>Member</th><th class="num">Streaming</th><th class="num hide-sm">Sent</th><th class="num hide-sm">Last seen</th></tr></thead>
        <tbody>${r.members.map(row).join('')}</tbody></table></div>`
          : '<p class="muted">Nobody has streamed it yet.</p>'
      }
      ${notYet}${others}
    </div>`;
}

let howOpen = false;
let chartW = 0; // the charts' width on screen, measured after drawing
window.addEventListener('resize', () => (chartW = 0)); // a turned phone or a resized window: measure again
function drawStreams() {
  const d = streamsData;
  if (!d) return;
  const live = d.streams.filter((s) => s.active);
  const tv = live.filter((s) => s.kind === 'tv').length;
  const tile = (label, value, note) =>
    `<div class="tile"><h4>${label}</h4><div class="hero-num">${value}</div>${note ? `<p class="small muted">${note}</p>` : ''}</div>`;
  // the charts are drawn at the width they're shown at, so their labels stay their real size (12px), not scaled down
  const width = chartW || Math.max(260, Math.round((view.clientWidth || 800) - 48));
  const keepScroll = window.scrollY;
  view.innerHTML = `
      <div class="weekhead"><h2>Streams</h2></div>
      <p class="muted mb-2">How much the club streams, live.</p>
      <details class="how mb-3" id="streamsHow" ${howOpen ? 'open' : ''}><summary>How this works</summary>
        <p class="muted small">The page updates every few seconds. Players download ahead, so someone watching can look idle for a minute while their buffer is full. "On the Watch page" counts everyone with the player open, paused or not. Each viewer uses up to about ${esc(d.limits.maxMbps || 6)} Mbps at 1080p, less on 720p and 480p. Viewers playing from video storage (Cloudflare R2) are marked <b>estimated</b>: their video doesn't pass through this server, so it's worked out from where they are in the movie, and it isn't counted in Live bandwidth or Sent.</p>
      </details>
      <div class="status-grid streams-tiles">
        ${
          live.length || d.viewers.length || d.totalBps
            ? `${tile('Live bandwidth', fmtRate(d.totalBps), `${live.length ? `about ${fmtRate(d.totalBps / live.length)} per stream` : 'nobody is downloading right now'}`)}
        ${tile('Streams', String(live.length), live.length ? `right now${tv ? ` · ${tv} on a TV` : ''}` : 'none right now')}
        ${tile('On the Watch page', String(d.viewers.length), d.viewers.length ? `${d.viewers.filter((v) => v.mode === 'group').length} with the group, ${d.viewers.filter((v) => v.mode === 'solo').length} solo` : 'nobody right now')}`
            : `<div class="tile idle-now"><span class="dot" aria-hidden="true"></span><div><b>Nobody is watching right now</b><p class="small muted m-0">Live bandwidth, streams and who's on the Watch page show here while someone watches.</p></div></div>`
        }
        ${tile('Sent, <span class="label-long">last </span>30 days', fmtBytes(d.sent30), `about ${fmtBytes(d.sent30 / 30)} a day`)}
        ${tile('Busiest<span class="label-long">, last 30 days</span>', fmtRate(d.busiest.bps), d.busiest.at ? `${esc(when(d.busiest.at))} (busiest minute)` : 'nothing streamed yet')}
      </div>
      <div class="card">
        <div class="row between mt-0 mb-2"><h3 class="m-0">Data sent per day, last 30 days</h3><span class="muted small" id="dayTip">Tap or hover a day</span></div>
        <div class="chart-wrap">${dayChart(d.days, width)}</div>
        <div class="legend-sm small muted"><span><i class="sw"></i>Data sent that day</span><span><i class="sw today"></i>Today, so far</span></div>
      </div>
      ${roundCard(d.round)}
      <div class="card">
        <div class="row between mt-0 mb-2"><h3 class="m-0">Total bandwidth, last 30 minutes</h3><span class="muted small" id="chartTip"></span></div>
        <div class="chart-wrap">${lineChart(d.series, { id: 'totalChart', w: width })}</div>
      </div>
      ${d.viewers.length ? `<div class="card"><h3 class="mt-0">On the Watch page</h3>${d.viewers.map((v) => `<p class="small mt-1 mb-1"><b>${esc(v.username)}</b> · ${esc(v.title || '')} · ${v.mode === 'group' ? 'with the group' : 'solo'} <span class="muted">· ${esc(v.device)}</span></p>`).join('')}</div>` : ''}`;
  $('#streamsHow').addEventListener('toggle', (e) => (howOpen = e.target.open)); // stays open across the refreshes
  window.scrollTo(0, keepScroll);
  const shown = Math.round($('.chart-wrap').clientWidth);
  if (shown && Math.abs(shown - width) > 1) {
    chartW = shown;
    return drawStreams(); // once more, at the width they're shown at
  }
  hookChart();
  hookDays();
}
// the daily chart: hover or tap a day for its details (kept across the page's refreshes)
let dayPicked = null;
function hookDays() {
  const svg = $('#dayChart'),
    tip = $('#dayTip');
  if (!svg || !streamsData) return;
  const days = streamsData.days;
  const show = (i) => {
    dayPicked = i;
    $$('.day', svg).forEach((g) => g.classList.toggle('on', Number(g.dataset.i) === i));
    const x = days[i];
    if (!x) return;
    tip.textContent = `${dayDate(x.day).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })} · ${x.bytes ? fmtBytes(x.bytes) : 'nothing sent'}${x.peakAt && x.peakBps ? ` · busiest ${fmtRate(x.peakBps)} at ${new Date(x.peakAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}`;
  };
  $$('.day', svg).forEach((g) => {
    g.addEventListener('pointerenter', () => show(Number(g.dataset.i)));
    g.addEventListener('click', () => show(Number(g.dataset.i)));
  });
  svg.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'mouse') return; // a tap keeps its day selected
    dayPicked = null;
    $$('.day', svg).forEach((g) => g.classList.remove('on'));
    tip.textContent = 'Tap or hover a day';
  });
  if (dayPicked != null) show(dayPicked);
}
// hover: crosshair + the value at that moment
function hookChart() {
  const svg = $('#totalChart'),
    tip = $('#chartTip');
  if (!svg || !streamsData) return;
  const pts = streamsData.series,
    ds = svg.dataset;
  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * Number(ds.w);
    const t =
      Number(ds.t0) +
      ((x - Number(ds.padl)) / (Number(ds.w) - Number(ds.padl) - Number(ds.padr))) * (Number(ds.t1) - Number(ds.t0));
    let best = pts[0];
    for (const p of pts) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
    const X =
      Number(ds.padl) +
      ((best[0] - Number(ds.t0)) / (Number(ds.t1) - Number(ds.t0))) *
        (Number(ds.w) - Number(ds.padl) - Number(ds.padr));
    const Y =
      Number(ds.padt) +
      (1 - Math.min(best[1], Number(ds.top)) / Number(ds.top)) * (Number(ds.h) - Number(ds.padt) - Number(ds.padb));
    const xh = $('.xhair', svg),
      dot = $('.dot', svg);
    xh.setAttribute('x1', X);
    xh.setAttribute('x2', X);
    xh.setAttribute('y1', ds.padt);
    xh.setAttribute('y2', Number(ds.h) - Number(ds.padb));
    dot.setAttribute('cx', X);
    dot.setAttribute('cy', Y);
    xh.classList.remove('hidden');
    dot.classList.remove('hidden');
    tip.textContent = `${new Date(best[0]).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })} · ${fmtRate(best[1])}${best[1] > Number(ds.top) ? ' (burst, cut off on the chart)' : ''}`;
    streamsHover = clientX;
  };
  const hide = () => {
    $$('.xhair, .dot', svg).forEach((e) => e.classList.add('hidden'));
    tip.textContent = '';
    streamsHover = null;
  };
  svg.addEventListener('pointermove', (e) => show(e.clientX));
  svg.addEventListener('pointerleave', hide);
  if (streamsHover != null) show(streamsHover); // keep the crosshair where it was across refreshes
}
