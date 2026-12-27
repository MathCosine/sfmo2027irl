// Pure logic: IDs, answer matching, every round's scoring, rankings, the
// roster import and CSV. No DOM, no network: everything here is unit tested,
// because a mistake here silently produces a wrong winner.

// ---------------------------------------------------------------------------
// Defaults (the database seeds the same values; Admin -> Settings edits them)
// ---------------------------------------------------------------------------

export const DEFAULT_SETTINGS = Object.freeze({
  contest_name: 'SFMO 2027',
  individual_problems: 20,
  guts_sets: 6,
  guts_per_set: 4,
  // Points for one correct answer in each guts set, set 1 first.
  guts_points: [1, 2, 3, 4, 5, 6],
  freeze_minutes: 10,
  freeze_mode: 'auto', // 'auto' | 'frozen' | 'live'
  md_problems: 15,
  md_start: 200,
  md_decay: 0.01, // points lost per second while the round clock runs
  md_rescue: 20,
  md_sabotage: 10,
  md_nuke: 100,
  md_salvage: 10,
  // A team's total: twice the sum of its members' Individual scores, plus Guts
  // and Mystery Dive (the rule in the competitor packet).
  w_individual: 2,
  w_guts: 1,
  w_mystery: 1,
  best_of: 4, // how many members' scores count; 4 is everyone
});

export function withDefaults(settings) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (s[k] === null || s[k] === undefined) s[k] = DEFAULT_SETTINGS[k];
  }
  const pts = Array.isArray(s.guts_points) ? s.guts_points.map(Number) : [];
  s.guts_points = Array.from({ length: s.guts_sets }, (_, i) =>
    Number.isFinite(pts[i]) ? pts[i] : i + 1,
  );
  return s;
}

// ---------------------------------------------------------------------------
// IDs: team "07", student "07A" (team number, then member letter)
// ---------------------------------------------------------------------------

export const MEMBER_LETTERS = ['A', 'B', 'C', 'D'];

