// Score reports: the numbers, what a page may and may not show, and the ZIP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { indexKey, individualStandings, combinedStandings, gutsStandings, mysteryStandings } from '../assets/scoring.js';
import { summary, standing, niceStep, histogram, buildReports, reportProblems, reportsCsv, reportPage, fit, crc32, zip, PAGE } from '../assets/report.js';

const key = indexKey([
  ...Array.from({ length: 20 }, (_, i) => ({ round: 'individual', problem: i + 1, answer: String(i + 1) })),
  ...Array.from({ length: 24 }, (_, i) => ({ round: 'guts', problem: i + 1, answer: String(i + 1) })),
]);
const withTiebreaker = { ...key, tiebreaker: ['1250'] };
const paper = (id, n) => ({ id, team: id.slice(0, -1), answers: Array.from({ length: 20 }, (_, i) => (i < n ? String(i + 1) : i === 19 ? '' : 'x')) });
const contest = () => ({
  teams: [{ team: '02', name: 'Kelp' }, { team: '07', name: 'Sonar' }, { team: '11', name: 'Trench' }, { team: '15', name: 'Gone', dq: true }],
  students: [
    { id: '02A', team: '02', name: 'Ada One' }, { id: '02B', team: '02', name: 'Bo Two' }, { id: '02C', team: '02', name: 'Cy Three' },
    { id: '07A', team: '07', name: 'Di Four' }, { id: '07B', team: '07', name: 'Ed Five', dq: true }, { id: '15A', team: '15', name: 'Flo Six' },
  ],
  sheets: [paper('02A', 14), paper('02B', 9), paper('07A', 14), paper('07B', 20), paper('15A', 18), paper('11D', 3)],
  gutsSets: [{ team: '02', set_no: 1, answers: ['1', '2', '3', 'x'] }, { team: '07', set_no: 2, answers: ['5', '6', '', ''] }],
  events: [{ id: 1, kind: 'rescue', team: '02', problem: 1, elapsed_s: 100 }],
  key, settings: {}, atElapsed: 2700, phases: { guts: 'over', mystery: 'over' },
});
const words = (ops) => ops.filter((o) => o.t === 'text').map((o) => o.s);

test('summary and standing', () => {
  assert.deepEqual(summary([3, 1, 2, 10]), { n: 4, median: 2.5, mean: 4, top: 10 });
  assert.equal(summary([]), null);
  assert.deepEqual(standing(9, [9, 12, 9, 4]), { place: 2, tiedWith: 1, of: 4 });
  assert.deepEqual(standing(4, [9, 12, 9, 4]), { place: 4, tiedWith: 0, of: 4 });
});

test('histogram: every value lands in one bar', () => {
  assert.deepEqual([0, 0.4, 1.5, 3, 11, 21, 26, 101].map(niceStep), [1, 1, 2, 5, 20, 25, 50, 200]);
  const h = histogram([0, 5, 5, 20], { bins: 25, min: 0, max: 20 });
  assert.equal(h.counts.length, 21);
  assert.ok(h.discrete);
  assert.deepEqual([h.counts[0], h.counts[5], h.counts[20]], [1, 2, 1]);
  for (const values of [[187.35, 200, 0, 12.5, 240], [7], [0, 0, 0], [199.99, 200, 200.01], Array.from({ length: 300 }, (_, i) => i * 1.7)]) {
    const x = histogram(values, { bins: 9 });
    assert.equal(x.counts.reduce((a, b) => a + b, 0), values.length);
    for (const v of values) {
      const lo = x.lo + x.step * x.at(v);
      assert.ok(lo <= v + 1e-6 && v < lo + x.step + 1e-6, `${v} in ${lo}+${x.step}`);
    }
    assert.ok(x.counts.length <= 11, `${x.counts.length} bars`);
  }
});

