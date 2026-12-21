// The Mystery Dive projector board. One sub per team: the higher the score,
// the nearer the surface. Subs at Rock Bottom rest on the sea floor. When the
// teams do not all fit, the board pages through them in team order.
// Scores come from mysteryReplay, the same function the desk and the results
// use, so the board never disagrees with them.

import { startPolling, chrome, teamHue } from './board-common.js?v=2026.12.21.2';
import {
  mysteryReplay, activeWindows, clockElapsed, clockPhase, clockRemaining, formatClock, rankRows,
  STAFF_DEFAULTS, withDefaults,
} from './scoring.js?v=2026.12.21.2';
import { h, fill } from './ui.js?v=2026.12.21.2';
import { rollText, flip, reduced } from './motion.js?v=2026.12.21.2';

const PAGE_MS = 14000;
const REPLAY_MS = 200;
const $ = (id) => document.getElementById(id);
const sea = $('sea');
const clockEl = $('clock');
const subEl = $('clock-sub');
const effectsBox = $('effects-box');
const effectsEl = $('effects');
const leadersEl = $('leaders');
const tickerEl = $('ticker');
const dotsEl = $('dots');
const pageInfo = $('pageinfo');

let data = null;
let offset = 0;
let teams = []; // [{ team, name }]
let events = [];
let settings = withDefaults({});
let state = new Map(); // team -> replay state
let lastReplay = 0;
let page = 0;
let lastTurn = Date.now();
let pageEl = null;
let pageTeams = [];
const subs = new Map(); // team -> { el, scoreEl, y, x }
const seen = new Set();
let firstLoad = true;
let geo = null;

const num = (x) => (Number.isInteger(Number(x)) ? String(Number(x)) : Number(x).toFixed(1));
const elapsed = () => clockElapsed(data?.clock, Date.now() + offset);
const fmtDur = (s) => {
  const t = Math.round(Number(s) || 0);
  return t % 60 ? `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` : `${t / 60} min`;
};

// ---- the drawing ------------------------------------------------------------

const SUB_SVG = `<svg viewBox="0 0 120 64" aria-hidden="true">
  <path class="tower" d="M14 30 L6 20 H13 L22 30 Z"/>
  <rect class="trim" x="7" y="36" width="9" height="4" rx="1"/>
  <ellipse class="prop" cx="7" cy="38" rx="2.6" ry="8"/>
  <path class="tower" d="M50 26 V15 Q50 11 54 11 H71 Q75 11 75 15 V26 Z"/>
  <path class="trim" d="M66 11 V3 H74 V6.5 H69.5 V11 Z"/>
  <rect class="hull" x="14" y="24" width="100" height="28" rx="14"/>
  <circle class="port" cx="44" cy="38" r="3.6"/>
  <circle class="port" cx="61" cy="38" r="3.6"/>
  <circle class="port" cx="78" cy="38" r="3.6"/>
</svg>`;

function measure() {
  const W = sea.clientWidth;
  const H = sea.clientHeight;
  const gutter = Math.max(W * 0.045, 44);
  const usable = W - gutter - W * 0.015;
  const cols = Math.max(1, pageTeams.length);
  const colW = usable / cols;
  const subW = Math.min(colW * 0.84, W * 0.12, H * 0.17);
  const subH = subW * (64 / 120);
  const tagH = Math.max(34, subW * 0.42);
  const floorH = H * 0.11;
  const yTop = H * 0.09;
  const yBottom = H - floorH - subH - tagH - H * 0.015;
  const ySunk = H - floorH - subH * 0.62 - tagH;
  return { W, H, gutter, colW, subW, subH, floorH, yTop, yBottom, ySunk };
}

/** Teams per page, spread evenly over the pages. */
function perPage() {
  const W = sea.clientWidth || innerWidth * 0.75;
  const most = Math.max(4, Math.min(16, Math.floor((W * 0.94) / Math.max(innerWidth * 0.05, 72))));
  const n = Math.max(1, teams.length);
  const pages = Math.ceil(n / most);
  return Math.ceil(n / pages);
}

