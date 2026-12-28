// Competitor score reports: what each one says and where everything sits on
// the page. No DOM and no network, so all of it is unit tested. The page is a
// list of drawing steps; screens-reports.js draws the same list on screen (SVG)
// and into the PDF, so the preview is always what gets sent.
//
// A report is about one competitor ID. Everyone else appears only as counts
// in the charts, never by ID or name, teammates included.

import {
  withDefaults, individualStandings, gutsStandings, mysteryStandings, combinedStandings, tieNotes, teamRule, parseEstimate, keyGaps, ordinal, formatClock, toCsv, teamSort,
} from './scoring.js?v=2026.12.28.1';

const round1 = (x) => Math.round(x * 10) / 10;
const num = (x) => String(Math.round(Number(x) * 100) / 100);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const idSort = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true });

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/** { n, median, mean, top } of a list, or null when it is empty. */
export function summary(values) {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return {
    n: v.length,
    median: round1(v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2),
    mean: round1(v.reduce((t, x) => t + x, 0) / v.length),
    top: v[v.length - 1],
  };
}

/**
 * Where `value` stands in `values` (its own entry included). Equal scores share
 * a place and the next one down skips, as in Results: 1, 2, 2, 4.
 */
export function standing(value, values) {
  let above = 0;
  let same = 0;
  for (const v of values) {
    if (v > value) above++;
    else if (v === value) same++;
  }
  return { place: above + 1, tiedWith: Math.max(0, same - 1), of: values.length };
}

/** The smallest of 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, ... that is at least x. */
export function niceStep(x) {
  for (let p = 1; ; p *= 10) for (const m of p === 1 ? [1, 2, 5] : [1, 2, 2.5, 5]) if (m * p >= x - 1e-9) return m * p;
}

/**
 * Counts per bar. Bars are `step` wide and start on a multiple of it.
 * discrete: each bar is one whole score, so it can be labelled with it.
 */
export function histogram(values, { bins = 10, min, max } = {}) {
  const lowest = min ?? (values.length ? Math.min(...values) : 0);
  const highest = Math.max(lowest, max ?? (values.length ? Math.max(...values) : 0));
  const step = niceStep((highest - lowest) / bins);
  const lo = Math.floor(lowest / step + 1e-9) * step;
  const n = Math.floor((highest - lo) / step + 1e-9) + 1;
  const at = (v) => Math.max(0, Math.min(n - 1, Math.floor((v - lo) / step + 1e-9)));
  const counts = Array(n).fill(0);
  for (const v of values) counts[at(v)]++;
  return { lo, step, counts, at, discrete: step === 1 && values.every(Number.isInteger) };
}

// ---------------------------------------------------------------------------
// The reports
// ---------------------------------------------------------------------------

/**
 * Everything the reports need, from the same scoring functions as Results.
 * people: one entry per competitor ID, status 'ok' | 'nopaper' | 'dq'.
 * Disqualified people and teams are left out of every chart and place.
 */