test('reports agree with the Results page, and leave disqualified people out', () => {
  const c = contest();
  const data = buildReports(c);
  const by = Object.fromEntries(data.people.map((p) => [p.id, p]));
  assert.deepEqual(data.people.map((p) => p.id), ['02A', '02B', '02C', '07A', '07B', '11D', '15A']);
  assert.deepEqual(data.people.map((p) => p.status), ['ok', 'ok', 'nopaper', 'ok', 'dq', 'ok', 'dq']);
  assert.deepEqual(data.individual.values.sort((a, b) => a - b), [3, 9, 14, 14]);
  assert.equal(data.individual.right[0], 4);
  assert.equal(data.individual.right[9], 2);

  const ind = individualStandings(c);
  const guts = gutsStandings(c);
  const mystery = mysteryStandings(c);
  const overall = combinedStandings({ teams: c.teams, individualRows: ind, gutsRows: guts, mysteryRows: mystery, settings: {} });
  for (const r of ind.filter((x) => !x.dq)) assert.deepEqual([by[r.id].individual.score, by[r.id].individual.place], [r.score, r.place]);
  assert.equal(by['02A'].individual.tiedWith, 1);
  assert.equal(by['02B'].individual.place, 3);
  for (const p of data.people.filter((x) => x.status === 'ok')) {
    const o = overall.find((x) => x.team === p.team);
    assert.deepEqual([p.results.total.score, p.results.total.place], [o.score, o.place]);
    assert.equal(p.results.guts.place, guts.find((x) => x.team === p.team).place);
    assert.equal(p.results.mystery.place, mystery.find((x) => x.team === p.team).place);
  }
  assert.equal(by['02A'].results.total.of, 3);
  assert.equal(by['02A'].results.guts.detail, '3 of 24 right');
  assert.equal(by['15A'].results, null);
});

test('a page names nobody else, teammates included', () => {
  const data = buildReports(contest());
  const me = data.people.find((p) => p.id === '02A');
  const plain = words(reportPage(data, me)).join('\n');
  assert.match(plain, /02A/);
  assert.match(plain, /Ada One/);
  assert.match(plain, /1st of 4\ntied with 1 other\n/);
  for (const other of ['02B', '02C', '07A', '07B', '11D', '15A', 'Bo Two', 'Di Four', 'Sonar', 'Trench', 'Team 07']) assert.ok(!plain.includes(other), other);
});

test('everything stays on the page, whatever the contest looks like', () => {
  const big = contest();
  big.teams = Array.from({ length: 80 }, (_, i) => ({ team: String(i + 100), name: `A rather long team name that goes on and on and on, number ${i}` }));
  big.students = [];
  big.sheets = big.teams.flatMap((t, i) => ['A', 'B', 'C', 'D'].map((m, j) => ({ ...paper(`${t.team}${m}`, (i * 7 + j * 3) % 21), name: 'Someone With An Extraordinarily Long Name Indeed Yes' })));
  const cases = [contest(), big, { ...big, settings: { individual_problems: 40, w_individual: 1000 } }, { ...contest(), settings: { individual_problems: 100 } },
    { ...contest(), sheets: [paper('02A', 0)], gutsSets: [], events: [] }];
  for (const c of cases) {
    const data = buildReports(c);
    for (const p of data.people.filter((x) => x.status !== 'dq').slice(0, 12)) {
      for (const o of reportPage(data, p)) {
        const at = o.t === 'line' ? o.pts : o.t === 'bar' ? [[o.x, o.y], [o.x + o.w, o.y + o.h]] : [[o.x, o.y]];
        for (const [x, y] of at) assert.ok(x >= 40 && x <= PAGE.w - 40 && y >= 40 && y <= 770, `${p.id}: ${JSON.stringify(o)}`);
        if (o.t === 'text') assert.ok(!/NaN|undefined|null|Infinity/.test(o.s), o.s);
        // Only the footer sits below its line.
        if (o.t === 'text' && o.y > 740) assert.match(o.s, /^(In each chart|Team total =)/);
      }
    }
  }
});

test('what to look at before sending', () => {
  const c = contest();
  assert.deepEqual(reportProblems(c).notFinal, ['No tiebreaker answer in the key yet, so equal Individual scores share a place.']);
  const guessed = c.sheets.map((x) => ({ ...x, tiebreaker: '1000' }));
  const ok = reportProblems({ ...c, key: withTiebreaker, sheets: guessed });
  assert.deepEqual(ok.notFinal, []);
  assert.deepEqual(ok.check, [
    'No individual paper entered: 02C.',
    'Papers under IDs that are not on the student list: 11D.',
    'Disqualified, so no report: 07B, 15A.',
  ]);
  const blank = reportProblems({ ...c, key: withTiebreaker, sheets: guessed.map((x) => (x.id === '07A' ? { ...x, tiebreaker: '' } : x)) });
  assert.deepEqual(blank.notFinal, []);
  assert.ok(blank.check.some((x) => x.startsWith('Same score as someone else, but no tiebreaker estimate: 07A.')));
  const early = reportProblems({ ...c, sheets: c.sheets.slice(0, 5), phases: { guts: 'running', mystery: 'idle' }, key: { ...key, individual: key.individual.slice(0, 18) } });
  assert.deepEqual(early.notFinal, [
    'No key yet for individual problems 19, 20. Those count as not right.',
    'Guts is not over, so its scores can still change.',
    'Mystery Dive has not started.',
    'No tiebreaker answer in the key yet, so equal Individual scores share a place.',
  ]);
  assert.ok(early.check.some((x) => x.startsWith('Teams with nothing entered: 11.')));
});