/** The score that sits at the surface: the start, or the best score now. */
function topScore() {
  let top = Number(settings.md_start) || 200;
  for (const st of state.values()) if (!st.sunk) top = Math.max(top, st.score);
  const step = top > 400 ? 100 : 50;
  return Math.ceil(top / step) * step;
}

function yFor(st) {
  if (!st || st.sunk) return geo.ySunk;
  const top = topScore();
  const f = Math.max(0, Math.min(1, st.score / top));
  return geo.yTop + (1 - f) * (geo.yBottom - geo.yTop);
}

let depthSig = '';
function drawDepths() {
  const top = topScore();
  const step = top > 400 ? 100 : 50;
  const sig = `${top}|${geo.H}|${geo.W}`;
  if (sig === depthSig) return;
  depthSig = sig;
  sea.querySelectorAll('.depth').forEach((e) => e.remove());
  const sw = geo.subH * 0.5;
  for (let v = top; v >= step; v -= step) {
    const y = geo.yTop + (1 - v / top) * (geo.yBottom - geo.yTop) + sw;
    sea.insertBefore(h('div', { class: 'depth', style: `top:${y}px` }, h('span', null, String(v))), sea.querySelector('.floor'));
  }
  sea.style.setProperty('--floor', `${(geo.floorH / geo.H) * 100}%`);
}

function buildPage(direction) {
  const all = [...teams];
  const per = perPage();
  const pages = Math.max(1, Math.ceil(all.length / per));
  if (page >= pages) page = 0;
  pageTeams = all.slice(page * per, page * per + per);
  geo = measure();

  const old = pageEl;
  pageEl = h('div', { class: `page${old && direction ? ' in-right' : ''}` });
  subs.clear();
  pageTeams.forEach((t, i) => {
    const st = state.get(t.team);
    const scoreEl = h('span', { class: 'sub-score' });
    const el = h('div', {
      class: `sub${st?.sunk ? ' sunk' : ''}`,
      style: `--h:${teamHue(t.team, i)}; --subw:${geo.subW}px; --bob:${(3.6 + (i % 5) * 0.35).toFixed(2)}s; --bobd:${(-i * 0.7).toFixed(2)}s`,
      title: t.name || `Team ${t.team}`,
    },
    h('div', { class: 'sub-body' }),
    h('div', { class: 'sub-tag' }, h('span', { class: 'sub-team' }, t.team), scoreEl));
    el.querySelector('.sub-body').innerHTML = SUB_SVG;
    const x = geo.gutter + (i + 0.5) * geo.colW - geo.subW / 2;
    const y = yFor(st);
    el.style.transform = `translate(${x}px, ${y}px)`;
    subs.set(t.team, { el, scoreEl, x, y, shown: null });
    pageEl.append(el);
  });
  if (!pageTeams.length) pageEl.append(h('div', { class: 'b-empty' }, 'No teams yet.'));
  sea.append(pageEl);
  if (old) {
    if (direction && !reduced()) {
      old.classList.add('out-left');
      requestAnimationFrame(() => requestAnimationFrame(() => pageEl.classList.remove('in-right')));
      setTimeout(() => old.remove(), 950);
    } else old.remove();
  }
  fill(dotsEl, pages > 1 ? Array.from({ length: pages }, (_, i) => h('span', { class: i === page ? 'on' : null })) : []);
  pageInfo.textContent = pageTeams.length && pages > 1
    ? `Teams ${pageTeams[0].team} to ${pageTeams[pageTeams.length - 1].team}` : '';
  drawDepths();
  updateLabels();
}

function updateLabels() {
  for (const [team, s] of subs) {
    const st = state.get(team);
    const text = !st ? num(settings.md_start) : st.sunk ? 'Rock Bottom' : st.score.toFixed(1);
    if (s.shown !== text) {
      s.shown = text;
      s.scoreEl.textContent = text;
    }
    s.el.classList.toggle('sunk', Boolean(st?.sunk));
  }
}

// ---- motion ----------------------------------------------------------------