export function buildReports({ teams, students, sheets, gutsSets, events, key, settings, atElapsed }) {
  const s = withDefaults(settings);
  const ind = individualStandings({ sheets, students, teams, key, settings: s });
  const guts = gutsStandings({ teams, gutsSets, key, settings: s });
  const mystery = mysteryStandings({ teams, events, settings: s, atElapsed });
  const overall = combinedStandings({ teams, individualRows: ind, gutsRows: guts, mysteryRows: mystery, settings: s });

  const papers = ind.filter((r) => !r.dq);
  const field = overall.filter((r) => !r.dq);
  const scores = papers.map((r) => r.score);
  const right = Array.from({ length: s.individual_problems }, (_, i) => papers.filter((r) => r.marks[i] === 'right').length);

  const sheetById = new Map(ind.map((r) => [r.id, r]));
  const teamById = new Map((teams || []).map((t) => [t.team, t]));
  const gutsByTeam = new Map(guts.map((r) => [r.team, r]));
  const mysteryByTeam = new Map(mystery.map((r) => [r.team, r]));

  const values = {
    total: field.map((r) => r.score),
    individual: field.map((r) => r.individual),
    guts: field.map((r) => r.guts),
    mystery: field.map((r) => r.mystery),
  };
  const teamResults = new Map(field.map((r) => {
    const g = gutsByTeam.get(r.team);
    const m = mysteryByTeam.get(r.team);
    const part = (k, score, detail) => ({ score, detail, ...standing(score, values[k]) });
    return [r.team, {
      total: part('total', r.score, ''),
      individual: part('individual', r.individual, s.best_of < 4 ? `Best ${s.best_of} scores added up` : 'Members’ scores added up'),
      guts: part('guts', r.guts, `${g?.solved ?? 0} of ${s.guts_sets * s.guts_per_set} right`),
      mystery: part('mystery', r.mystery, m?.sunk
        ? `Hit Rock Bottom at ${formatClock(m.sunkAt ?? 0)}`
        : `${count(m?.rescues ?? 0, 'rescue')}, ${count(m?.sabotagesMade ?? 0, 'sabotage')}`),
    }];
  }));

  const people = new Map();
  const add = (id, team, name, dq) => {
    if (people.has(id)) return;
    const sheet = sheetById.get(id);
    people.set(id, {
      id, team, name,
      teamName: teamById.get(team)?.name || '',
      status: dq ? 'dq' : sheet ? 'ok' : 'nopaper',
      individual: sheet && !dq
        ? { score: sheet.score, marks: sheet.marks, place: sheet.place, of: scores.length, tiedWith: sheet.tiedWith, byTiebreaker: sheet.byTiebreaker }
        : null,
      results: teamResults.get(team) || null,
    });
  };
  for (const st of students || []) add(st.id, st.team, st.name || sheetById.get(st.id)?.name || '', Boolean(st.dq || teamById.get(st.team)?.dq));
  for (const r of ind) add(r.id, r.team, r.name, r.dq);

  return {
    settings: s,
    byTiebreaker: papers.some((r) => r.byTiebreaker),
    people: [...people.values()].sort((a, b) => idSort(a.id, b.id)),
    individual: { values: scores, stats: summary(scores), right },
    teams: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { values: v, stats: summary(v) }])),
  };
}

/**
 * Things to look at before sending anything out.
 * notFinal: the scores can still change. check: worth a look, may be fine.
 */
export function reportProblems({ teams, students, sheets, gutsSets, events, key, settings, phases }) {
  const s = withDefaults(settings);
  const notFinal = [];
  const check = [];
  const some = (list) => (list.length > 12 ? `${list.slice(0, 12).join(', ')} and ${list.length - 12} more` : list.join(', '));

  const gaps = (label, list) => list.length && notFinal.push(`No key yet for ${label} ${some(list)}. Those count as not right.`);
  gaps('individual problems', keyGaps(key.individual, s.individual_problems));
  gaps('guts problems', keyGaps(key.guts, s.guts_sets * s.guts_per_set));
  for (const [k, label] of [['guts', 'Guts'], ['mystery', 'Mystery Dive']]) {
    if (phases[k] !== 'over') notFinal.push(phases[k] === 'idle' ? `${label} has not started.` : `${label} is not over, so its scores can still change.`);
  }

  const have = new Set((sheets || []).map((x) => x.id));
  const dqTeams = new Set((teams || []).filter((t) => t.dq).map((t) => t.team));
  const isDq = (x) => x.dq || dqTeams.has(x.team);
  const missing = (students || []).filter((x) => !isDq(x) && !have.has(x.id)).map((x) => x.id).sort(idSort);
  if (missing.length) check.push(`No individual paper entered: ${some(missing)}.`);
  if (students?.length) {
    const known = new Set(students.map((x) => x.id));
    const ghosts = [...have].filter((id) => !known.has(id)).sort(idSort);
    if (ghosts.length) check.push(`Papers under IDs that are not on the student list: ${some(ghosts)}.`);
  }
  const active = new Set([
    ...(sheets || []).map((x) => x.team), ...(gutsSets || []).map((x) => x.team),
    ...(events || []).filter((e) => !e.undone && e.team).map((e) => e.team),
  ]);
  const idle = (teams || []).filter((t) => !t.dq && !active.has(t.team)).map((t) => t.team).sort(teamSort);
  if (idle.length) check.push(`Teams with nothing entered: ${some(idle)}. They still count in the team charts and places. If they did not come, take them off in Admin → Teams.`);
  const answer = key.tiebreaker?.[0];
  const ties = tieNotes(individualStandings({ sheets, students, teams, key, settings: s }), answer);
  (parseEstimate(answer) === null ? notFinal : check).push(...ties);
  const dq = (students || []).filter(isDq).map((x) => x.id).sort(idSort);
  if (dq.length) check.push(`Disqualified, so no report: ${some(dq)}.`);
  return { notFinal, check };
}

