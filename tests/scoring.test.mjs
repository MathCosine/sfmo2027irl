import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  normTeam, parseStudentId, parseTeamList, compactTeamList, normAnswer, markAnswer, keyAlternatives, indexKey, keyGaps,
  rankRows, ordinal, gradeSheet, individualStandings, teamIndividualScores, parseEstimate, estimateOff, formatOff, tieNotes, teamRule,
  gutsProblemNumber, gutsMaxPoints, gradeGutsSet, gutsStandings,
  clockElapsed, clockRemaining, clockPhase, formatClock, gutsShouldFreeze,
  mysteryReplay, mysteryStandings, mysteryCheck, combinedStandings, activeWindows, STAFF_EVENTS,
  parseCsv, toCsv, parseRoster, rememberName, loginFor, withDefaults, DEFAULT_SETTINGS,
} from '../assets/scoring.js';

import { NORM_CASES } from './cases.mjs';

test('normAnswer forgives formatting, not mathematics', () => {
  for (const [input, out] of NORM_CASES) assert.equal(normAnswer(input), out, JSON.stringify(input));
  assert.notEqual(normAnswer('3/4'), normAnswer('0.75'));
  assert.equal(normAnswer(null), '');
});

test('markAnswer: blank, unkeyed, right, wrong, alternatives', () => {
  assert.equal(markAnswer('', '5'), 'blank');
  assert.equal(markAnswer('5', null), 'nokey');
  assert.equal(markAnswer('5', ''), 'nokey');
  assert.equal(markAnswer('05', '5'), 'right');
  assert.equal(markAnswer('0', '0'), 'right', 'zero is a real answer');
  assert.equal(markAnswer('6', '5'), 'wrong');
  assert.equal(markAnswer('0.75', '3/4 | 0.75'), 'right');
  assert.deepEqual(keyAlternatives('3/4|0.75| '), ['3/4', '0.75']);
});

test('IDs: teams and students', () => {
  assert.equal(normTeam('7'), '07');
  assert.equal(normTeam(' 07 '), '07');
  assert.equal(normTeam('112'), '112');
  assert.equal(normTeam('0'), null);
  assert.equal(normTeam('7A'), null);
  assert.deepEqual(parseStudentId('7a'), { id: '07A', team: '07', member: 'A' });
  assert.deepEqual(parseStudentId(' 12 d '), { id: '12D', team: '12', member: 'D' });
  assert.equal(parseStudentId('07E'), null);
  assert.equal(parseStudentId('A011'), null);
  assert.equal(parseStudentId('07'), null);
});

test('indexKey and keyGaps', () => {
  const k = indexKey([
    { round: 'individual', problem: 2, answer: '5' },
    { round: 'guts', problem: 1, answer: '7' },
    { round: 'mystery', problem: 3, answer: '' },
    { round: 'bogus', problem: 1, answer: '1' },
  ]);
  assert.equal(k.individual[1], '5');
  assert.equal(k.guts[0], '7');
  assert.deepEqual(keyGaps(k.individual, 3), [1, 3]);
  assert.deepEqual(keyGaps(k.mystery, 3), [1, 2, 3]);
});

test('ranking shares places on ties', () => {
  const rows = rankRows([{ score: 20 }, { score: 20 }, { score: 18 }, { score: 17 }, { score: 17 }, { score: 3 }]);
  assert.deepEqual(rows.map((r) => r.place), [1, 1, 3, 4, 4, 6]);
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal),
    ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st']);
});

const key20 = Array.from({ length: 20 }, (_, i) => String(i + 1));

test('gradeSheet counts right answers only', () => {
  const answers = key20.slice();
  answers[0] = '';
  answers[1] = '99';
  const r = gradeSheet(answers, key20, 20);
  assert.equal(r.score, 18);
  assert.equal(r.marks[0], 'blank');
  assert.equal(r.marks[1], 'wrong');
  assert.equal(gradeSheet([], key20, 20).score, 0);
  assert.equal(gradeSheet(key20, [], 20).score, 0, 'no key, no points');
});

