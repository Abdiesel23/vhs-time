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
  n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.round(n / 1e3)} kB`;
const elapsed = (iso) => {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  return s < 60
    ? `${s}s`
    : s < 3600
      ? `${Math.floor(s / 60)} min`
      : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
};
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
function drawStreams() {
  const d = streamsData;
  if (!d) return;
  const live = d.streams.filter((s) => s.active),
    recent = d.streams.filter((s) => !s.active);
  const tv = live.filter((s) => s.kind === 'tv').length;
  const tile = (label, value, note) =>
    `<div class="tile"><h4>${label}</h4><div class="hero-num">${value}</div>${note ? `<p class="small muted">${note}</p>` : ''}</div>`;
  const row = (s) => `
        <tr class="${s.active ? '' : 'dim'}">
          <td><b>${esc(s.username)}</b><div class="muted small">${s.kind === 'tv' ? `${TV_ICON} ${esc(s.device)}` : esc(s.device)}</div></td>
          <td>${esc(s.title)}${s.quality ? `<div class="muted small">${esc(s.quality)}</div>` : ''}</td>
          <td class="num"><b>${s.active ? fmtRate(s.bps) : '—'}</b><div class="muted small">avg ${fmtRate(s.avgBps)}</div></td>
          <td class="spark-cell">${lineChart(s.series, { w: 160, h: 36, small: true, yMax: 8e6 })}</td>
          <td class="num">${fmtBytes(s.bytes)}</td>
          <td class="muted small">${s.active ? `for ${elapsed(s.since)}` : `stopped ${elapsed(s.lastSeen)} ago`}</td>
        </tr>`;
  const keepScroll = window.scrollY;
  view.innerHTML = `
      <div class="weekhead"><h2>Streams</h2><span class="muted small">Live, updates every few seconds. Counting since ${esc(new Date(d.since).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}.</span></div>
      <div class="status-grid streams-tiles">
        ${tile('Live bandwidth', fmtRate(d.totalBps), `${live.length ? `about ${fmtRate(live.length ? d.totalBps / live.length : 0)} per stream` : 'nobody is downloading right now'}`)}
        ${tile('Streams', String(live.length), `${tv ? `${tv} on a TV · ` : ''}${recent.length} recently stopped`)}
        ${tile('On the Watch page', String(d.viewers.length), d.viewers.length ? `${d.viewers.filter((v) => v.mode === 'group').length} with the group, ${d.viewers.filter((v) => v.mode === 'solo').length} solo` : 'nobody right now')}
        ${tile('Peak', fmtRate(d.peak.bps), d.peak.at ? `at ${esc(new Date(d.peak.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}, including short bursts` : '')}
        ${tile('Sent', fmtBytes(d.sentTotal), 'since the app started')}
      </div>
      <div class="card">
        <div class="row between mt-0 mb-2"><h3 class="m-0">Total bandwidth, last 30 minutes</h3><span class="muted small" id="chartTip"></span></div>
        <div class="chart-wrap">${lineChart(d.series, { id: 'totalChart', w: Math.max(320, Math.round((view.clientWidth || 800) - 48)) })}</div>
      </div>
      <div class="card tablewrap">
        <h3 class="mt-0">Streams</h3>
        <table class="streams">
          <thead><tr><th>Member</th><th>Movie</th><th class="num">Now</th><th>Last 10 minutes</th><th class="num">Sent</th><th></th></tr></thead>
          <tbody>${[...live, ...recent].map(row).join('') || '<tr><td colspan="6" class="muted">No video has been sent recently.</td></tr>'}</tbody>
        </table>
        <p class="muted small mt-3 mb-0">A stream shows here while video is downloading. Players download ahead, so someone watching can look idle for a minute while their buffer is full. "On the Watch page" counts everyone with the player open, paused or not. Each viewer uses up to about ${esc(d.limits.maxMbps || 6)} Mbps at 1080p, less on 720p and 480p.</p>
      </div>
      ${d.viewers.length ? `<div class="card"><h3 class="mt-0">On the Watch page</h3>${d.viewers.map((v) => `<p class="small mt-1 mb-1"><b>${esc(v.username)}</b> · ${esc(v.title || '')} · ${v.mode === 'group' ? 'with the group' : 'solo'} <span class="muted">· ${esc(v.device)}</span></p>`).join('')}</div>` : ''}`;
  window.scrollTo(0, keepScroll);
  hookChart();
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