/** One row per report, keyed by competitor ID, naming its PDF. */
export function reportsCsv(data, people) {
  const place = (r) => (r ? r.place : '');
  return toCsv(
    ['id', 'name', 'team', 'team_name', 'file', 'individual', 'individual_out_of', 'individual_place', 'individual_tied_with', 'individual_count', 'individual_median',
      'team_individual', 'team_individual_place', 'guts', 'guts_place', 'mystery', 'mystery_place', 'team_total', 'team_place', 'team_tied_with', 'team_count', 'team_median'],
    people.map((p) => {
      const t = p.results;
      return [
        p.id, p.name, p.team, p.teamName, reportFile(p),
        p.individual?.score ?? '', data.settings.individual_problems, place(p.individual), p.individual?.tiedWith ?? '', data.individual.values.length, data.individual.stats?.median ?? '',
        t?.individual.score ?? '', place(t?.individual), t?.guts.score ?? '', place(t?.guts), t?.mystery.score ?? '', place(t?.mystery),
        t?.total.score ?? '', place(t?.total), t?.total.tiedWith ?? '', data.teams.total.values.length, data.teams.total.stats?.median ?? '',
      ];
    }),
  );
}

export const reportFile = (p) => `${p.id}.pdf`;

// ---------------------------------------------------------------------------
// The page, US Letter in points. Steps:
//   { t: 'text', x, y (baseline), s, size, font: 'regular'|'semi'|'title', fill, align }
//   { t: 'bar', x, y, w, h, r (rounded top), fill }
//   { t: 'line', pts: [[x, y], ...], w, stroke }
// ---------------------------------------------------------------------------

export const PAGE = { w: 612, h: 792 };
const L = 54;
const R = PAGE.w - 54;
const INK = '#15140f';
const GREY = '#6b6455';
const RULE = '#dcd8cf';
const BAR = '#c9c4b8';
const OWN = '#2a3bd6';
const GREEN = '#16704a';

const wide = (ch) => /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7ff\uf900-\ufaff\uff00-\uff60]/.test(ch);
/** Cuts a long name to about `max` letters; wide scripts count double. */
export function fit(s, max) {
  let used = 0;
  let out = '';
  for (const ch of String(s ?? '').normalize('NFC')) {
    used += wide(ch) ? 2 : 1;
    if (used > max) return `${out.trimEnd()}…`;
    out += ch;
  }
  return out;
}

const placeText = (r) => `${ordinal(r.place)} of ${r.of}`;
const tieText = (r) => (r.tiedWith ? `tied with ${count(r.tiedWith, 'other')}` : r.byTiebreaker ? 'placed by the tiebreaker' : '');