test('individual standings, and what counts for a team', () => {
  const key = { individual: key20, guts: [], mystery: [] };
  const sheet = (id, n) => ({ id, team: id.slice(0, 2), answers: key20.map((a, i) => (i < n ? a : '')) });
  const sheets = [sheet('01A', 20), sheet('01B', 5), sheet('01C', 15), sheet('01D', 18), sheet('02A', 20), sheet('02B', 1)];
  const students = [{ id: '01A', name: 'Ada' }, { id: '02B', name: 'Bo', dq: true }];
  const rows = individualStandings({ sheets, students, teams: [], key, settings: {} });
  assert.deepEqual(rows.map((r) => [r.id, r.place]),
    [['01A', 1], ['02A', 1], ['01D', 3], ['01C', 4], ['01B', 5], ['02B', null]]);
  assert.equal(rows[0].name, 'Ada');
  assert.equal(rows.find((r) => r.id === '02A').onRoster, false);
  const teams = teamIndividualScores(rows, {});
  assert.deepEqual(teams.get('01'), { score: 58, counted: ['01A', '01D', '01C', '01B'] }, 'every member counts');
  assert.deepEqual(teamIndividualScores(rows, { best_of: 3 }).get('01'), { score: 53, counted: ['01A', '01D', '01C'] });
  assert.deepEqual(teams.get('02'), { score: 20, counted: ['02A'] }, 'a disqualified member never counts');
  const dqTeam = individualStandings({ sheets, students: [], teams: [{ team: '01', dq: true }], key, settings: {} });
  assert.ok(dqTeam.filter((r) => r.team === '01').every((r) => r.dq && r.place === null));
});

test('estimates: read exactly, or not at all', () => {
  for (const [a, b] of [['1,250', '1250'], [' $1 250 ', '1250'], ['+01250.0', '1250'], ['1,234,567.50', '1234567.5'], ['.5', '0.5'], ['\u22123', '-3'], ['12.', '12']]) {
    assert.equal(parseEstimate(a), parseEstimate(b), a);
    assert.notEqual(parseEstimate(a), null, a);
  }
  for (const bad of ['', null, undefined, 'abc', '1,25', '12,3456', '3/4', '2^10', '1e6', '1.2.3', '5|6', '-', '.', 'about 40']) assert.equal(parseEstimate(bad), null, String(bad));
  assert.equal(formatOff(estimateOff('1,000', '1250')), '250');
  assert.equal(formatOff(estimateOff('1500', '1250')), '250');
  assert.equal(formatOff(estimateOff('-5', '1234567')), '1234572');
  assert.equal(formatOff(estimateOff('99.9', '100')), '0.1');
  assert.equal(estimateOff('99.9', '100'), estimateOff('100.1', '100'), 'equally close is equal, decimals included');
  assert.notEqual(estimateOff('9007199254740993', '0'), estimateOff('9007199254740992', '0'), 'big numbers stay exact');
  assert.equal(estimateOff('', '5'), null);
  assert.equal(estimateOff('5', ''), null);
  assert.equal(formatOff(null), '');
});

test('the tiebreaker orders equal Individual scores, and nothing else', () => {
  const sheet = (id, n, tiebreaker) => ({ id, team: id.slice(0, 2), tiebreaker, answers: key20.map((a, i) => (i < n ? a : '')) });
  const sheets = [
    sheet('01A', 15, '1000'), sheet('01B', 15, ''), sheet('01C', 15, '1240'), sheet('01D', 15, 'lots'),
    sheet('02A', 15, '1,260'), sheet('02B', 15, '9999'), sheet('02C', 16, ''), sheet('02D', 3, '1250'), sheet('03A', 15, '1250'),
  ];
  const students = [{ id: '03A', dq: true }];
  const run = (answer) => individualStandings({ sheets, students, teams: [], key: { individual: key20, tiebreaker: [answer] }, settings: {} });
  const rows = run('1250');
  assert.deepEqual(rows.map((r) => [r.id, r.place, r.tiedWith, r.byTiebreaker]), [
    ['02C', 1, 0, false], // a higher score wins without an estimate
    ['01C', 2, 1, true], ['02A', 2, 1, true], // 10 under and 10 over are equally close
    ['01A', 4, 0, true], ['02B', 5, 0, true],
    ['01B', 6, 1, true], ['01D', 6, 1, true], // blank or unreadable: after everyone who gave one
    ['02D', 8, 0, false], // an exact estimate adds no points
    ['03A', null, 0, false],
  ]);
  assert.deepEqual(tieNotes(rows, '1250'), ['Same score as someone else, but no tiebreaker estimate: 01B, 01D. They place below those who gave one, so check their papers.']);
  // Until the answer is in the key, equal scores share a place.
  const before = run(null);
  assert.deepEqual(before.slice(0, 8).map((r) => r.place), [1, 2, 2, 2, 2, 2, 2, 8]);
  assert.ok(before.every((r) => !r.byTiebreaker));
  assert.deepEqual(tieNotes(before, null), ['No tiebreaker answer in the key yet, so equal Individual scores share a place.']);
  assert.deepEqual(tieNotes(rows.filter((r) => ['02C', '02D'].includes(r.id)), null), [], 'no ties, nothing to say');
  // Team scores do not move.
  assert.deepEqual([...teamIndividualScores(rows, {})].map(([t, x]) => [t, x.score]).sort(), [...teamIndividualScores(before, {})].map(([t, x]) => [t, x.score]).sort());
});

