// Runs supabase/schema.sql against a real, throwaway Postgres and checks what
// matters on the day: who can read and write what, twenty laptops colliding on
// one sheet, Mystery Dive actions racing, the public boards, and the size of a
// full contest.
//
//   DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:db
//
// It creates (and drops) its own database, sfmo_grading_test.

import pg from 'pg';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NORM_CASES } from './cases.mjs';
import { normAnswer, gutsStandings, indexKey, withDefaults, mysteryStandings } from '../assets/scoring.js';

const BASE = process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/postgres';
const DB = 'sfmo_grading_test';
const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');

const STAFF = { role: 'authenticated', email: 'staff@sfmo.local' };
const ADMIN = { role: 'authenticated', email: 'admin@sfmo.local' };
const STRANGER = { role: 'authenticated', email: 'someone@example.com' };
const ANON = { role: 'anon' };

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`);
  }
}

function url(db) {
  const u = new URL(BASE);
  u.pathname = `/${db}`;
  return u.toString();
}

const admin = new pg.Client({ connectionString: BASE });
await admin.connect();
await admin.query(`drop database if exists ${DB} with (force)`);
await admin.query(`create database ${DB}`);
for (const r of ['anon', 'authenticated']) {
  await admin.query(`do $$ begin create role ${r} nologin; exception when duplicate_object then null; end $$`);
}
await admin.end();

const pool = new pg.Pool({ connectionString: url(DB), max: 25 });

/** Runs `sql` as a PostgREST request from `who` would: its role and JWT claims. */
async function as(who, sql, params = [], client = null) {
  const c = client || (await pool.connect());
  try {
    await c.query('begin');
    await c.query(`select set_config('role', $1, true)`, [who.role]);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(who.email ? { email: who.email, role: who.role } : { role: who.role })]);
    const r = await c.query(sql, params);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    if (!client) c.release();
  }
}
const asRows = async (...a) => (await as(...a)).rows;
async function refused(p, re = /./) {
  try {
    await p;
  } catch (e) {
    assert.match(e.message, re);
    return e.message;
  }
  throw new Error('expected a refusal, got success');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('schema');
await check('applies to an empty database', async () => {
  await pool.query(schema);
});
await check('re-applies cleanly (safe to re-run)', async () => {
  await pool.query(schema);
});

console.log('answer matching');
await check('SQL norm_answer agrees with normAnswer on every case', async () => {
  for (const [input] of NORM_CASES) {
    const { rows } = await pool.query('select norm_answer($1) as n', [input]);
    assert.equal(rows[0].n, normAnswer(input), JSON.stringify(input));
  }
});
await check('answer_right: alternatives, blanks, unset keys', async () => {
  const q = async (g, k) => (await pool.query('select answer_right($1, $2) as r', [g, k])).rows[0].r;
  assert.equal(await q('0.75', '3/4|0.75'), true);
  assert.equal(await q('007', '7'), true);
  assert.equal(await q('', '7'), false);
  assert.equal(await q('7', null), false);
  assert.equal(await q('7', ' | '), false);
  assert.equal(await q('8', '7'), false);
});

console.log('who can do what');
await check('anonymous: no table, only the two boards', async () => {
  for (const t of ['settings', 'teams', 'students', 'answer_key', 'sheets', 'guts_sets', 'mystery_events', 'claims', 'graders', 'clocks']) {
    await refused(as(ANON, `select * from ${t}`), /permission denied/);
  }
  await as(ANON, 'select guts_board()');
  await as(ANON, 'select mystery_board()');
  await refused(as(ANON, `select claim_sheet('ind','01A','x','x')`), /permission denied/);
  await refused(as(ANON, `select mystery_act('rescue','01',null,1,'5','x')`), /permission denied/);
  await refused(as(ANON, `select clock_action('guts','start')`), /permission denied/);
  await refused(as(ANON, `select clear_results()`), /permission denied/);
});
await check('a stranger with an account sees nothing and writes nothing', async () => {
  assert.equal((await asRows(STRANGER, 'select * from answer_key')).length, 0);
  assert.equal((await asRows(STRANGER, 'select * from settings')).length, 0);
  await refused(as(STRANGER, `insert into sheets (id, team, answers) values ('01A','01','{1}')`), /row-level security/);
  await refused(as(STRANGER, `select mystery_act('rescue','01',null,1,'5','x')`), /Sign in/);
  await refused(as(STRANGER, `select claim_sheet('ind','01A','x','x')`), /row-level security/);
});
await check('admin writes the key, teams, students and settings', async () => {
  await as(ADMIN, `update answer_key set answer = problem::text where round in ('individual','guts')`);
  await as(ADMIN, `update answer_key set answer = (100 + problem)::text where round = 'mystery'`);
  await as(ADMIN, `insert into teams (team, name) select lpad(g::text, 2, '0'), 'Team ' || g from generate_series(1, 6) g`);
  await as(ADMIN, `insert into students (id, team, name) values ('01A','01','Ada'),('01B','01','Bo')`);
  await as(ADMIN, `update settings set md_problems = 30 where id = 1`);
  assert.equal((await asRows(STAFF, `select count(*)::int n from answer_key where answer is not null`))[0].n, 74);
});
await check('staff read the key but cannot change it, the roster or settings', async () => {
  assert.equal((await asRows(STAFF, `select answer from answer_key where round='individual' and problem=3`))[0].answer, '3');
  const r = await as(STAFF, `update answer_key set answer = 'hacked'`);
  assert.equal(r.rowCount, 0);
  await refused(as(STAFF, `insert into teams (team) values ('99')`), /row-level security/);
  assert.equal((await as(STAFF, `update settings set w_guts = 99`)).rowCount, 0);
  await refused(as(STAFF, `select clock_action('guts','start')`), /Only an admin/);
  await refused(as(STAFF, `select clear_results()`), /Only an admin/);
  await refused(as(STAFF, `insert into mystery_events (kind, elapsed_s) values ('nuke', 0)`), /permission denied/);
});
await check('staff enter sheets and guts sets', async () => {
  await as(STAFF, `insert into sheets (id, team, answers, entered_by) values ('01A','01','{1,2,3}','Priya')`);
  await as(STAFF, `insert into guts_sets (team, set_no, answers, entered_by) values ('01',1,'{1,2,3,x}','Priya')`);
  await as(STAFF, `update sheets set answers = '{1,2,3,4}' where id = '01A'`);
  await refused(as(STAFF, `insert into sheets (id, team) values ('1A','01')`), /check constraint/);
});

console.log('locks');
await check('twenty laptops open one sheet at once: exactly one wins', async () => {
  const clients = await Promise.all(Array.from({ length: 20 }, () => pool.connect()));
  try {
    const results = await Promise.all(clients.map((c, i) =>
      as(STAFF, `select claim_sheet('ind','02A',$1,$2) as holder`, [`c${i}`, `Grader ${i}`], c).then((r) => r.rows[0].holder)));
    const winners = results.filter((h) => h === null);
    assert.equal(winners.length, 1);
    const winner = results.indexOf(null);
    assert.ok(results.every((h, i) => i === winner || h === `Grader ${winner}`), 'losers are told who has it');
  } finally {
    clients.forEach((c) => c.release());
  }
});
await check('the holder renews; an abandoned lock is taken over', async () => {
  assert.equal((await asRows(STAFF, `select claim_sheet('ind','03A','me','Me') h`))[0].h, null);
  assert.equal((await asRows(STAFF, `select claim_sheet('ind','03A','me','Me') h`))[0].h, null);
  assert.equal((await asRows(STAFF, `select claim_sheet('ind','03A','you','You') h`))[0].h, 'Me');
  await pool.query(`update claims set claimed_at = now() - interval '5 minutes' where ref = '03A'`);
  assert.equal((await asRows(STAFF, `select claim_sheet('ind','03A','you','You') h`))[0].h, null);
  await as(STAFF, `select release_sheet('ind','03A','me')`);
  assert.equal((await pool.query(`select count(*)::int n from claims where ref='03A'`)).rows[0].n, 1, 'only the holder releases');
  await as(STAFF, `select release_sheet('ind','03A','you')`);
  assert.equal((await pool.query(`select count(*)::int n from claims where ref='03A'`)).rows[0].n, 0);
});

console.log('mystery dive');
await check('a right answer rescues; a wrong one is refused as a rescue but can be logged', async () => {
  await refused(as(STAFF, `select mystery_act('rescue','01',null,1,'999','Proctor')`), /does not match the key/);
  const ev = (await asRows(STAFF, `select mystery_act('rescue','01',null,1,'101','Proctor') e`))[0].e;
  assert.equal(ev.kind, 'rescue');
  assert.equal(Number(ev.elapsed_s), 0, 'clock not started yet');
  await as(STAFF, `select mystery_act('wrong','02',null,1,'7','Proctor')`);
});
await check('a problem is cashed in once per team', async () => {
  await refused(as(STAFF, `select mystery_act('sabotage','01','02',1,'101','Proctor')`), /already used problem 1/);
  await as(STAFF, `select mystery_act('sabotage','02','01',1,'101','Proctor')`); // a different team may
});
await check('twenty proctors submit the same team and problem at once: exactly one counts', async () => {
  const clients = await Promise.all(Array.from({ length: 20 }, () => pool.connect()));
  try {
    const results = await Promise.allSettled(clients.map((c) =>
      as(STAFF, `select mystery_act('rescue','03',null,5,'105','P')`, [], c)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.ok(results.filter((r) => r.status === 'rejected').every((r) => /already used/.test(r.reason.message)));
  } finally {
    clients.forEach((c) => c.release());
  }
});
await check('validation: teams on the list, no self-sabotage, problem range', async () => {
  await refused(as(STAFF, `select mystery_act('rescue','77',null,2,'102','P')`), /not on the team list/);
  await refused(as(STAFF, `select mystery_act('sabotage','01','01',2,'102','P')`), /cannot sabotage itself/);
  await refused(as(STAFF, `select mystery_act('sabotage','01','77',2,'102','P')`), /not on the team list/);
  await refused(as(STAFF, `select mystery_act('rescue','01',null,31,'x','P')`), /1 to 30/);
  await refused(as(STAFF, `select mystery_act('nuke',null,'02',null,null,'P')`), /Only an admin/);
  await as(ADMIN, `select mystery_act('nuke',null,'02',null,null,'Thomas')`);
  await as(ADMIN, `select mystery_act('salvage',null,'02',null,null,'Thomas')`);
});
await check('the server stamps round-clock time, which stops when paused', async () => {
  await as(ADMIN, `select clock_action('mystery','start')`);
  await sleep(1200);
  const e1 = Number((await asRows(STAFF, `select mystery_act('rescue','04',null,1,'101','P') e`))[0].e.elapsed_s);
  assert.ok(e1 >= 1 && e1 < 3, `elapsed ${e1}`);
  await as(ADMIN, `select clock_action('mystery','pause')`);
  await sleep(600);
  const e2 = Number((await asRows(STAFF, `select mystery_act('rescue','04',null,2,'102','P') e`))[0].e.elapsed_s);
  await sleep(600);
  const e3 = Number((await asRows(STAFF, `select mystery_act('rescue','04',null,3,'103','P') e`))[0].e.elapsed_s);
  assert.equal(e2, e3, 'paused clock does not move');
  await as(ADMIN, `select clock_action('mystery','add', 60)`);
  const c = (await asRows(STAFF, `select * from clocks where round='mystery'`))[0];
  assert.equal(c.duration_s, 2760, '+1 minute lengthens the round');
  assert.ok(Number(c.elapsed_before) >= e2 - 0.01, 'and never winds elapsed time back');
});
await check('undo: own recent action yes, someone else\'s no, admin anything', async () => {
  const mine = (await asRows(STAFF, `select mystery_act('rescue','05',null,9,'109','Ann') e`))[0].e;
  await refused(as(STAFF, `select mystery_undo($1, true, 'Bob')`, [mine.id]), /Ask an admin/);
  await as(STAFF, `select mystery_undo($1, true, 'ann')`, [mine.id]);
  await refused(as(STAFF, `select mystery_undo($1, false, 'Ann')`, [mine.id]), /Only an admin can restore/);
  // While undone the problem is free again; once reused, it cannot be restored.
  await as(STAFF, `select mystery_act('rescue','05',null,9,'109','Ann')`);
  await refused(as(ADMIN, `select mystery_undo($1, false, 'Thomas')`, [mine.id]), /has since used problem 9/);
});
await check('the public Mystery board carries no answers and no wrong attempts', async () => {
  const b = (await asRows(ANON, 'select mystery_board() b'))[0].b;
  const text = JSON.stringify(b);
  assert.ok(!text.includes('"101"') && !text.includes('109'), 'no answers');
  assert.ok(b.events.every((e) => e[1] !== 'wrong'));
  assert.equal(b.teams.length, 6);
  assert.equal(Number(b.settings.md_start), 200);
  // It replays to the same standings as the portal.
  const events = b.events.map(([id, kind, team, target, elapsed_s, problem]) => ({ id, kind, team, target, elapsed_s, problem }));
  const rows = mysteryStandings({ teams: b.teams.map(([team, name]) => ({ team, name })), events, settings: b.settings, atElapsed: 2 });
  assert.equal(rows.length, 6);
});

console.log('guts board');
const fullKey = async () => indexKey(await asRows(STAFF, 'select round, problem, answer from answer_key'));
await check('live board scores match the portal\'s scoring exactly', async () => {
  await pool.query(`delete from guts_sets`);
  const rng = (() => { let x = 7; return () => (x = (x * 48271) % 2147483647) / 2147483647; })();
  const sets = [];
  for (let t = 1; t <= 6; t++) {
    for (let s = 1; s <= 6; s++) {
      if (rng() < 0.3) continue;
      const answers = [0, 1, 2, 3].map((i) => {
        const p = (s - 1) * 4 + i + 1;
        const r = rng();
        return r < 0.5 ? String(p) : r < 0.6 ? `0${p}` : r < 0.8 ? '' : String(p + 1);
      });
      sets.push({ team: String(t).padStart(2, '0'), set_no: s, answers });
    }
  }
  for (const g of sets) await as(STAFF, `insert into guts_sets (team, set_no, answers) values ($1,$2,$3)`, [g.team, g.set_no, g.answers]);
  await as(ADMIN, `update settings set guts_points = '{1,2,3,4,5,6.5}'`);
  const b = (await asRows(ANON, 'select guts_board() b'))[0].b;
  const teams = (await asRows(STAFF, 'select * from teams'));
  const settings = withDefaults({ guts_points: [1, 2, 3, 4, 5, 6.5] });
  const js = gutsStandings({ teams, gutsSets: sets, key: await fullKey(), settings });
  for (const row of b.rows) {
    const j = js.find((r) => r.team === row.team);
    assert.equal(Number(row.score), j.score, `team ${row.team}`);
    assert.equal(row.mask, j.sets.reduce((m, done, i) => m | (done ? 1 << i : 0), 0));
  }
  assert.equal(b.frozen, false);
});
await check('the board freezes with ten minutes left, and reveals on command', async () => {
  await pool.query(`update clocks set elapsed_before = 3000, running = false where round = 'guts'`);
  const before = (await asRows(ANON, 'select guts_board() b'))[0].b;
  assert.equal(before.frozen, true);
  await as(STAFF, `insert into guts_sets (team, set_no, answers) values ('06',6,'{21,22,23,24}') on conflict (team, set_no) do update set answers = excluded.answers`);
  const during = (await asRows(ANON, 'select guts_board() b'))[0].b;
  assert.deepEqual(during.rows, before.rows, 'entries after the freeze stay hidden');
  await as(ADMIN, `update settings set freeze_mode = 'live'`);
  const after = (await asRows(ANON, 'select guts_board() b'))[0].b;
  assert.equal(after.frozen, false);
  assert.notDeepEqual(after.rows, before.rows);
  await as(ADMIN, `select clock_action('guts','reset')`);
  const reset = (await asRows(STAFF, 'select freeze_mode, guts_snapshot from settings'))[0];
  assert.deepEqual(reset, { freeze_mode: 'auto', guts_snapshot: null });
});
await check('twenty guts saves and board reads at once: no deadlock, nothing lost', async () => {
  await pool.query(`delete from guts_sets`);
  const clients = await Promise.all(Array.from({ length: 20 }, () => pool.connect()));
  try {
    await Promise.all(clients.map((c, i) => (i % 2
      ? as(STAFF, `insert into guts_sets (team, set_no, answers) values ($1, $2, '{1,2,3,4}')`, [String((i % 6) + 1).padStart(2, '0'), Math.floor(i / 6) + 1], c)
      : as(ANON, 'select guts_board()', [], c))));
  } finally {
    clients.forEach((c) => c.release());
  }
  assert.equal((await pool.query('select count(*)::int n from guts_sets')).rows[0].n, 10);
});

console.log('housekeeping');
await check('clear_results keeps the key, teams and settings', async () => {
  await as(ADMIN, 'select clear_results()');
  const n = async (t) => (await pool.query(`select count(*)::int n from ${t}`)).rows[0].n;
  assert.equal(await n('sheets'), 0);
  assert.equal(await n('guts_sets'), 0);
  assert.equal(await n('mystery_events'), 0);
  assert.equal(await n('teams'), 6);
  assert.equal(await n('students'), 2);
  assert.equal((await pool.query(`select count(*)::int n from answer_key where answer is not null`)).rows[0].n, 74);
});

await check('a full contest takes about 1 MB', async () => {
  await pool.query(`delete from teams; delete from students;`);
  await pool.query(`insert into teams (team, name) select lpad(g::text, 2, '0'), 'Team name number ' || g from generate_series(1, 60) g`);
  await pool.query(`insert into students (id, team, name) select lpad(t::text,2,'0') || m, lpad(t::text,2,'0'), 'Firstname Lastname' from generate_series(1,60) t, unnest(array['A','B','C','D']) m`);
  await pool.query(`insert into sheets (id, team, answers, entered_by) select id, team, array(select (100 + g)::text from generate_series(1,20) g), 'Parent Volunteer' from students`);
  await pool.query(`insert into guts_sets (team, set_no, answers, entered_by) select team, s, '{123,4/5,17,2}', 'Parent Volunteer' from teams, generate_series(1,6) s`);
  await pool.query(`insert into mystery_events (kind, team, target, problem, answer, elapsed_s, entered_by) select 'sabotage', '01', '02', 1, '123', g, 'Proctor Name' from generate_series(1, 3000) g`);
  await pool.query('vacuum analyze');
  const { rows } = await pool.query(`select c.relname, pg_total_relation_size(c.oid)::bigint b from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 2 desc`);
  const kb = Math.round(rows.reduce((t, r) => t + Number(r.b), 0) / 1024);
  console.log(`       60 teams, 240 sheets, 360 guts sets, 3000 Mystery actions: ${kb} KB in all`);
  console.log('       ' + rows.map((r) => `${r.relname} ${Math.round(Number(r.b) / 1024)} KB`).join(', '));
  assert.ok(kb < 2048, 'a whole contest is a rounding error against the 500 MB free tier');
});

await pool.end();
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