export function reportPage(data, person) {
  const s = data.settings;
  const ops = [];
  const text = (x, y, str, size = 9, o = {}) => str !== '' && ops.push({ t: 'text', x, y, s: String(str), size, font: o.font || 'regular', fill: o.fill || INK, align: o.align || 'left' });
  const line = (pts, w = 0.75, stroke = RULE) => ops.push({ t: 'line', pts, w, stroke });
  const bar = (x, y, w, h, fill) => ops.push({ t: 'bar', x, y, w, h, r: Math.min(2, h / 2, w / 2), fill });

  // Bars for everyone in grey, the one this report is about in blue and named.
  const chart = ({ x, y, w, h, hist, own, ownLabel, small }) => {
    const size = small ? 6.5 : 7.5;
    const left = x + (small ? 12 : 16);
    const plotW = x + w - left;
    const top = y + 13; // room for the label above the tallest bar
    const most = Math.max(1, ...hist.counts);
    const tick = niceStep(most / (small ? 2 : 3));
    const full = Math.ceil(most / tick) * tick;
    const up = (n) => (n / full) * (y + h - top);
    for (let n = 0; n <= full; n += tick) {
      line([[left, y + h - up(n)], [x + w, y + h - up(n)]], n ? 0.5 : 0.75, n ? '#e8e4da' : '#a8a294');
      text(left - 4, y + h - up(n) + size * 0.35, n, size, { fill: GREY, align: 'right' });
    }
    const slot = plotW / hist.counts.length;
    const bw = Math.min(24, Math.max(1, slot - (small ? 1.5 : 2)));
    const mid = (i) => left + slot * (i + 0.5);
    const mine = own === null ? -1 : hist.at(own);
    hist.counts.forEach((n, i) => n && bar(mid(i) - bw / 2, y + h - up(n), bw, up(n), i === mine ? OWN : BAR));
    // Whole scores sit under their bar; ranges are marked at the edges.
    const edges = hist.discrete ? hist.counts.length : hist.counts.length + 1;
    const longest = Math.max(String(hist.lo).length, String(hist.lo + hist.step * edges).length);
    const every = Math.max(1, Math.ceil((longest * size * 0.62 + 4) / slot));
    for (let i = 0; i < edges; i += every) {
      text(hist.discrete ? mid(i) : left + slot * i, y + h + size + 3, hist.lo + hist.step * i, size, { fill: GREY, align: 'center' });
    }
    if (mine >= 0) {
      const ls = small ? 7 : 8;
      const half = (ownLabel.length * ls * 0.56) / 2;
      const cx = Math.max(left + half, Math.min(x + w - half, mid(mine)));
      const under = hist.counts.filter((_, i) => mid(i) + bw / 2 > cx - half - 2 && mid(i) - bw / 2 < cx + half + 2);
      const clear = y + h - up(Math.max(...under));
      const ownTop = y + h - up(hist.counts[mine]);
      if (ownTop - clear > 4) line([[mid(mine), clear - 1.5], [mid(mine), ownTop - 1.5]], 0.75, OWN);
      text(cx, clear - 4, ownLabel, ls, { font: 'semi', align: 'center' });
    }
  };

  const statRows = (x, y, stats, w = 128) => [['Median', stats?.median], ['Average', stats?.mean], ['Top score', stats?.top]].forEach(([k, v], i) => {
    text(x, y + i * 14, k, 9, { fill: GREY });
    text(x + w, y + i * 14, v === undefined ? '' : num(v), 9, { align: 'right' });
  });

  // Who
  text(L, 62, fit(s.contest_name, 40), 15, { font: 'title' });
  text(R, 62, 'Score report', 10, { fill: GREY, align: 'right' });
  line([[L, 74], [R, 74]], 1, INK);
  text(L, 112, person.id, 32, { font: 'title' });
  const nameX = L + 24 + person.id.length * 19;
  const teamLine = fit(person.teamName ? `Team ${person.team} · ${person.teamName}` : `Team ${person.team}`, 62);
  if (person.name) text(nameX, 98, fit(person.name, 47), 14, { font: 'semi' });
  text(nameX, person.name ? 112 : 108, teamLine, 10, { fill: GREY });

  // Individual
  const me = person.individual;
  const count1 = data.individual.values.length;
  text(L, 150, 'Individual round', 12, { font: 'semi' });
  if (me) {
    text(L, 186, num(me.score), 30, { font: 'semi' });
    text(L + 8 + num(me.score).length * 18, 186, `out of ${s.individual_problems}`, 10, { fill: GREY });
    text(L, 204, placeText(me), 10);
    text(L, 217, tieText(me), 9, { fill: GREY });
  } else {
    text(L, 178, 'No individual paper', 10, { fill: GREY });
    text(L, 191, 'entered for this ID.', 10, { fill: GREY });
  }
  statRows(L, 238, data.individual.stats);
  text(222, 150, `Individual scores of all ${count(count1, 'competitor')}`, 9, { fill: GREY });
  chart({
    x: 206, y: 156, w: R - 206, h: 112, own: me ? me.score : null, ownLabel: person.id,
    hist: histogram(data.individual.values, { bins: 25, min: 0, max: s.individual_problems }),
  });

  let y = 304;
  if (me) {
    text(L, y, 'Each problem: your result, and the share of competitors who got it right', 9, { fill: GREY });
    const n = s.individual_problems;
    const cols = Math.max(20, Math.ceil(n / 2));
    const cw = (R - L) / cols;
    for (let i = 0; i < n; i++) {
      const cx = L + cw * ((i % cols) + 0.5);
      const cy = y + 18 + Math.floor(i / cols) * 44;
      text(cx, cy, i + 1, cols > 25 ? 6 : 7.5, { fill: GREY, align: 'center' });
      const m = me.marks[i];
      if (m === 'right') line([[cx - 4, cy + 11], [cx - 1.2, cy + 14], [cx + 4.4, cy + 7.4]], 1.7, GREEN);
      else if (m === 'wrong') for (const d of [-3.2, 3.2]) line([[cx - d, cy + 7.8], [cx + d, cy + 14.2]], 1.2, GREY);
      else line([[cx - 3, cy + 11], [cx + 3, cy + 11]], 1.1, '#b5afa1');
      text(cx, cy + 26, `${count1 ? Math.round((100 * data.individual.right[i]) / count1) : 0}%`, cols > 25 ? 5.5 : 7.5, { align: 'center' });
    }
    y += 18 + Math.ceil(n / cols) * 44;
    // What the three marks mean.
    line([[L, y - 6], [L + 2.4, y - 3.4], [L + 7, y - 9]], 1.4, GREEN);
    text(L + 11, y - 3, 'right', 7.5, { fill: GREY });
    line([[L + 38, y - 8.6], [L + 43.6, y - 3]], 1.1, GREY);
    line([[L + 43.6, y - 8.6], [L + 38, y - 3]], 1.1, GREY);
    text(L + 48, y - 3, 'wrong', 7.5, { fill: GREY });
    line([[L + 80, y - 5.6], [L + 86, y - 5.6]], 1.1, '#b5afa1');
    text(L + 90, y - 3, 'left blank', 7.5, { fill: GREY });
    y += 12;
  }
  line([[L, y], [R, y]]);

  // Team
  y += 24;
  text(L, y, `Team ${person.team}`, 12, { font: 'semi' });
  const t = person.results;
  if (!t) {
    text(L, y + 22, 'No team results.', 10, { fill: GREY });
  } else {
    const teamCount = data.teams.total.values.length;
    const label = `Team ${person.team}`;
    text(L, y + 36, num(t.total.score), 30, { font: 'semi' });
    text(L, y + 54, `Team total, ${placeText(t.total)}`, 10);
    text(L, y + 67, tieText(t.total), 9, { fill: GREY });
    statRows(L, y + 86, data.teams.total.stats);
    text(222, y, `Team totals of all ${count(teamCount, 'team')}`, 9, { fill: GREY });
    chart({ x: 206, y: y + 6, w: R - 206, h: 104, own: t.total.score, ownLabel: label, hist: histogram(data.teams.total.values, { bins: 14 }) });
    y += 154;
    const w = (R - L - 36) / 3;
    [['individual', 'Individual'], ['guts', 'Guts'], ['mystery', 'Mystery Dive']].forEach(([k, title], i) => {
      const x = L + i * (w + 18);
      const r = t[k];
      text(x, y, title, 10, { font: 'semi' });
      text(x + w, y, num(r.score), 10, { font: 'semi', align: 'right' });
      text(x, y + 13, [placeText(r), tieText(r)].filter(Boolean).join(', '), 8.5);
      text(x, y + 25, `Median ${num(data.teams[k].stats.median)}`, 8.5, { fill: GREY });
      text(x, y + 37, r.detail, 8.5, { fill: GREY });
      chart({ x, y: y + 42, w, h: 82, own: r.score, ownLabel: label, small: true, hist: histogram(data.teams[k].values, { bins: 9 }) });
    });
  }

  // How to read it
  line([[L, 744], [R, 744]]);
  text(L, 757, 'In each chart, a bar’s height is how many competitors or teams scored there. The blue bar is the one with your score or your team’s.', 7.5, { fill: GREY });
  text(L, 768, `Team total = ${teamRule(s)}. ${data.byTiebreaker ? 'Equal Individual scores go by the tiebreaker.' : 'Equal scores share a place.'}`, 7.5, { fill: GREY });
  return ops;
}