test('guts: problem numbers, points and standings', () => {
  const s = withDefaults({});
  assert.equal(s.guts_sets, 6);
  assert.equal(gutsProblemNumber(1, 0, s), 1);
  assert.equal(gutsProblemNumber(6, 3, s), 24);
  assert.equal(gutsMaxPoints(s), 4 * (1 + 2 + 3 + 4 + 5 + 6));
  const gk = Array.from({ length: 24 }, (_, i) => String(100 + i));
  const r = gradeGutsSet(['112', '113', 'x', ''], 4, gk, s);
  assert.deepEqual(r, { points: 8, correct: 2, marks: ['right', 'right', 'wrong', 'blank'] });
  const rows = gutsStandings({
    teams: [{ team: '01', name: 'Kelp' }, { team: '02' }, { team: '03', dq: true }],
    gutsSets: [
      { team: '01', set_no: 1, answers: ['100', '101', '102', '103'] },
      { team: '01', set_no: 2, answers: ['', '', '', ''] },
      { team: '02', set_no: 1, answers: ['100', '0', '0', '0'] },
      { team: '03', set_no: 6, answers: ['120', '121', '122', '123'] },
      { team: '04', set_no: 9, answers: ['1', '1', '1', '1'] },
    ],
    key: { guts: gk }, settings: s,
  });
  const t1 = rows.find((x) => x.team === '01');
  assert.equal(t1.score, 4);
  assert.deepEqual(t1.sets, [true, true, false, false, false, false], 'an all-blank set is still handed in');
  assert.equal(rows.find((x) => x.team === '03').place, null);
  assert.equal(rows[0].team, '01');
  assert.equal(rows.find((x) => x.team === '04'), undefined, 'a set number out of range is ignored');
  // Changed point values re-score everything.
  const s2 = withDefaults({ guts_points: [10, 2, 3, 4, 5, 6] });
  assert.equal(gutsStandings({ teams: [], gutsSets: [{ team: '01', set_no: 1, answers: ['100', '', '', ''] }], key: { guts: gk }, settings: s2 })[0].score, 10);
});

test('withDefaults pads guts points to the set count', () => {
  assert.deepEqual(withDefaults({ guts_sets: 7, guts_points: [5] }).guts_points, [5, 2, 3, 4, 5, 6, 7]);
  assert.equal(withDefaults({ md_start: null }).md_start, DEFAULT_SETTINGS.md_start);
});

test('clocks', () => {
  const t0 = Date.parse('2027-01-16T20:00:00Z');
  const running = { duration_s: 3600, running: true, started_at: new Date(t0).toISOString(), elapsed_before: 100 };
  assert.equal(clockElapsed(running, t0 + 60000), 160);
  assert.equal(clockRemaining(running, t0 + 60000), 3440);
  assert.equal(clockElapsed(running, t0 + 99e6), 3600, 'never past the end');
  assert.equal(clockPhase(running, t0), 'running');
  assert.equal(clockPhase(running, t0 + 99e6), 'over');
  assert.equal(clockPhase({ duration_s: 60, running: false, elapsed_before: 0 }), 'idle');
  assert.equal(clockPhase({ duration_s: 60, running: false, elapsed_before: 5 }), 'paused');
  assert.equal(clockElapsed(null), 0);
  assert.equal(formatClock(3599.2), '1:00:00');
  assert.equal(formatClock(61), '1:01');
  assert.equal(formatClock(-5), '0:00');
  assert.equal(formatClock(3725), '1:02:05');
});

test('guts freeze: auto, forced, revealed', () => {
  const s = { freeze_minutes: 10 };
  const c = (elapsed) => ({ duration_s: 3600, running: false, elapsed_before: elapsed });
  assert.equal(gutsShouldFreeze(c(0), s), false, 'not before the round starts');
  assert.equal(gutsShouldFreeze(c(2999), s), false);
  assert.equal(gutsShouldFreeze(c(3000), s), true);
  assert.equal(gutsShouldFreeze(c(3600), s), true, 'stays frozen after time until revealed');
  assert.equal(gutsShouldFreeze(c(3600), { ...s, freeze_mode: 'live' }), false);
  assert.equal(gutsShouldFreeze(c(0), { ...s, freeze_mode: 'frozen' }), true);
});