let lastFrame = performance.now();
function frame(t) {
  const dt = Math.min(100, t - lastFrame);
  lastFrame = t;
  if (data && t - lastReplay > REPLAY_MS) {
    lastReplay = t;
    replay();
    updateLabels();
    drawDepths();
  }
  if (geo) {
    const k = reduced() ? 1 : 1 - Math.exp(-dt / 320);
    for (const [team, s] of subs) {
      const target = yFor(state.get(team));
      if (Math.abs(target - s.y) < 0.05) continue;
      s.y += (target - s.y) * k;
      s.el.style.transform = `translate(${s.x}px, ${s.y}px)`;
    }
  }
  requestAnimationFrame(frame);
}

function replay() {
  state = mysteryReplay({ teams: teams.map((t) => t.team), events, settings, atElapsed: elapsed() });
}

function floatText(team, text, kind) {
  const s = subs.get(team);
  if (!s || reduced()) return;
  const f = h('div', { class: `float ${kind}` }, text);
  s.el.append(f);
  f.addEventListener('animationend', () => f.remove());
}

function bubbles(team, n = 5) {
  const s = subs.get(team);
  if (!s || reduced()) return;
  for (let i = 0; i < n; i++) {
    const b = h('div', {
      class: 'bubble',
      style: `left:${(s.x + geo.subW * (0.45 + Math.random() * 0.2)).toFixed(1)}px; top:${(s.y + geo.subH * 0.1).toFixed(1)}px; --s:${(0.4 + Math.random() * 0.7).toFixed(2)}vh; --d:${(2.2 + Math.random() * 1.6).toFixed(2)}s; --x:${(Math.random() * 1.4 - 0.7).toFixed(2)}vw; animation-delay:${(i * 0.12).toFixed(2)}s`,
    });
    pageEl.append(b);
    b.addEventListener('animationend', () => b.remove());
  }
}

function pulse(team, cls, ms = 700) {
  const s = subs.get(team);
  if (!s) return;
  s.el.classList.remove(cls);
  void s.el.offsetWidth;
  s.el.classList.add(cls);
  setTimeout(() => s.el.classList.remove(cls), ms);
}

let bannerEl = null;
function banner(title, text) {
  bannerEl?.remove();
  const b = h('div', { class: 'event-banner', role: 'status' }, h('strong', null, title), h('span', null, text));
  bannerEl = b;
  sea.append(b);
  setTimeout(() => {
    b.classList.add('out');
    setTimeout(() => b.remove(), 520);
  }, 6000);
}

function rescueTimes(at) {
  return Math.max(1, ...activeWindows(events, at).filter((w) => w.kind === 'double').map((w) => w.amount ?? 2));
}

function announce(ev, before) {
  const s = settings;
  switch (ev.kind) {
    case 'rescue': {
      const gain = s.md_rescue * rescueTimes(ev.elapsed_s);
      if (before.get(ev.team)?.sunk) return;
      floatText(ev.team, `+${num(gain)}`, 'plus');
      pulse(ev.team, 'glow', 1200);
      bubbles(ev.team, 6);
      break;
    }
    case 'sabotage': {
      if (activeWindows(events, ev.elapsed_s).some((w) => w.kind === 'quiet')) return;
      if (!before.get(ev.target)?.sunk) floatText(ev.target, `−${num(s.md_sabotage)}`, 'minus');
      pulse(ev.target, 'hit', 650);
      bubbles(ev.team, 3);
      break;
    }
    case 'supply': {
      const amt = ev.amount ?? STAFF_DEFAULTS.supply.amount;
      banner('Supply drop', `+${num(amt)} for every team not at Rock Bottom`);
      for (const t of subs.keys()) if (!before.get(t)?.sunk) floatText(t, `+${num(amt)}`, 'plus');
      break;
    }
    case 'salvage': {
      const to = ev.amount ?? s.md_salvage;
      banner('Salvage', `Every team at Rock Bottom goes back to ${num(to)}`);
      for (const t of subs.keys()) if (before.get(t)?.sunk) { floatText(t, `${num(to)}`, 'plus'); bubbles(t, 8); }
      break;
    }
    case 'calm': banner('Calm water', `Scores stop dropping for ${fmtDur(ev.duration_s)}`); break;
    case 'double': banner('Double rescue', `Rescues are worth ×${num(ev.amount ?? 2)} for ${fmtDur(ev.duration_s)}`); break;
    case 'quiet': banner('Quiet running', `No sabotage for ${fmtDur(ev.duration_s)}`); break;
    case 'nuke': floatText(ev.target, `−${num(s.md_nuke)}`, 'minus'); pulse(ev.target, 'hit'); break;
    default:
  }
}