// ---------------------------------------------------------------------------
// A plain ZIP of files that are already compressed.
// files: [{ name (ASCII), bytes: Uint8Array }] -> Uint8Array
// ---------------------------------------------------------------------------

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zip(files, when = new Date()) {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const entries = files.map((f) => ({ name: new TextEncoder().encode(f.name), bytes: f.bytes, crc: crc32(f.bytes) }));
  const size = entries.reduce((n, e) => n + 30 + 46 + 2 * e.name.length + e.bytes.length, 22);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let p = 0;
  const u16 = (v) => { view.setUint16(p, v, true); p += 2; };
  const u32 = (v) => { view.setUint32(p, v, true); p += 4; };
  const raw = (b) => { out.set(b, p); p += b.length; };
  const common = (e) => {
    u16(20); u16(0); u16(0); u16(time); u16(date);
    u32(e.crc); u32(e.bytes.length); u32(e.bytes.length);
    u16(e.name.length); u16(0);
  };
  for (const e of entries) {
    e.at = p;
    u32(0x04034b50); common(e); raw(e.name); raw(e.bytes);
  }
  const start = p;
  for (const e of entries) {
    u32(0x02014b50); u16(20); common(e);
    u16(0); u16(0); u16(0); u32(0); u32(e.at); raw(e.name);
  }
  const length = p - start;
  u32(0x06054b50); u16(0); u16(0); u16(entries.length); u16(entries.length); u32(length); u32(start); u16(0);
  return out;
}