// ---------------------------------------------------------------------------
// Mystery Dive
// ---------------------------------------------------------------------------

const ev = (id, elapsed_s, kind, team, extra = {}) => ({ id, elapsed_s, kind, team, ...extra });

test('mystery: subs sink at the decay rate', () => {
  const st = mysteryReplay({ teams: [{ team: '01' }], events: [], settings: {}, atElapsed: 100 }).get('01');
  assert.ok(Math.abs(st.score - 199) < 1e-9);
  assert.equal(st.sunk, false);
  const s0 = mysteryReplay({ teams: ['01'], events: [], settings: {}, atElapsed: 0 }).get('01');
  assert.equal(s0.score, 200);
});

test('mystery: rescue, sabotage, nuke and their timing', () => {
  const events = [
    ev(1, 50, 'rescue', '01', { problem: 1 }),
    ev(2, 60, 'sabotage', '02', { target: '01', problem: 3 }),
    ev(3, 70, 'nuke', null, { target: '02' }),
    ev(4, 80, 'wrong', '02', { problem: 4 }),
  ];
  const r = mysteryReplay({ teams: ['01', '02'], events, settings: {}, atElapsed: 100 });
  assert.ok(Math.abs(r.get('01').score - (200 - 1 + 20 - 10)) < 1e-9);
  assert.ok(Math.abs(r.get('02').score - (200 - 1 - 100)) < 1e-9);
  assert.deepEqual([...r.get('02').solved], [3]);
  assert.equal(r.get('01').sabotagesTaken, 1);
  // Before the events happened, they have not happened.
  const early = mysteryReplay({ teams: ['01', '02'], events, settings: {}, atElapsed: 55 });
  assert.ok(Math.abs(early.get('01').score - (200 - 0.55 + 20)) < 1e-9);
  assert.ok(Math.abs(early.get('02').score - (200 - 0.55)) < 1e-9);
});

test('mystery: Rock Bottom is final, except for a salvage', () => {
  const settings = { md_start: 15, md_decay: 0.01 };
  const events = [
    ev(1, 10, 'sabotage', '02', { target: '01', problem: 1 }), // 01: 14.9 - 10 = 4.9
    ev(2, 20, 'sabotage', '03', { target: '01', problem: 1 }), // 01: 4.8 - 10 -> Rock Bottom
    ev(3, 30, 'rescue', '01', { problem: 2 }), // no effect
    ev(4, 40, 'sabotage', '01', { target: '02', problem: 3 }), // a sunk team can still sabotage
  ];
  const r = mysteryReplay({ teams: ['01', '02', '03'], events, settings, atElapsed: 100 });
  assert.equal(r.get('01').score, 0);
  assert.equal(r.get('01').sunk, true);
  assert.equal(r.get('01').sunkAt, 20);
  assert.ok(Math.abs(r.get('02').score - (15 - 1 - 10)) < 1e-9);
  const rows = mysteryStandings({ teams: [{ team: '01' }, { team: '02' }, { team: '03' }], events, settings, atElapsed: 100 });
  assert.equal(rows.find((x) => x.team === '01').score, 0);
  // Salvage brings it back at exactly md_salvage, and it sinks again from there.
  const saved = mysteryReplay({ teams: ['01'], events: [...events, ev(5, 50, 'salvage', null, { target: '01' })], settings, atElapsed: 60 });
  assert.ok(Math.abs(saved.get('01').score - 9.9) < 1e-9);
  assert.equal(saved.get('01').sunk, false);
});

test('mystery: sinking by decay alone, at the right moment', () => {
  const r = mysteryReplay({ teams: ['01'], events: [], settings: { md_start: 1, md_decay: 0.01 }, atElapsed: 500 }).get('01');
  assert.equal(r.sunk, true);
  assert.ok(Math.abs(r.sunkAt - 100) < 1e-9);
  // A rescue after the sub has decayed to the bottom does nothing.
  const late = mysteryReplay({ teams: ['01'], events: [ev(1, 150, 'rescue', '01', { problem: 1 })], settings: { md_start: 1 }, atElapsed: 500 }).get('01');
  assert.equal(late.score, 0);
});

const near = (a, b) => Math.abs(a - b) < 1e-9;