/** "7", "07", " 07 " -> "07". Anything else -> null. */
export function normTeam(raw) {
  const s = String(raw ?? '').trim();
  if (!/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  if (n < 1) return null;
  return String(n).padStart(2, '0');
}

/** "07A", "7a", "07 a" -> { id: "07A", team: "07", member: "A" }. Else null. */
export function parseStudentId(raw) {
  const s = String(raw ?? '').replace(/\s+/g, '').toUpperCase();
  const m = /^(\d{1,3})([A-Z])$/.exec(s);
  if (!m) return null;
  const team = normTeam(m[1]);
  if (!team || !MEMBER_LETTERS.includes(m[2])) return null;
  return { id: team + m[2], team, member: m[2] };
}

export function teamSort(a, b) {
  return Number(a) - Number(b) || String(a).localeCompare(String(b));
}

/**
 * The in-person team numbers, typed or pasted: "2, 7, 11 15-18; 23".
 * Commas, spaces, semicolons and new lines separate numbers; a dash or "to"
 * marks a run. Returns { teams: ["02", "07", ...] in number order, bad: [...] }.
 */
export function parseTeamList(text, { maxRun = 300 } = {}) {
  const out = new Set();
  const bad = [];
  const src = String(text ?? '').replace(/\s*(?:-|\u2013|\u2014|\bto\b)\s*/gi, '-');
  for (const tok of src.split(/[\s,;]+/).filter(Boolean)) {
    const run = /^#?(\d{1,3})-#?(\d{1,3})$/.exec(tok);
    if (run) {
      const a = Number(run[1]);
      const b = Number(run[2]);
      if (a < 1 || b < a || b - a + 1 > maxRun) bad.push(tok);
      else for (let i = a; i <= b; i++) out.add(normTeam(String(i)));
      continue;
    }
    const t = normTeam(tok.replace(/^#/, ''));
    if (t) out.add(t);
    else bad.push(tok);
  }
  return { teams: [...out].sort(teamSort), bad };
}

/** ["02", "07", "11", "12", "13"] -> "02, 07, 11-13" (runs of three or more). */
export function compactTeamList(teams) {
  const nums = [...new Set((teams || []).map(Number))].filter((n) => n >= 1).sort((a, b) => a - b);
  const pad = (n) => String(n).padStart(2, '0');
  const parts = [];
  for (let i = 0; i < nums.length;) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    if (j - i >= 2) parts.push(`${pad(nums[i])}-${pad(nums[j])}`);
    else for (let k = i; k <= j; k++) parts.push(pad(nums[k]));
    i = j + 1;
  }
  return parts.join(', ');
}

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

/**
 * The form two answers are compared in. Graders copy what is on the sheet, so
 * this only forgives what is clearly the same answer written differently:
 * case, spaces, a leading "+", "$" signs, a unicode minus, leading zeros on a
 * whole number and trailing zeros after a decimal point. It deliberately does
 * NOT decide that 3/4 equals 0.75: list both in the key if both are accepted.
 *
 * supabase/schema.sql has norm_answer(), the same rules in SQL, for the public
 * guts board. tests/db.mjs checks the two agree on every case in the unit tests.
 */
export function normAnswer(raw) {
  let s = String(raw ?? '').toLowerCase();
  s = s.replace(/[\s$]+/g, '');
  s = s.replace(/[\u2212\u2013\u2014]/g, '-');
  s = s.replace(/^\+/, '');
  if (/^-?\d+$/.test(s)) {
    const neg = s.startsWith('-');
    let digits = s.replace(/^-/, '').replace(/^0+(?=\d)/, '');
    if (digits === '0') return '0';
    return (neg ? '-' : '') + digits;
  }
  if (/^-?\d*\.\d+$/.test(s)) {
    const neg = s.startsWith('-');
    let body = s.replace(/^-/, '');
    let [int, frac] = body.split('.');
    int = int.replace(/^0+(?=\d)/, '') || '0';
    frac = frac.replace(/0+$/, '');
    const out = frac ? `${int}.${frac}` : int;
    if (out === '0') return '0';
    return (neg ? '-' : '') + out;
  }
  return s;
}

/** A key cell may hold alternatives separated by "|". */
export function keyAlternatives(key) {
  if (key === null || key === undefined) return [];
  return String(key)
    .split('|')
    .map(normAnswer)
    .filter((a) => a !== '');
}

export function keyIsSet(key) {
  return keyAlternatives(key).length > 0;
}

/**
 * 'right' | 'wrong' | 'blank' | 'nokey'. A blank is the contestant's answer
 * and is never right; an unset key marks nothing right or wrong.
 */
export function markAnswer(given, key) {
  const g = normAnswer(given);
  if (g === '') return 'blank';
  const alts = keyAlternatives(key);
  if (!alts.length) return 'nokey';
  return alts.includes(g) ? 'right' : 'wrong';
}

/** Key rows -> { individual: [..], guts: [..], mystery: [..], tiebreaker: [answer] }, problem 1 first. */
export function indexKey(rows) {
  const out = { individual: [], guts: [], mystery: [], tiebreaker: [] };
  for (const r of rows || []) {
    if (!out[r.round]) continue;
    out[r.round][r.problem - 1] = r.answer ?? null;
  }
  return out;
}

export function keyGaps(keyList, count) {
  const gaps = [];
  for (let i = 0; i < count; i++) if (!keyIsSet(keyList[i])) gaps.push(i + 1);
  return gaps;
}

// ---------------------------------------------------------------------------
// Ranking: equal scores share a place, the next score down skips (1, 1, 3)
// ---------------------------------------------------------------------------

export function rankRows(rows, valueOf = (r) => r.score) {
  const sorted = [...rows];
  let place = 0;
  let prev;
  sorted.forEach((r, i) => {
    const v = valueOf(r);
    if (i === 0 || v !== prev) place = i + 1;
    r.place = place;
    prev = v;
  });
  return sorted;
}

export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * Scores are kept to the cent. The nudge keeps two teams that did equally well
 * on the same score: adding up in a different order can leave 255.435 as
 * 255.43499999999997, which would otherwise round the other way.
 */
export const round2 = (x) => Math.round(x * 100 + 1e-6) / 100;

// ---------------------------------------------------------------------------
// Individual round
// ---------------------------------------------------------------------------

export function gradeSheet(answers, keyList, count) {
  const marks = [];
  let score = 0;
  for (let i = 0; i < count; i++) {
    const m = markAnswer(answers?.[i], keyList?.[i]);
    marks.push(m);
    if (m === 'right') score++;
  }
  return { score, marks };
}

// The Individual sheet ends with a tiebreaker: estimate a number. Among equal
// scores the closest estimate, over or under, places higher. Estimates are held
// as whole counts of 10^-ESTIMATE_DP, so equally close ones compare as equal.
const ESTIMATE_DP = 30;

/** "1,250", " $1250 " or "-3.5" as an exact BigInt; null if it is not a plain number. */
export function parseEstimate(raw) {
  let s = normAnswer(raw);
  if (/^-?\d{1,3}(,\d{3})+(\.\d*)?$/.test(s)) s = normAnswer(s.replace(/,/g, ''));
  const m = /^(-?)(\d+)\.?(\d*)$/.exec(s);
  if (!m) return null;
  const n = BigInt(m[2] + m[3].padEnd(ESTIMATE_DP, '0').slice(0, ESTIMATE_DP));
  return m[1] ? -n : n;
}

/** How far an estimate is from the answer, exactly; null if either is missing. */
export function estimateOff(estimate, answer) {
  const a = parseEstimate(estimate);
  const b = parseEstimate(answer);
  if (a === null || b === null) return null;
  return a > b ? a - b : b - a;
}

/** The distance in ordinary digits: "1250" or "0.1"; '' for none. */
export function formatOff(off) {
  if (off === null || off === undefined) return '';
  const digits = String(off).padStart(ESTIMATE_DP + 1, '0');
  const frac = digits.slice(-ESTIMATE_DP).replace(/0+$/, '');
  return digits.slice(0, -ESTIMATE_DP) + (frac ? `.${frac}` : '');
}

/** Closest first; no readable estimate last. */
function compareOff(a, b) {
  if (a === null || b === null) return (a === null) - (b === null);
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Every entered sheet, scored and ranked: by score, then by the tiebreaker once
 * its answer is in the key. Still equal after that means a shared place.
 * Disqualified students (or students on a disqualified team) are listed but not
 * ranked.
 *
 * tiedWith: how many others share the place. byTiebreaker: others had the same
 * score, and the tiebreaker put them in a different place.
 */
export function individualStandings({ sheets, students, teams, key, settings }) {
  const s = withDefaults(settings);
  const studentById = new Map((students || []).map((x) => [x.id, x]));
  const teamById = new Map((teams || []).map((t) => [t.team, t]));
  const answer = key.tiebreaker?.[0];
  const rows = (sheets || []).map((sh) => {
    const st = studentById.get(sh.id);
    const tm = teamById.get(sh.team);
    const { score, marks } = gradeSheet(sh.answers, key.individual, s.individual_problems);
    return {
      id: sh.id,
      team: sh.team,
      name: st?.name || sh.name || '',
      teamName: tm?.name || '',
      score,
      marks,
      estimate: sh.tiebreaker || '',
      off: estimateOff(sh.tiebreaker, answer),
      tiedWith: 0,
      byTiebreaker: false,
      dq: Boolean(st?.dq || tm?.dq),
      onRoster: Boolean(st),
      entered_by: sh.entered_by || '',
    };
  });
  const ranked = rankRows(
    rows.filter((r) => !r.dq).sort((a, b) => b.score - a.score || compareOff(a.off, b.off) || a.id.localeCompare(b.id)),
    (r) => `${r.score}/${r.off}`,
  );
  const sameScore = countBy(ranked, (r) => r.score);
  const samePlace = countBy(ranked, (r) => r.place);
  for (const r of ranked) {
    r.tiedWith = samePlace.get(r.place) - 1;
    r.byTiebreaker = sameScore.get(r.score) > samePlace.get(r.place);
  }
  const dq = rows.filter((r) => r.dq).sort((a, b) => a.id.localeCompare(b.id));
  dq.forEach((r) => (r.place = null));
  return [...ranked, ...dq];
}

/** What stands between the entered papers and settled Individual places. */
export function tieNotes(individualRows, answer) {
  const ranked = individualRows.filter((r) => !r.dq);
  const same = countBy(ranked, (r) => r.score);
  const equal = ranked.filter((r) => same.get(r.score) > 1);
  if (!equal.length) return [];
  if (parseEstimate(answer) === null) return ['No tiebreaker answer in the key yet, so equal Individual scores share a place.'];
  const none = equal.filter((r) => r.off === null).map((r) => r.id);
  if (!none.length) return [];
  const list = none.length > 12 ? `${none.slice(0, 12).join(', ')} and ${none.length - 12} more` : none.join(', ');
  return [`Same score as someone else, but no tiebreaker estimate: ${list}. They place below those who gave one, so check their papers.`];
}

function countBy(rows, valueOf) {
  const n = new Map();
  for (const r of rows) n.set(valueOf(r), (n.get(valueOf(r)) || 0) + 1);
  return n;
}

/** Per team: the sum of its best `best_of` members (disqualified members excluded). */
export function teamIndividualScores(individualRows, settings) {
  const s = withDefaults(settings);
  const byTeam = new Map();
  for (const r of individualRows) {
    if (r.dq) continue;
    if (!byTeam.has(r.team)) byTeam.set(r.team, []);
    byTeam.get(r.team).push(r);
  }
  const out = new Map();
  for (const [team, rows] of byTeam) {
    const best = [...rows].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, s.best_of);
    out.set(team, { score: best.reduce((t, r) => t + r.score, 0), counted: best.map((r) => r.id) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Guts round
// ---------------------------------------------------------------------------

export function gutsProblemNumber(setNo, i, settings) {
  return (setNo - 1) * withDefaults(settings).guts_per_set + i + 1;
}

export function gutsMaxPoints(settings) {
  const s = withDefaults(settings);
  return s.guts_points.reduce((t, p) => t + p * s.guts_per_set, 0);
}

export function gradeGutsSet(answers, setNo, keyList, settings) {
  const s = withDefaults(settings);
  const pts = s.guts_points[setNo - 1] ?? 0;
  const marks = [];
  let points = 0;
  let correct = 0;
  for (let i = 0; i < s.guts_per_set; i++) {
    const m = markAnswer(answers?.[i], keyList?.[gutsProblemNumber(setNo, i, s) - 1]);
    marks.push(m);
    if (m === 'right') {
      correct++;
      points += pts;
    }
  }
  return { points, correct, marks };
}

export function gutsStandings({ teams, gutsSets, key, settings }) {
  const s = withDefaults(settings);
  const rowsByTeam = new Map();
  const ensure = (team) => {
    if (!rowsByTeam.has(team)) {
      const t = (teams || []).find((x) => x.team === team);
      rowsByTeam.set(team, {
        team,
        name: t?.name || '',
        dq: Boolean(t?.dq),
        score: 0,
        solved: 0,
        sets: Array(s.guts_sets).fill(false),
      });
    }
    return rowsByTeam.get(team);
  };
  for (const t of teams || []) ensure(t.team);
  for (const g of gutsSets || []) {
    if (g.set_no < 1 || g.set_no > s.guts_sets) continue;
    const row = ensure(g.team);
    const r = gradeGutsSet(g.answers, g.set_no, key.guts, s);
    row.score += r.points;
    row.solved += r.correct;
    row.sets[g.set_no - 1] = true;
  }
  for (const row of rowsByTeam.values()) row.score = round2(row.score);
  const all = [...rowsByTeam.values()];
  const ranked = rankRows(all.filter((r) => !r.dq).sort((a, b) => b.score - a.score || teamSort(a.team, b.team)));
  const dq = all.filter((r) => r.dq).sort((a, b) => teamSort(a.team, b.team));
  dq.forEach((r) => (r.place = null));
  return [...ranked, ...dq];
}

// ---------------------------------------------------------------------------
// Clocks: elapsed time is the source of truth and only moves forward.
// clock = { duration_s, running, started_at (ISO|null), elapsed_before }
// ---------------------------------------------------------------------------

export function clockElapsed(clock, nowMs = Date.now()) {
  if (!clock) return 0;
  const dur = Number(clock.duration_s) || 0;
  let e = Number(clock.elapsed_before) || 0;
  if (clock.running && clock.started_at) e += Math.max(0, (nowMs - Date.parse(clock.started_at)) / 1000);
  return Math.min(dur, Math.max(0, e));
}

export function clockRemaining(clock, nowMs = Date.now()) {
  if (!clock) return 0;
  return Math.max(0, (Number(clock.duration_s) || 0) - clockElapsed(clock, nowMs));
}

export function clockPhase(clock, nowMs = Date.now()) {
  if (!clock) return 'idle';
  const e = clockElapsed(clock, nowMs);
  if (e >= Number(clock.duration_s)) return 'over';
  if (clock.running) return 'running';
  return e > 0 ? 'paused' : 'idle';
}

export function formatClock(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? `${h}:` : '') + `${mm}:${String(sec).padStart(2, '0')}`;
}

/** Whether the public guts board should be showing its frozen snapshot. */
export function gutsShouldFreeze(clock, settings, nowMs = Date.now()) {
  const s = withDefaults(settings);
  if (s.freeze_mode === 'frozen') return true;
  if (s.freeze_mode === 'live') return false;
  if (!clock) return false;
  const e = clockElapsed(clock, nowMs);
  return e > 0 && clockRemaining(clock, nowMs) <= s.freeze_minutes * 60;
}

// ---------------------------------------------------------------------------
// Mystery Dive
//
// Every sub starts at md_start and sinks md_decay points a second while the
// round clock runs. Each event carries the round-clock second it happened at
// (stamped by the server). Replaying the log in order gives every score at
// any moment:
//   rescue    the solving team +md_rescue          (not while at Rock Bottom)
//   sabotage  the target team  -md_sabotage        (the solver is unchanged)
//   wrong     nothing; kept so the proctor log is complete
// Staff events treat every team the same:
//   supply    every sub still afloat +amount
//   salvage   every sub at Rock Bottom comes back up at amount (md_salvage);
//             with a target, only that team (older logs)
//   calm      for duration_s, no sub sinks
//   double    for duration_s, a rescue is worth amount times as much (2)
//   quiet     for duration_s, sabotage does nothing (the desk refuses it)
//   nuke      the target team -md_nuke (older logs; no longer offered)
// A sub that reaches 0 hits Rock Bottom: it stays at 0, can still sabotage,
// never gains again (a salvage aside), and scores 0 for the round.
// ---------------------------------------------------------------------------

export const MYSTERY_KINDS = ['rescue', 'sabotage', 'wrong', 'supply', 'salvage', 'calm', 'double', 'quiet', 'nuke'];
export const STAFF_EVENTS = ['supply', 'salvage', 'calm', 'double', 'quiet'];
export const WINDOW_EVENTS = ['calm', 'double', 'quiet'];
/** What each staff event does unless the admin changes it when starting it. */
export const STAFF_DEFAULTS = {
  supply: { amount: 15 },
  salvage: { amount: null }, // md_salvage
  calm: { duration_s: 120 },
  double: { amount: 2, duration_s: 180 },
  quiet: { duration_s: 120 },
};

/** The team whose score an event changes, or null (null also for all-team events). */
export function eventTarget(ev) {
  if (ev.kind === 'rescue') return ev.team;
  if (ev.kind === 'sabotage' || ev.kind === 'nuke' || ev.kind === 'salvage') return ev.target || null;
  return null;
}

export function sortEvents(events) {
  return [...(events || [])]
    .filter((e) => !e.undone)
    .sort((a, b) => Number(a.elapsed_s) - Number(b.elapsed_s) || Number(a.id) - Number(b.id));
}

/** Timed staff events as [start, end) windows of round time, up to `limit`. */
export function mysteryWindows(events, limit = Infinity) {
  const out = [];
  for (const ev of sortEvents(events)) {
    if (!WINDOW_EVENTS.includes(ev.kind)) continue;
    const start = Number(ev.elapsed_s);
    if (start > limit) break;
    const dur = Number(ev.duration_s) || 0;
    if (dur <= 0) continue;
    out.push({ id: ev.id, kind: ev.kind, start, end: start + dur, amount: ev.amount == null ? null : Number(ev.amount) });
  }
  return out;
}

/** The timed staff events running at round second `at`. */
export function activeWindows(events, at) {
  return mysteryWindows(events, at).filter((w) => w.start <= at && at < w.end);
}

function mergeWindows(list) {
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const out = [];
  for (const w of sorted) {
    const last = out[out.length - 1];
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else out.push({ start: w.start, end: w.end });
  }
  return out;
}

/**
 * Replays the log up to `atElapsed` seconds of round time.
 * Returns Map team -> { score, sunk, sunkAt, solved: Set<problem>, rescues,
 * sabotagesMade, sabotagesTaken, hits }.
 */
export function mysteryReplay({ teams, events, settings, atElapsed }) {
  const s = withDefaults(settings);
  const decay = Number(s.md_decay);
  const limit = Number(atElapsed);
  const windows = mysteryWindows(events, limit);
  const calm = mergeWindows(windows.filter((w) => w.kind === 'calm'));
  const inWindow = (kind, at) => windows.filter((w) => w.kind === kind && w.start <= at && at < w.end);

  // Seconds of sinking between a and b: the time not covered by calm water.
  const sinkSeconds = (a, b) => {
    let covered = 0;
    for (const w of calm) covered += Math.max(0, Math.min(b, w.end) - Math.max(a, w.start));
    return b - a - covered;
  };
  // The round second at which `need` seconds of sinking have passed since a.
  const afterSinking = (a, need) => {
    let t = a;
    for (const w of calm) {
      if (w.end <= t) continue;
      if (w.start > t) {
        if (need <= w.start - t) return t + need;
        need -= w.start - t;
      }
      t = Math.max(t, w.end);
    }
    return t + need;
  };

  const state = new Map();
  const ensure = (team) => {
    if (!state.has(team)) {
      state.set(team, {
        score: Number(s.md_start), t: 0, sunk: false, sunkAt: null, solved: new Set(),
        rescues: 0, sabotagesMade: 0, sabotagesTaken: 0, hits: 0,
      });
    }
    return state.get(team);
  };
  for (const t of teams || []) ensure(t.team ?? t);

  const advance = (st, to) => {
    if (to <= st.t) return;
    if (!st.sunk && decay > 0) {
      const next = st.score - decay * sinkSeconds(st.t, to);
      if (next <= 0) {
        st.sunkAt = afterSinking(st.t, st.score / decay);
        st.score = 0;
        st.sunk = true;
      } else st.score = next;
    }
    st.t = to;
  };
  const hit = (st, amount, at) => {
    if (st.sunk) return;
    st.score -= amount;
    st.hits++;
    if (st.score <= 0) {
      st.score = 0;
      st.sunk = true;
      st.sunkAt = at;
    }
  };
  const raise = (st, to, at) => {
    st.score = to;
    st.sunk = to <= 0;
    st.sunkAt = st.sunk ? at : null;
  };

  for (const ev of sortEvents(events)) {
    const at = Number(ev.elapsed_s);
    if (at > limit) break;
    const solver = ev.team ? ensure(ev.team) : null;
    const tgtId = eventTarget(ev);
    const target = tgtId ? ensure(tgtId) : null;
    for (const st of state.values()) advance(st, at);
    if ((ev.kind === 'rescue' || ev.kind === 'sabotage') && solver && ev.problem) solver.solved.add(Number(ev.problem));
    if (ev.kind === 'rescue' && solver) {
      solver.rescues++;
      const times = Math.max(1, ...inWindow('double', at).map((w) => w.amount ?? 2));
      if (!solver.sunk) solver.score += Number(s.md_rescue) * times;
    } else if (ev.kind === 'sabotage' && target) {
      if (inWindow('quiet', at).length) continue; // switched off; the desk refuses these
      if (solver) solver.sabotagesMade++;
      target.sabotagesTaken++;
      hit(target, Number(s.md_sabotage), at);
    } else if (ev.kind === 'nuke' && target) {
      hit(target, Number(s.md_nuke), at);
    } else if (ev.kind === 'salvage') {
      const to = ev.amount == null ? Number(s.md_salvage) : Number(ev.amount);
      if (target) raise(target, to, at);
      else for (const st of state.values()) if (st.sunk) raise(st, to, at);
    } else if (ev.kind === 'supply') {
      const add = ev.amount == null ? STAFF_DEFAULTS.supply.amount : Number(ev.amount);
      for (const st of state.values()) if (!st.sunk) st.score += add;
    }
  }
  for (const st of state.values()) advance(st, limit);
  for (const st of state.values()) st.score = Math.max(0, st.score);
  return state;
}

/** Ranked Mystery Dive results at a moment. Rock Bottom scores 0. */
export function mysteryStandings({ teams, events, settings, atElapsed }) {
  const replay = mysteryReplay({ teams, events, settings, atElapsed });
  const teamById = new Map((teams || []).map((t) => [t.team, t]));
  const rows = [...replay.entries()].map(([team, st]) => ({
    team,
    name: teamById.get(team)?.name || '',
    dq: Boolean(teamById.get(team)?.dq),
    live: st.score,
    score: st.sunk ? 0 : round2(st.score),
    sunk: st.sunk,
    sunkAt: st.sunkAt,
    solved: st.solved.size,
    rescues: st.rescues,
    sabotagesMade: st.sabotagesMade,
    sabotagesTaken: st.sabotagesTaken,
  }));
  const ranked = rankRows(rows.filter((r) => !r.dq).sort((a, b) => b.score - a.score || teamSort(a.team, b.team)));
  const dq = rows.filter((r) => r.dq).sort((a, b) => teamSort(a.team, b.team));
  dq.forEach((r) => (r.place = null));
  return [...ranked, ...dq];
}

/**
 * What a proctor may do for `team` on `problem` with `answer`, before saving.
 * { ok, reason, mark, sunk, alreadySolved }
 */
export function mysteryCheck({ team, problem, answer, key, events, settings, atElapsed, teams }) {
  const s = withDefaults(settings);
  const p = Number(problem);
  if (!Number.isInteger(p) || p < 1 || p > s.md_problems) return { ok: false, reason: `Problem must be 1 to ${s.md_problems}.` };
  const replay = mysteryReplay({ teams, events, settings: s, atElapsed });
  const st = replay.get(team);
  const alreadySolved = Boolean(st?.solved.has(p));
  const mark = markAnswer(answer, key.mystery?.[p - 1]);
  if (mark === 'nokey') return { ok: false, mark, reason: `Problem ${p} has no answer in the key yet. Ask an admin.` };
  if (mark === 'blank') return { ok: false, mark, reason: 'Type the answer the team wrote.' };
  return { ok: true, mark, sunk: Boolean(st?.sunk), alreadySolved, score: st ? st.score : s.md_start };
}

// ---------------------------------------------------------------------------
// Combined team score
// ---------------------------------------------------------------------------

/** "2 × the sum of the members’ Individual scores + Guts + Mystery Dive" */
export function teamRule(settings) {
  const s = withDefaults(settings);
  const individual = s.best_of >= MEMBER_LETTERS.length
    ? 'the sum of the members’ Individual scores'
    : s.best_of === 1 ? 'the best Individual score' : `the sum of the best ${s.best_of} Individual scores`;
  return [[s.w_individual, individual], [s.w_guts, 'Guts'], [s.w_mystery, 'Mystery Dive']]
    .filter(([w]) => Number(w) !== 0)
    .map(([w, name]) => (Number(w) === 1 ? name : `${round2(Number(w))} × ${name}`))
    .join(' + ') || '0';
}

export function combinedStandings({ teams, individualRows, gutsRows, mysteryRows, settings }) {
  const s = withDefaults(settings);
  const ind = teamIndividualScores(individualRows, s);
  const guts = new Map(gutsRows.map((r) => [r.team, r.score]));
  const md = new Map(mysteryRows.map((r) => [r.team, r.score]));
  const ids = new Set([...(teams || []).map((t) => t.team), ...ind.keys(), ...guts.keys(), ...md.keys()]);
  const teamById = new Map((teams || []).map((t) => [t.team, t]));
  const rows = [...ids].map((team) => {
    const i = ind.get(team)?.score ?? 0;
    const g = guts.get(team) ?? 0;
    const m = md.get(team) ?? 0;
    return {
      team,
      name: teamById.get(team)?.name || '',
      dq: Boolean(teamById.get(team)?.dq),
      individual: i,
      counted: ind.get(team)?.counted || [],
      guts: g,
      mystery: m,
      score: round2(i * s.w_individual + g * s.w_guts + m * s.w_mystery),
    };
  });
  const ranked = rankRows(rows.filter((r) => !r.dq).sort((a, b) => b.score - a.score || teamSort(a.team, b.team)));
  const dq = rows.filter((r) => r.dq).sort((a, b) => teamSort(a.team, b.team));
  dq.forEach((r) => (r.place = null));
  return [...ranked, ...dq];
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** RFC 4180-ish: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQ = false;
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const delim = !src.includes(',') && src.includes('\t') ? '\t' : null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQ = false;
      } else field += c;
    } else if (c === '"' && field === '') inQ = true;
    else if (c === (delim || ',') || (!delim && c === '\t')) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((f) => f.trim())).filter((r) => r.some((f) => f !== ''));
}

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Roster import
//
// Takes, pasted or uploaded:
//  - the registration site's Staff export (header row with competitor_id,
//    team_code, team_name, full_name, division, status). Online teams and
//    cancelled teams are left out, since this portal is in-person only.
//  - or simple lines: "07A, Jane Doe" for a student, "07, Kelp Forest" for a team.
// Returns { students, teams, skipped: [{ line, reason }], left: { online, cancelled } }.
// ---------------------------------------------------------------------------

export function parseRoster(text) {
  const rows = parseCsv(text);
  const students = new Map();
  const teams = new Map();
  const skipped = [];
  const left = { online: 0, cancelled: 0 };
  if (!rows.length) return { students: [], teams: [], skipped, left };

  const header = rows[0].map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  const col = (name) => header.indexOf(name);
  if (col('competitor_id') >= 0 || col('team_code') >= 0) {
    const ci = {
      id: col('competitor_id'),
      team: col('team_code'),
      teamName: col('team_name'),
      name: col('full_name'),
      division: col('division'),
      status: col('status'),
    };
    rows.slice(1).forEach((r, n) => {
      const line = n + 2;
      const division = (r[ci.division] || '').toLowerCase();
      const status = (r[ci.status] || '').toLowerCase();
      if (division.includes('online')) {
        left.online++;
        return;
      }
      if (status === 'cancelled') {
        left.cancelled++;
        return;
      }
      const team = normTeam(r[ci.team]);
      if (!team) {
        skipped.push({ line, reason: `no team number ("${r[ci.team] || ''}")` });
        return;
      }
      if (!teams.has(team) || (r[ci.teamName] && !teams.get(team).name)) {
        teams.set(team, { team, name: r[ci.teamName] || teams.get(team)?.name || '' });
      }
      const rawId = r[ci.id] || '';
      if (!rawId) return; // a team with no members yet
      const sid = parseStudentId(rawId);
      if (!sid) {
        skipped.push({ line, reason: `unreadable ID "${rawId}"` });
        return;
      }
      if (sid.team !== team) {
        skipped.push({ line, reason: `${sid.id} is listed under team ${team}` });
        return;
      }
      students.set(sid.id, { id: sid.id, team, name: r[ci.name] || '' });
    });
  } else {
    rows.forEach((r, n) => {
      const line = n + 1;
      const first = r[0] || '';
      const rest = r.slice(1).filter(Boolean).join(' ').trim();
      const sid = parseStudentId(first);
      if (sid) {
        students.set(sid.id, { id: sid.id, team: sid.team, name: rest });
        if (!teams.has(sid.team)) teams.set(sid.team, { team: sid.team, name: '' });
        return;
      }
      const team = normTeam(first);
      if (team) {
        teams.set(team, { team, name: rest });
        return;
      }
      if (n === 0) return; // a header row
      skipped.push({ line, reason: `no ID or team number in "${r.join(', ').slice(0, 40)}"` });
    });
  }
  return {
    students: [...students.values()].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })),
    teams: [...teams.values()].sort((a, b) => teamSort(a.team, b.team)),
    skipped,
    left,
  };
}

/**
 * The sign-in name for a person: "Thomas Ni" -> "thomas.ni". Accents are
 * dropped and anything that is not a letter or digit becomes a dot, so the
 * name can be typed however the person likes to write it.
 */
export function loginFor(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
}

/** Names typed at sign-in are remembered per laptop; this keeps the list tidy. */
export function rememberName(list, name, max = 8) {
  const n = String(name || '').trim().replace(/\s+/g, ' ');
  if (!n) return list || [];
  return [n, ...(list || []).filter((x) => x.toLowerCase() !== n.toLowerCase())].slice(0, max);
}
