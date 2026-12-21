// The Guts projector board: in-person teams ranked by Guts score, paged when
// they do not all fit, frozen near the end so the last minutes stay a surprise.

import { startPolling, chrome } from './board-common.js?v=2026.12.21.2';
import { rankRows, ordinal, clockPhase, clockRemaining, formatClock } from './scoring.js?v=2026.12.21.2';
import { h, fill } from './ui.js?v=2026.12.21.2';
import { rollText, countTo, flipSnapshot, flipPlay } from './motion.js?v=2026.12.21.2';

const PAGE_MS = 12000;
const $ = (id) => document.getElementById(id);
const clockEl = $('clock');
const subEl = $('clock-sub');
const bannerEl = $('banner');
const listEl = $('list');
const dotsEl = $('dots');
const updatedEl = $('updated');

let data = null;
let offset = 0;
let page = 0;
let lastTurn = Date.now();
let signature = '';
let shownPage = -1;
const shownScore = new Map();
const shownMask = new Map();

const headEl = h('div', { class: 'g-head' },
  h('span', null, 'Place'), h('span', null, 'Team'), h('span', null, 'Name'), h('span', null, 'Sets in'), h('span', { class: 'r' }, 'Score'));
const rowsEl = h('div', { class: 'g-rows' });

function layout(n) {
  const vh = innerHeight / 100;
  const avail = innerHeight - 12 * vh - 5.5 * vh - (data?.frozen ? 6 * vh : 0) - 1.6 * vh - 7 * vh - 4 * vh;
  const minRow = Math.max(5.2 * vh, 32);
  const most = Math.max(1, Math.floor(avail / minRow));
  if (n <= most) return { per: n, rowH: Math.min(avail / Math.max(n, 1), 9 * vh) };
  // Spread the teams evenly over the pages.
  const per = Math.ceil(n / Math.ceil(n / most));
  return { per, rowH: avail / per };
}

function ranked() {
  const rows = [...(data?.rows || [])].map((r) => ({ ...r, score: Number(r.score) || 0 }));
  rows.sort((a, b) => b.score - a.score || a.team.localeCompare(b.team, undefined, { numeric: true }));
  return rankRows(rows);
}

function render(force = false) {
  if (!data) return;
  document.getElementById('contest').textContent = data.contest || 'SFMO 2027';
  bannerEl.classList.toggle('on', Boolean(data.frozen));
  fill(bannerEl, data.frozen ? [h('span', { class: 'b-eyebrow' }, 'Frozen'), 'Scores are hidden for the last minutes. Final results at the awards.'] : []);

  const rows = ranked();
  if (!rows.length) {
    signature = '';
    shownPage = -1;
    fill(listEl, h('div', { class: 'b-empty' }, 'No teams yet.'));
    fill(dotsEl);
    return;
  }
  const { per, rowH } = layout(rows.length);
  const pages = Math.ceil(rows.length / per);
  if (page >= pages) page = 0;
  fill(dotsEl, pages > 1 ? Array.from({ length: pages }, (_, i) => h('span', { class: i === page ? 'on' : null })) : []);

  const slice = rows.slice(page * per, page * per + per);
  const sig = `${page}|${per}|${rowH.toFixed(0)}|${data.sets}|${slice.map((r) => `${r.team}:${r.place}:${r.score}:${r.mask}:${r.name}`).join(',')}`;
  if (sig === signature && !force) return;
  signature = sig;
  const turning = shownPage !== page;
  shownPage = page;

  if (!listEl.contains(rowsEl)) fill(listEl, headEl, rowsEl);
  const before = turning ? null : flipSnapshot(rowsEl);
  fill(rowsEl, slice.map((r, i) => {
    const prevMask = shownMask.get(r.team) ?? r.mask;
    const sets = Array.from({ length: data.sets || 6 }, (_, k) => {
      const on = (r.mask >> k) & 1;
      const fresh = on && !((prevMask >> k) & 1);
      return h('span', { class: `g-sq${on ? ' on' : ''}${fresh ? ' pop' : ''}` });
    });
    const scoreEl = h('span', { class: 'g-score' });
    const row = h('div', {
      class: `g-row${r.place <= 3 ? ' podium' : ''}`, 'data-key': r.team,
      style: `--rowh: ${rowH}px; --i: ${turning ? i : 0}; ${turning ? '' : 'animation: none;'}`,
    },
    h('span', { class: 'g-place' }, String(r.place), h('sup', null, ordinal(r.place).replace(String(r.place), ''))),
    h('span', { class: 'g-team' }, r.team),
    h('span', { class: 'g-name' }, r.name || `Team ${r.team}`),
    h('span', { class: 'g-sets' }, sets),
    scoreEl);
    const was = shownScore.get(r.team);
    if (was !== undefined && !turning) scoreEl.dataset.v = String(was);
    countTo(scoreEl, r.score, { duration: 900 });
    if (was !== undefined && r.score > was) {
      row.classList.add('bump');
      setTimeout(() => row.classList.remove('bump'), 1400);
    }
    shownScore.set(r.team, r.score);
    shownMask.set(r.team, r.mask);
    return row;
  }));
  if (before) flipPlay(rowsEl, before);
  setTimeout(() => rowsEl.querySelectorAll('.g-sq.pop').forEach((e) => e.classList.remove('pop')), 600);
}

function tick() {
  const now = Date.now() + offset;
  const c = data?.clock;
  const phase = clockPhase(c, now);
  const left = clockRemaining(c, now);
  clockEl.className = `b-clock phase-${phase}${phase === 'running' && left <= 300 ? ' low' : ''}`;
  rollText(clockEl, phase === 'idle' ? 'Not started' : formatClock(left));
  subEl.textContent = { idle: '', running: 'left', paused: 'paused', over: 'time' }[phase];

  const rows = data?.rows?.length || 0;
  if (rows && Date.now() - lastTurn > PAGE_MS) {
    lastTurn = Date.now();
    const { per } = layout(rows);
    const pages = Math.ceil(rows / per);
    if (pages > 1) {
      page = (page + 1) % pages;
      render();
    }
  }
}

chrome();
addEventListener('resize', () => render(true));
setInterval(tick, 250);
startPolling((src) => src.guts, (d, off) => {
  data = d;
  offset = off;
  updatedEl.textContent = `Updated ${new Date(Date.now()).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}`;
  render();
  tick();
}, $('conn'));