test('staff events: supply drop lifts every sub still afloat, and only those', () => {
  const settings = { md_start: 15, md_decay: 0 };
  const events = [
    ev(1, 10, 'sabotage', '02', { target: '01', problem: 1 }),
    ev(2, 11, 'sabotage', '03', { target: '01', problem: 1 }), // 01 at Rock Bottom
    ev(3, 20, 'supply', null, { amount: 15 }),
  ];
  const r = mysteryReplay({ teams: ['01', '02', '03'], events, settings, atElapsed: 30 });
  assert.equal(r.get('01').score, 0);
  assert.equal(r.get('02').score, 30);
  assert.equal(r.get('03').score, 30);
  // Without an amount it uses the default, 15.
  const d = mysteryReplay({ teams: ['01'], events: [ev(1, 5, 'supply', null)], settings, atElapsed: 6 });
  assert.equal(d.get('01').score, 30);
});

test('staff events: salvage brings every sub at Rock Bottom back, and nobody else', () => {
  const settings = { md_start: 15, md_decay: 0, md_salvage: 10 };
  const events = [
    ev(1, 10, 'sabotage', '02', { target: '01', problem: 1 }),
    ev(2, 11, 'sabotage', '03', { target: '01', problem: 1 }),
    ev(3, 12, 'sabotage', '01', { target: '03', problem: 2 }),
    ev(4, 13, 'sabotage', '02', { target: '03', problem: 2 }), // 01 and 03 at Rock Bottom
    ev(5, 20, 'salvage', null),
  ];
  const r = mysteryReplay({ teams: ['01', '02', '03'], events, settings, atElapsed: 30 });
  assert.equal(r.get('01').score, 10);
  assert.equal(r.get('01').sunk, false);
  assert.equal(r.get('03').score, 10);
  assert.equal(r.get('02').score, 15);
});

test('staff events: calm water stops every sub sinking for its length', () => {
  const calm = [ev(1, 100, 'calm', null, { duration_s: 120 })];
  const r = mysteryReplay({ teams: ['01'], events: calm, settings: {}, atElapsed: 300 }).get('01');
  assert.ok(near(r.score, 200 - 0.01 * 180));
  const during = mysteryReplay({ teams: ['01'], events: calm, settings: {}, atElapsed: 160 }).get('01');
  assert.ok(near(during.score, 199));
  // The moment of Rock Bottom accounts for the calm.
  const s = { md_start: 1, md_decay: 0.01 };
  const sunk = mysteryReplay({ teams: ['01'], events: [ev(1, 50, 'calm', null, { duration_s: 30 })], settings: s, atElapsed: 500 }).get('01');
  assert.equal(sunk.sunk, true);
  assert.ok(near(sunk.sunkAt, 130));
  // Overlapping calms do not count twice.
  const two = [ev(1, 100, 'calm', null, { duration_s: 60 }), ev(2, 130, 'calm', null, { duration_s: 60 })];
  assert.ok(near(mysteryReplay({ teams: ['01'], events: two, settings: {}, atElapsed: 300 }).get('01').score, 200 - 0.01 * 210));
});

test('staff events: double rescue and quiet running are windows of round time', () => {
  const settings = { md_start: 100, md_decay: 0 };
  const events = [
    ev(1, 10, 'double', null, { amount: 2, duration_s: 60 }),
    ev(2, 20, 'rescue', '01', { problem: 1 }), // inside: +40
    ev(3, 80, 'rescue', '01', { problem: 2 }), // after: +20
    ev(4, 100, 'quiet', null, { duration_s: 60 }),
    ev(5, 120, 'sabotage', '02', { target: '01', problem: 1 }), // switched off
    ev(6, 170, 'sabotage', '02', { target: '01', problem: 2 }), // counts
  ];
  const r = mysteryReplay({ teams: ['01', '02'], events, settings, atElapsed: 200 });
  assert.equal(r.get('01').score, 100 + 40 + 20 - 10);
  assert.equal(r.get('01').sabotagesTaken, 1);
  assert.deepEqual(activeWindows(events, 30).map((w) => w.kind), ['double']);
  assert.deepEqual(activeWindows(events, 120).map((w) => w.kind), ['quiet']);
  assert.deepEqual(activeWindows(events, 165), []);
  // Undoing the window undoes its effect.
  const undone = events.map((e) => (e.id === 1 ? { ...e, undone: true } : e));
  assert.equal(mysteryReplay({ teams: ['01', '02'], events: undone, settings, atElapsed: 200 }).get('01').score, 100 + 20 + 20 - 10);
  assert.deepEqual(STAFF_EVENTS, ['supply', 'salvage', 'calm', 'double', 'quiet']);
});