// ---- side panel --------------------------------------------------------------

function tickerLine(ev) {
  const s = settings;
  switch (ev.kind) {
    case 'rescue': {
      const x = rescueTimes(ev.elapsed_s);
      return [h('b', null, ev.team), ' rescued ', h('span', { class: 'plus' }, `+${num(s.md_rescue * x)}`)];
    }
    case 'sabotage': return [h('b', null, ev.team), ' sabotaged ', h('b', null, ev.target), ' ', h('span', { class: 'minus' }, `−${num(s.md_sabotage)}`)];
    case 'supply': return h('span', { class: 'staff' }, `Supply drop +${num(ev.amount ?? 15)}`);
    case 'salvage': return h('span', { class: 'staff' }, ev.target ? `Salvage for ${ev.target}` : `Salvage to ${num(ev.amount ?? s.md_salvage)}`);
    case 'calm': return h('span', { class: 'staff' }, `Calm water · ${fmtDur(ev.duration_s)}`);
    case 'double': return h('span', { class: 'staff' }, `Double rescue ×${num(ev.amount ?? 2)} · ${fmtDur(ev.duration_s)}`);
    case 'quiet': return h('span', { class: 'staff' }, `Quiet running · ${fmtDur(ev.duration_s)}`);
    case 'nuke': return [h('b', null, ev.target), ' ', h('span', { class: 'minus' }, `−${num(s.md_nuke)}`)];
    default: return ev.kind;
  }
}

let tickerSig = '';
function renderTicker() {
  const at = elapsed();
  const recent = events.filter((e) => Number(e.elapsed_s) <= at + 1).sort((a, b) => b.elapsed_s - a.elapsed_s || b.id - a.id).slice(0, 12);
  const sig = recent.map((e) => e.id).join(',');
  if (sig === tickerSig) return;
  const old = new Set(tickerSig.split(','));
  tickerSig = sig;
  fill(tickerEl, recent.length
    ? recent.map((ev) => h('li', { style: old.has(String(ev.id)) ? 'animation:none' : null },
      h('span', { class: 'tt' }, formatClock(ev.elapsed_s)), h('span', null, tickerLine(ev))))
    : h('li', { style: 'animation:none' }, h('span'), h('span', { class: 'tt' }, 'Nothing yet')));
}

let leaderSig = '';
function renderLeaders() {
  const rows = teams.map((t) => {
    const st = state.get(t.team);
    return { team: t.team, name: t.name, sunk: Boolean(st?.sunk), score: st ? (st.sunk ? 0 : st.score) : Number(settings.md_start) };
  }).sort((a, b) => b.score - a.score || a.team.localeCompare(b.team, undefined, { numeric: true }));
  rankRows(rows, (r) => Math.round(r.score * 10) / 10);
  const box = leadersEl.closest('.side');
  const fit = Math.max(3, Math.min(12, Math.floor((box.clientHeight * 0.42) / Math.max(28, innerHeight * 0.038))));
  const top = rows.slice(0, fit);
  const sig = top.map((r) => `${r.team}:${r.place}:${r.score.toFixed(1)}:${r.sunk}`).join(',');
  if (sig === leaderSig) return;
  leaderSig = sig;
  flip(leadersEl, () => fill(leadersEl, top.map((r) => h('li', { 'data-key': r.team, class: r.sunk ? 'sunk' : null },
    h('span', { class: 'p' }, String(r.place)),
    h('span', { class: 't' }, r.team),
    h('span', { class: 'n' }, r.name || ''),
    h('span', { class: 's' }, r.sunk ? 'Rock Bottom' : r.score.toFixed(1))))));
}