test('CSV: one row per ID, with its file', () => {
  const data = buildReports(contest());
  const lines = reportsCsv(data, data.people.filter((p) => p.status === 'ok')).trim().split('\n');
  assert.equal(lines.length, 5);
  assert.match(lines[0], /^id,name,team,team_name,file,individual,/);
  assert.match(lines[1], /^02A,Ada One,02,Kelp,02A\.pdf,14,20,1,1,4,11\.5,/);
  for (const l of lines) assert.equal(l.split(',').length, lines[0].split(',').length);
});

test('long names are cut', () => {
  assert.equal(fit('Ada', 10), 'Ada');
  assert.equal(fit('Bartholomew Smith', 11), 'Bartholomew…');
  assert.equal(fit('李明李明', 6), '李明李…');
  assert.equal(fit('Nguye\u0302\u0303n', 10), 'Nguyễn');
});

test('ZIP: another program can open it', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const files = [['02A.pdf', 'first'], ['107B.pdf', 'x'.repeat(70000)], ['empty.txt', '']].map(([name, s]) => ({ name, bytes: new TextEncoder().encode(s) }));
  const path = join(mkdtempSync(join(tmpdir(), 'sfmo-zip-')), 'a.zip');
  writeFileSync(path, zip(files, new Date(2027, 0, 16, 17, 30)));
  const out = execFileSync('python3', ['-I', '-c', `
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
print([(i.filename, i.file_size, i.date_time) for i in z.infolist()], z.read('02A.pdf').decode())`, path]).toString().trim();
  assert.equal(out, "[('02A.pdf', 5, (2027, 1, 16, 17, 30, 0)), ('107B.pdf', 70000, (2027, 1, 16, 17, 30, 0)), ('empty.txt', 0, (2027, 1, 16, 17, 30, 0))] first");
});

test('ties: places count everyone above, and a page says how many share one', () => {
  const c = contest();
  c.teams = Array.from({ length: 6 }, (_, i) => ({ team: String(i + 20), name: '' }));
  c.students = [];
  c.gutsSets = [];
  c.events = [];
  // Scores 9, 7, 7, 7, 4, 0, one per team.
  c.sheets = [9, 7, 7, 7, 4, 0].map((n, i) => paper(`${i + 20}A`, n));
  const data = buildReports(c);
  assert.deepEqual(data.people.map((p) => [p.individual.place, p.individual.tiedWith]), [[1, 0], [2, 2], [2, 2], [2, 2], [5, 0], [6, 0]]);
  assert.deepEqual(data.people.map((p) => p.results.total.place), [1, 2, 2, 2, 5, 6]);
  assert.deepEqual(data.people.map((p) => [p.results.guts.place, p.results.guts.tiedWith]), Array(6).fill([1, 5]));
  assert.ok(words(reportPage(data, data.people[1])).includes('tied with 2 others'));
  const first = words(reportPage(data, data.people[0]));
  assert.ok(!first[first.indexOf('1st of 6') + 1].startsWith('tied'));
});

test('the tiebreaker: places, the words on the page, and the same places as Results', () => {
  const c = { ...contest(), key: withTiebreaker };
  c.sheets = [['02A', 14, '1300'], ['02B', 14, '1200'], ['07A', 14, '900'], ['11D', 14, ''], ['07B', 20, '1250'], ['02C', 5, '1250']]
    .map(([id, n, tiebreaker]) => ({ ...paper(id, n), tiebreaker }));
  const data = buildReports(c);
  const by = Object.fromEntries(data.people.map((p) => [p.id, p]));
  assert.deepEqual(['02A', '02B', '07A', '11D', '02C'].map((id) => [by[id].individual.place, by[id].individual.tiedWith]), [[1, 1], [1, 1], [3, 0], [4, 0], [5, 0]]);
  for (const r of individualStandings(c).filter((x) => !x.dq)) assert.equal(by[r.id].individual.place, r.place, r.id);
  const page = (id) => words(reportPage(data, by[id])).join('\n');
  assert.match(page('02A'), /1st of 5\ntied with 1 other\n/);
  assert.match(page('07A'), /3rd of 5\nplaced by the tiebreaker\n/);
  assert.ok(!page('02C').includes('placed by the tiebreaker'));
  assert.match(page('02C'), /Team total = 2 × the sum of the members’ Individual scores \+ Guts \+ Mystery Dive\. Equal Individual scores go by the tiebreaker\./);
  for (const id of ['02A', '07A', '11D']) assert.ok(!page(id).includes('1250') && !page(id).includes('900'), 'neither the answer nor an estimate is printed');
});