test('mystery: undone events and order of simultaneous events', () => {
  const settings = { md_start: 15, md_decay: 0 };
  const events = [
    ev(2, 10, 'rescue', '01', { problem: 2 }),
    ev(1, 10, 'sabotage', '02', { target: '01', problem: 1 }),
    ev(3, 10, 'sabotage', '02', { target: '01', problem: 1, undone: true }),
  ];
  // id 1 first: 15 - 10 = 5, then +20 = 25. The undone hit is ignored.
  assert.equal(mysteryReplay({ teams: ['01'], events, settings, atElapsed: 10 }).get('01').score, 25);
});

test('mystery: standings, ties and disqualification', () => {
  const rows = mysteryStandings({
    teams: [{ team: '01', name: 'A' }, { team: '02' }, { team: '03', dq: true }],
    events: [ev(1, 0, 'rescue', '03', { problem: 1 })],
    settings: { md_decay: 0 }, atElapsed: 0,
  });
  assert.deepEqual(rows.map((r) => [r.team, r.place, r.score]), [['01', 1, 200], ['02', 1, 200], ['03', null, 220]]);
});

test('mysteryCheck: what a proctor may do', () => {
  const key = { mystery: ['5', '7'] };
  const base = { teams: ['01'], events: [ev(1, 0, 'rescue', '01', { problem: 1 })], settings: { md_problems: 2 }, atElapsed: 0, key };
  assert.equal(mysteryCheck({ ...base, team: '01', problem: 3, answer: '1' }).ok, false);
  assert.equal(mysteryCheck({ ...base, team: '01', problem: 2, answer: '' }).ok, false);
  const again = mysteryCheck({ ...base, team: '01', problem: 1, answer: '5' });
  assert.equal(again.mark, 'right');
  assert.equal(again.alreadySolved, true);
  const wrong = mysteryCheck({ ...base, team: '01', problem: 2, answer: '6' });
  assert.equal(wrong.mark, 'wrong');
  const nokey = mysteryCheck({ ...base, key: { mystery: [] }, team: '01', problem: 2, answer: '6' });
  assert.equal(nokey.ok, false);
});

test('combined team score: the packet rule, and changed weights', () => {
  const individualRows = [
    { id: '01A', team: '01', score: 10 }, { id: '01B', team: '01', score: 9 },
    { id: '01C', team: '01', score: 8 }, { id: '01D', team: '01', score: 1 },
    { id: '02A', team: '02', score: 20 },
  ];
  const input = {
    teams: [{ team: '01', name: 'Kelp' }, { team: '02' }, { team: '03', dq: true }],
    individualRows,
    gutsRows: [{ team: '01', score: 30 }, { team: '02', score: 10 }],
    mysteryRows: [{ team: '01', score: 150.5 }, { team: '02', score: 0 }, { team: '03', score: 999 }],
  };
  // Twice the sum of the members' Individual scores, plus Mystery Dive and Guts.
  const packet = combinedStandings({ ...input, settings: {} });
  assert.deepEqual(packet.map((r) => [r.team, r.individual, r.score]), [['01', 28, 28 * 2 + 30 + 150.5], ['02', 20, 50], ['03', 0, 999]]);
  assert.equal(teamRule({}), '2 × the sum of the members’ Individual scores + Guts + Mystery Dive');
  assert.equal(teamRule({ w_individual: 3, best_of: 3, w_guts: 0, w_mystery: 0.5 }), '3 × the sum of the best 3 Individual scores + 0.5 × Mystery Dive');

  const rows = combinedStandings({ ...input, settings: { w_individual: 3, w_guts: 1, w_mystery: 0.5, best_of: 3 } });
  const t1 = rows.find((r) => r.team === '01');
  assert.equal(t1.individual, 27);
  assert.equal(t1.score, 27 * 3 + 30 + 75.25);
  assert.equal(rows[0].team, '01');
  assert.equal(rows.find((r) => r.team === '03').place, null);
});

// ---------------------------------------------------------------------------
// CSV and roster
// ---------------------------------------------------------------------------

test('parseCsv handles quotes, commas and newlines inside fields', () => {
  assert.deepEqual(parseCsv('a,b\n"c, d","e ""f"""\r\n"multi\nline",x\n'), [['a', 'b'], ['c, d', 'e "f"'], ['multi\nline', 'x']]);
  assert.deepEqual(parseCsv('07A\tJane Doe\n'), [['07A', 'Jane Doe']]);
});