const effectEls = new Map();
function renderEffects() {
  const at = elapsed();
  const wins = activeWindows(events, at);
  const live = new Set(wins.map((w) => String(w.id)));
  for (const [id, node] of effectEls) {
    if (!live.has(id)) {
      node.remove();
      effectEls.delete(id);
    }
  }
  for (const w of wins) {
    const id = String(w.id);
    let node = effectEls.get(id);
    if (!node) {
      const label = w.kind === 'calm' ? 'Calm water' : w.kind === 'double' ? `Rescues ×${num(w.amount ?? 2)}` : 'Quiet running';
      node = h('div', { class: `effect effect-${w.kind}` }, h('span', { class: 'dot' }), label, h('span', { class: 'left' }));
      effectEls.set(id, node);
      effectsEl.append(node);
    }
    rollText(node.querySelector('.left'), formatClock(Math.max(0, w.end - at)));
  }
  effectsBox.hidden = !wins.length;
  sea.classList.toggle('calm', wins.some((w) => w.kind === 'calm'));
}

function tick() {
  const now = Date.now() + offset;
  const c = data?.clock;
  const phase = clockPhase(c, now);
  const left = clockRemaining(c, now);
  clockEl.className = `b-clock phase-${phase}${phase === 'running' && left <= 300 ? ' low' : ''}`;
  rollText(clockEl, phase === 'idle' ? 'Not started' : formatClock(left));
  subEl.textContent = { idle: '', running: 'left', paused: 'paused', over: 'time' }[phase];
  if (!data) return;
  renderEffects();
  renderLeaders();
  renderTicker();

  if (teams.length > perPage() && Date.now() - lastTurn > PAGE_MS) {
    lastTurn = Date.now();
    page = (page + 1) % Math.ceil(teams.length / perPage());
    buildPage(true);
  }
  // Now and then a sub lets out a bubble.
  if (phase === 'running' && Math.random() < 0.5) {
    const afloat = [...subs.keys()].filter((t) => !state.get(t)?.sunk);
    if (afloat.length) bubbles(afloat[Math.floor(Math.random() * afloat.length)], 1);
  }
}

// ---- data --------------------------------------------------------------------

function onData(d, off) {
  data = d;
  offset = off;
  $('contest').textContent = d.contest || 'SFMO 2027';
  settings = withDefaults(d.settings || {});
  const newTeams = (d.teams || []).map(([team, name]) => ({ team, name: name || '' }))
    .sort((a, b) => a.team.localeCompare(b.team, undefined, { numeric: true }));
  events = (d.events || []).map(([id, kind, team, target, elapsed_s, problem, amount, duration_s]) => ({
    id, kind, team, target, elapsed_s: Number(elapsed_s), problem,
    amount: amount == null ? null : Number(amount), duration_s: duration_s == null ? null : Number(duration_s), undone: false,
  }));
  const teamsChanged = newTeams.map((t) => `${t.team}:${t.name}`).join() !== teams.map((t) => `${t.team}:${t.name}`).join();
  teams = newTeams;

  // State just before the new events, to know who was at Rock Bottom.
  const fresh = events.filter((e) => !seen.has(e.id));
  const at = elapsed();
  const before = mysteryReplay({
    teams: teams.map((t) => t.team), events: events.filter((e) => seen.has(e.id)), settings, atElapsed: at,
  });
  replay();
  if (teamsChanged || !pageEl) buildPage(false);
  if (!firstLoad) for (const ev of fresh.sort((a, b) => a.id - b.id)) announce(ev, before);
  for (const ev of events) seen.add(ev.id);
  firstLoad = false;
  tick();
}

chrome();
addEventListener('resize', () => {
  depthSig = '';
  buildPage(false);
});
setInterval(tick, 1000);
requestAnimationFrame(frame);
startPolling((src) => src.mystery, onData, $('conn'));