test('toCsv neutralises formulas and quotes', () => {
  assert.equal(toCsv(['a', 'b'], [['=1+1', 'x,y'], [-3, '@me']]), "a,b\n'=1+1,\"x,y\"\n-3,'@me\n");
});

test('roster: the registration export, in-person and live only', () => {
  const csv = [
    'competitor_id,team_code,team_name,slot,full_name,grade,division,status,notes',
    '07A,07,Kelp Forest,A,Jane Doe,8,In person,confirmed,"likes, commas"',
    '07B,07,Kelp Forest,B,"Lee, Sam",9,In person,pending,"two',
    'lines"',
    '08A,08,Far Away,A,Kim,7,Online,confirmed,',
    '09A,09,Gone,A,Pat,7,In person,cancelled,',
    ',10,Empty Team,,,,In person,pending,',
    '11Z,11,Odd,A,Bad Id,7,In person,pending,',
    '12A,13,Mismatch,A,Wrong team,7,In person,pending,',
  ].join('\n');
  const r = parseRoster(csv);
  assert.deepEqual(r.students, [
    { id: '07A', team: '07', name: 'Jane Doe' },
    { id: '07B', team: '07', name: 'Lee, Sam' },
  ]);
  assert.deepEqual(r.teams.map((t) => [t.team, t.name]), [['07', 'Kelp Forest'], ['10', 'Empty Team'], ['11', 'Odd'], ['13', 'Mismatch']]);
  assert.deepEqual(r.left, { online: 1, cancelled: 1 });
  assert.equal(r.skipped.length, 2);
});

test('roster: simple lines', () => {
  const r = parseRoster('ID, Name\n7a, Ada Lovelace\n07, Kelp Forest\n8B\tBo\nnonsense line\n');
  assert.deepEqual(r.students, [{ id: '07A', team: '07', name: 'Ada Lovelace' }, { id: '08B', team: '08', name: 'Bo' }]);
  assert.deepEqual(r.teams, [{ team: '07', name: 'Kelp Forest' }, { team: '08', name: '' }]);
  assert.equal(r.skipped.length, 1);
});

test('loginFor: the sign-in name, however it is typed', () => {
  assert.equal(loginFor('Thomas Ni'), 'thomas.ni');
  assert.equal(loginFor('  thomas   NI '), 'thomas.ni');
  assert.equal(loginFor('Zi-Jie (Thomas) Ni'), 'zi.jie.thomas.ni');
  assert.equal(loginFor('José Núñez'), 'jose.nunez');
  assert.equal(loginFor("Mary-Kate O'Brien"), 'mary.kate.o.brien');
  assert.equal(loginFor('!!!'), '');
});

test('rememberName keeps a short, de-duplicated list, newest first', () => {
  assert.deepEqual(rememberName(['Ann', 'Bo'], ' bo '), ['bo', 'Ann']);
  assert.deepEqual(rememberName(['Ann'], ''), ['Ann']);
  assert.equal(rememberName(Array.from({ length: 10 }, (_, i) => `P${i}`), 'New').length, 8);
});

// ---------------------------------------------------------------------------
// The Supabase project and the github.io address are shared with the online site
// ---------------------------------------------------------------------------

test('the site touches only its own tables, functions and browser storage', () => {
  const dir = new URL('../assets/', import.meta.url);
  const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  const tables = new Set([...schema.matchAll(/create table if not exists (\w+)/g)].map((m) => m[1]));
  const functions = new Set([...schema.matchAll(/create or replace function (\w+)/g)].map((m) => m[1]));
  assert.equal(tables.size, 11);
  let clients = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    for (const m of src.matchAll(/client\.from\('(\w+)'/g)) assert.ok(tables.has(m[1]), `${f}: table ${m[1]}`);
    for (const m of src.matchAll(/client\.rpc\('(\w+)'/g)) assert.ok(functions.has(m[1]), `${f}: function ${m[1]}`);
    assert.doesNotMatch(src, /client\.schema\(/, f);
    for (const m of src.matchAll(/schema: '(\w+)'/g)) assert.equal(m[1], 'public', f);
    clients += [...src.matchAll(/createClient\(/g)].length;
    // Names in localStorage and sessionStorage, and channels: sfmo-grading-…
    for (const line of src.split('\n').filter((l) => /Storage|storageKey|channel\(|BroadcastChannel|const (\w+_(KEY|ME|CACHE)|k) =/.test(l))) {
      for (const m of line.matchAll(/['`](sfmo[\w-]*)/g)) assert.match(m[1], /^sfmo-grading-/, `${f}: ${m[1]}`);
    }
    assert.doesNotMatch(src, /(local|session)Storage\.clear\(/, f);
  }
  assert.equal(clients, 2);
  // Advisory locks have one namespace for the whole database.
  for (const m of schema.matchAll(/hashtext\('([^']*)/g)) assert.match(m[1], /^sfmo-grading:/, `lock ${m[1]}`);
  assert.equal([...readFileSync(new URL('store.js', dir), 'utf8').matchAll(/db: \{ schema: 'public' \}/g)].length, 2);
});

// ---------------------------------------------------------------------------
// Deploy consistency: every ?v= and data-app-version matches APP_VERSION
// ---------------------------------------------------------------------------

test('every versioned URL agrees with APP_VERSION', async () => {
  const { APP_VERSION } = await import('../assets/config.js');
  const root = new URL('../', import.meta.url);
  const files = [
    ...readdirSync(root).filter((f) => f.endsWith('.html')),
    ...readdirSync(new URL('assets/', root)).filter((f) => f.endsWith('.js')).map((f) => `assets/${f}`),
  ];
  let seen = 0;
  for (const f of files) {
    const text = readFileSync(new URL(f, root), 'utf8');
    for (const m of text.matchAll(/\?v=([\w.]+)|data-app-version="([\w.]+)"/g)) {
      seen++;
      assert.equal(m[1] || m[2], APP_VERSION, `${f}: ${m[0]}`);
    }
  }
  assert.ok(seen >= 0);
});

test('team numbers: mixed lists, runs, and mistakes', () => {
  assert.deepEqual(parseTeamList('2, 7, 11 15-18; 23\n7'), { teams: ['02', '07', '11', '15', '16', '17', '18', '23'], bad: [] });
  assert.deepEqual(parseTeamList('15 to 17, #4, 3 \u2013 5').teams, ['03', '04', '05', '15', '16', '17']);
  assert.deepEqual(parseTeamList('').teams, []);
  const r = parseTeamList('4, 7A, 0, 9-5, x, 120');
  assert.deepEqual(r.teams, ['04', '120']);
  assert.deepEqual(r.bad, ['7A', '0', '9-5', 'x']);
  assert.deepEqual(parseTeamList('1-999').bad, ['1-999']);
  assert.equal(compactTeamList(['02', '07', '11', '12', '13', '20', '21']), '02, 07, 11-13, 20, 21');
  assert.equal(compactTeamList([]), '');
  // What compactTeamList writes, parseTeamList reads back.
  const list = ['01', '03', '04', '05', '09', '10', '11', '12', '40'];
  assert.deepEqual(parseTeamList(compactTeamList(list)).teams, list);
});

test('ties: equal results always tie, however the points were added up', () => {
  const teams = [{ team: '01' }, { team: '02' }];
  const key = indexKey(Array.from({ length: 24 }, (_, i) => ({ round: 'guts', problem: i + 1, answer: String(i + 1) })));
  const set = (team, n) => ({ team, set_no: n, answers: [0, 1, 2, 3].map((i) => String((n - 1) * 4 + i + 1)) });
  // Guts points with decimals, sets typed in a different order.
  const guts = gutsStandings({
    teams, key, settings: { guts_points: [0.1, 0.2, 0.3, 0.7, 1.1, 1.3] },
    gutsSets: [set('01', 1), set('01', 2), set('01', 3), set('02', 3), set('02', 2), set('02', 1)],
  });
  assert.deepEqual(guts.map((r) => [r.score, r.place]), [[2.4, 1], [2.4, 1]]);

  // Mystery Dive: the same number of rescues at different moments, stopped at any time.
  let x = 5;
  const rnd = () => (x = (x * 48271) % 2147483647) / 2147483647;
  for (let k = 0; k < 4000; k++) {
    const at = Math.round(rnd() * 270000) / 100;
    const n = 1 + Math.floor(rnd() * 6);
    const events = teams.flatMap((t, j) => Array.from({ length: n }, (_, i) => ({ id: j * 10 + i, kind: 'rescue', team: t.team, problem: i + 1, elapsed_s: Math.round(rnd() * at * 100) / 100 })));
    const rows = mysteryStandings({ teams, events, settings: {}, atElapsed: at });
    assert.deepEqual(rows.map((r) => r.place), [1, 1], `${at}: ${rows.map((r) => r.live)}`);
  }
});
