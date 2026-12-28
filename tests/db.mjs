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
const authStub = readFileSync(new URL('./auth-stub.sql', import.meta.url), 'utf8');

// Signed-in people are identified the way Supabase does it: the JWT's sub.
const ADMIN = { role: 'authenticated', sub: '00000000-0000-4000-8000-00000000000a', name: 'Thomas Ni' };
const STAFF = { role: 'authenticated', sub: '00000000-0000-4000-8000-00000000000b', name: 'Seojin Lee' };
const STAFF2 = { role: 'authenticated', sub: '00000000-0000-4000-8000-00000000000c', name: 'Rylan Zhang' };
const STRANGER = { role: 'authenticated', sub: '00000000-0000-4000-8000-0000000000ff' };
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
// Never the real thing: this creates and drops databases.
if ((await admin.query(`select 1 from pg_roles where rolname = 'supabase_admin'`)).rowCount) {
  console.error('Stopped: DATABASE_URL points at a Supabase server. Use a throwaway Postgres.');
  await admin.end();
  process.exit(1);
}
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
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(who.sub ? { sub: who.sub, role: who.role } : { role: who.role })]);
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
  await pool.query(authStub);
  await pool.query(schema);
});
await check('re-applies cleanly (safe to re-run)', async () => {
  await pool.query(schema);
});
// The first admin is created by hand (as on Supabase); the rest through the portal.
for (const p of [ADMIN, STAFF, STAFF2]) {
  await pool.query(`insert into auth.users (id, email) values ($1, $2)`, [p.sub, `${p.name.toLowerCase().replace(' ', '.')}@sfmo.local`]);
}
await pool.query(`insert into staff (id, login, name, role) values ($1, 'thomas.ni', 'Thomas Ni', 'admin'), ($2, 'seojin.lee', 'Seojin Lee', 'grader'), ($3, 'rylan.zhang', 'Rylan Zhang', 'grader')`, [ADMIN.sub, STAFF.sub, STAFF2.sub]);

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
  for (const t of ['settings', 'teams', 'students', 'answer_key', 'sheets', 'guts_sets', 'mystery_events', 'claims', 'staff', 'presence', 'clocks']) {
    await refused(as(ANON, `select * from ${t}`), /permission denied/);
  }
  await as(ANON, 'select guts_board()');
  await as(ANON, 'select mystery_board()');
  await refused(as(ANON, `select claim_sheet('ind','01A','x')`), /permission denied/);
  await refused(as(ANON, `select mystery_act('rescue','01',null,1,'5')`), /permission denied/);
  await refused(as(ANON, `select clock_action('guts','start')`), /permission denied/);
  await refused(as(ANON, `select clear_results()`), /permission denied/);
});
await check('a stranger with an account sees nothing and writes nothing', async () => {
  assert.equal((await asRows(STRANGER, 'select * from answer_key')).length, 0);
  assert.equal((await asRows(STRANGER, 'select * from settings')).length, 0);
  await refused(as(STRANGER, `insert into sheets (id, team, answers) values ('01A','01','{1}')`), /row-level security/);
  await refused(as(STRANGER, `select mystery_act('rescue','01',null,1,'5')`), /Sign in/);
  await refused(as(STRANGER, `select claim_sheet('ind','01A','x')`), /row-level security/);
  await refused(as(STRANGER, `select staff_create('Me', 'me', 'admin', 'password123')`), /Only an admin/);
});
await check('admin writes the key, teams, students and settings', async () => {
  await as(ADMIN, `update answer_key set answer = problem::text where round in ('individual','guts')`);
  await as(ADMIN, `update answer_key set answer = (100 + problem)::text where round = 'mystery'`);
  await as(ADMIN, `insert into teams (team, name) select lpad(g::text, 2, '0'), 'Team ' || g from generate_series(1, 6) g`);
  await as(ADMIN, `insert into students (id, team, name) values ('01A','01','Ada'),('01B','01','Bo')`);
  await as(ADMIN, `update settings set md_problems = 15 where id = 1`);
  assert.equal((await asRows(STAFF, `select count(*)::int n from answer_key where answer is not null`))[0].n, 59);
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
await check('staff enter sheets and guts sets, stamped with their own name', async () => {
  await as(STAFF, `insert into sheets (id, team, answers, entered_by) values ('01A','01','{1,2,3}','Somebody Else')`);
  await as(STAFF, `insert into guts_sets (team, set_no, answers) values ('01',1,'{1,2,3,x}')`);
  assert.equal((await asRows(STAFF, `select entered_by from sheets where id = '01A'`))[0].entered_by, 'Seojin Lee');
  assert.equal((await asRows(STAFF, `select entered_by from guts_sets where team = '01'`))[0].entered_by, 'Seojin Lee');
  await as(STAFF2, `update sheets set answers = '{1,2,3,4}' where id = '01A'`);
  assert.equal((await asRows(STAFF, `select entered_by from sheets where id = '01A'`))[0].entered_by, 'Rylan Zhang', 'the last person to save it');
  await refused(as(STAFF, `insert into sheets (id, team) values ('1A','01')`), /check constraint/);
  // The tiebreaker estimate is saved as written, and saving answers alone leaves it be.
  await as(STAFF, `update sheets set tiebreaker = '1,250' where id = '01A'`);
  await as(STAFF, `insert into sheets (id, team, answers) values ('01A','01','{1,2,3,4}') on conflict (id) do update set answers = excluded.answers`);
  assert.equal((await asRows(STAFF, `select tiebreaker from sheets where id = '01A'`))[0].tiebreaker, '1,250');
});
await check('the tiebreaker answer: one row, only admins change it, never on a public board', async () => {
  const r = await as(STAFF, `update answer_key set answer = '1' where round = 'tiebreaker'`);
  assert.equal(r.rowCount, 0);
  await as(ADMIN, `insert into answer_key (round, problem, answer) values ('tiebreaker', 1, '987654') on conflict (round, problem) do update set answer = excluded.answer`);
  assert.deepEqual(indexKey(await asRows(STAFF, 'select * from answer_key')).tiebreaker, ['987654']);
  for (const fn of ['guts_board', 'mystery_board']) assert.ok(!JSON.stringify(await asRows(ANON, `select ${fn}() b`)).includes('987654'), fn);
  await refused(as(ADMIN, `insert into answer_key (round, problem) values ('bogus', 1)`), /check constraint/);
});
await check('a new database starts with the packet\'s team score', async () => {
  const s = (await asRows(STAFF, 'select w_individual, w_guts, w_mystery, best_of from settings'))[0];
  assert.deepEqual([s.w_individual, s.w_guts, s.w_mystery, s.best_of].map(Number), [2, 1, 1, 4]);
});

console.log('locks');
await check('twenty laptops open one sheet at once: exactly one wins', async () => {
  const clients = await Promise.all(Array.from({ length: 20 }, () => pool.connect()));
  try {
    const people = [STAFF, STAFF2];
    const results = await Promise.all(clients.map((c, i) =>
      as(people[i % 2], `select claim_sheet('ind','02A',$1) as holder`, [`tab${i}`], c).then((r) => r.rows[0].holder)));
    const winners = results.filter((h) => h === null);
    assert.equal(winners.length, 1);
    const winner = results.indexOf(null);
    assert.ok(results.every((h, i) => i === winner || h === people[winner % 2].name), 'losers are told who has it');
  } finally {
    clients.forEach((c) => c.release());
  }
});
await check('the holder renews; an abandoned lock is taken over', async () => {
  assert.equal((await asRows(STAFF, `select claim_sheet('ind','03A','me') h`))[0].h, null);
  assert.equal((await asRows(STAFF, `select claim_sheet('ind','03A','me') h`))[0].h, null);
  assert.equal((await asRows(STAFF2, `select claim_sheet('ind','03A','you') h`))[0].h, 'Seojin Lee');
  await pool.query(`update claims set claimed_at = now() - interval '5 minutes' where ref = '03A'`);
  assert.equal((await asRows(STAFF2, `select claim_sheet('ind','03A','you') h`))[0].h, null);
  await as(STAFF, `select release_sheet('ind','03A','me')`);
  assert.equal((await pool.query(`select count(*)::int n from claims where ref='03A'`)).rows[0].n, 1, 'only the holder releases');
  await as(STAFF, `select release_sheet('ind','03A','you')`);
  assert.equal((await pool.query(`select count(*)::int n from claims where ref='03A'`)).rows[0].n, 0);
});

console.log('mystery dive');
await check('a right answer rescues; a wrong one is refused as a rescue but can be logged', async () => {
  await refused(as(STAFF, `select mystery_act('rescue','01',null,1,'999')`), /does not match the key/);
  const ev = (await asRows(STAFF, `select mystery_act('rescue','01',null,1,'101') e`))[0].e;
  assert.equal(ev.kind, 'rescue');
  assert.equal(Number(ev.elapsed_s), 0, 'clock not started yet');
  await as(STAFF, `select mystery_act('wrong','02',null,1,'7')`);
});
await check('a problem is cashed in once per team', async () => {
  await refused(as(STAFF, `select mystery_act('sabotage','01','02',1,'101')`), /already used problem 1/);
  await as(STAFF, `select mystery_act('sabotage','02','01',1,'101')`); // a different team may
});
await check('twenty proctors submit the same team and problem at once: exactly one counts', async () => {
  const clients = await Promise.all(Array.from({ length: 20 }, () => pool.connect()));
  try {
    const results = await Promise.allSettled(clients.map((c) =>
      as(STAFF, `select mystery_act('rescue','03',null,5,'105')`, [], c)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.ok(results.filter((r) => r.status === 'rejected').every((r) => /already used/.test(r.reason.message)));
  } finally {
    clients.forEach((c) => c.release());
  }
});
await check('validation: teams on the list, no self-sabotage, problem range', async () => {
  await refused(as(STAFF, `select mystery_act('rescue','77',null,2,'102')`), /not on the team list/);
  await refused(as(STAFF, `select mystery_act('sabotage','01','01',2,'102')`), /cannot sabotage itself/);
  await refused(as(STAFF, `select mystery_act('sabotage','01','77',2,'102')`), /not on the team list/);
  await refused(as(STAFF, `select mystery_act('rescue','01',null,16,'x')`), /1 to 15/);
  await refused(as(STAFF, `select mystery_act('nuke',null,'02',null,null)`), /Only an admin/);
  await as(ADMIN, `select mystery_act('nuke',null,'02',null,null)`);
  await as(ADMIN, `select mystery_act('salvage',null,'02',null,null)`);
});
await check('the server stamps round-clock time, which stops when paused', async () => {
  await as(ADMIN, `select clock_action('mystery','start')`);
  await sleep(1200);
  const e1 = Number((await asRows(STAFF, `select mystery_act('rescue','04',null,1,'101') e`))[0].e.elapsed_s);
  assert.ok(e1 >= 1 && e1 < 3, `elapsed ${e1}`);
  await as(ADMIN, `select clock_action('mystery','pause')`);
  await sleep(600);
  const e2 = Number((await asRows(STAFF, `select mystery_act('rescue','04',null,2,'102') e`))[0].e.elapsed_s);
  await sleep(600);
  const e3 = Number((await asRows(STAFF, `select mystery_act('rescue','04',null,3,'103') e`))[0].e.elapsed_s);
  assert.equal(e2, e3, 'paused clock does not move');
  await as(ADMIN, `select clock_action('mystery','add', 60)`);
  const c = (await asRows(STAFF, `select * from clocks where round='mystery'`))[0];
  assert.equal(c.duration_s, 2760, '+1 minute lengthens the round');
  assert.ok(Number(c.elapsed_before) >= e2 - 0.01, 'and never winds elapsed time back');
});
await check('undo: own recent action yes, someone else\'s no, admin anything', async () => {
  const mine = (await asRows(STAFF, `select mystery_act('rescue','05',null,9,'109') e`))[0].e;
  assert.equal(mine.entered_by, 'Seojin Lee');
  await refused(as(STAFF2, `select mystery_undo($1, true)`, [mine.id]), /Ask an admin/);
  await as(STAFF, `select mystery_undo($1, true)`, [mine.id]);
  await refused(as(STAFF, `select mystery_undo($1, false)`, [mine.id]), /Only an admin can restore/);
  // While undone the problem is free again; once reused, it cannot be restored.
  await as(STAFF, `select mystery_act('rescue','05',null,9,'109')`);
  await refused(as(ADMIN, `select mystery_undo($1, false)`, [mine.id]), /has since used problem 9/);
});
await check('staff events: admins only, fair to all, sized sensibly; quiet running stops sabotage', async () => {
  await refused(as(STAFF, `select mystery_act('supply',null,null,null,null,15,null)`), /Only an admin/);
  await refused(as(ADMIN, `select mystery_act('supply',null,null,null,null,5000,null)`), /1 to 1000/);
  await refused(as(ADMIN, `select mystery_act('calm',null,null,null,null,null,5)`), /10 seconds to 30 minutes/);
  await refused(as(ADMIN, `select mystery_act('double',null,null,null,null,9,60)`), /1 to 5 times/);
  const sup = (await asRows(ADMIN, `select mystery_act('supply',null,null,null,null,null,null) e`))[0].e;
  assert.equal(Number(sup.amount), 15);
  assert.equal(sup.team, null);
  assert.equal(sup.target, null);
  const calm = (await asRows(ADMIN, `select mystery_act('calm',null,null,null,null,null,null) e`))[0].e;
  assert.equal(Number(calm.duration_s), 120);
  const dbl = (await asRows(ADMIN, `select mystery_act('double',null,null,null,null,3,60) e`))[0].e;
  assert.equal(Number(dbl.amount), 3);
  const sal = (await asRows(ADMIN, `select mystery_act('salvage',null,null,null,null,null,null) e`))[0].e;
  assert.equal(Number(sal.amount), 10);
  assert.equal(sal.target, null);
  // The clock is paused, so a quiet window covers "now" until it is undone.
  const q = (await asRows(ADMIN, `select mystery_act('quiet',null,null,null,null,null,60) e`))[0].e;
  await refused(as(STAFF, `select mystery_act('sabotage','06','02',15,'115')`), /Quiet running: sabotage is off for another 60 seconds/);
  await as(STAFF, `select mystery_act('rescue','06',null,15,'115')`); // rescues still go through
  await as(ADMIN, `select mystery_undo($1, true)`, [q.id]);
  await as(STAFF, `select mystery_act('sabotage','06','02',14,'114')`);
  for (const id of [calm.id, dbl.id, sal.id]) await as(ADMIN, `select mystery_undo($1, true)`, [id]);
});
await check('the public Mystery board carries no answers and no wrong attempts', async () => {
  const b = (await asRows(ANON, 'select mystery_board() b'))[0].b;
  const text = JSON.stringify(b);
  assert.ok(!text.includes('"101"') && !text.includes('109'), 'no answers');
  assert.ok(b.events.every((e) => e[1] !== 'wrong'));
  assert.equal(b.teams.length, 6);
  assert.equal(Number(b.settings.md_start), 200);
  // It replays to the same standings as the portal.
  const events = b.events.map(([id, kind, team, target, elapsed_s, problem, amount, duration_s]) => ({ id, kind, team, target, elapsed_s, problem, amount, duration_s }));
  assert.ok(events.some((e) => e.kind === 'supply' && Number(e.amount) === 15), 'staff events carry their size');
  assert.ok(!events.some((e) => e.kind === 'quiet'), 'undone events are not shown');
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

console.log('accounts');
await check('graders cannot add or change accounts', async () => {
  await refused(as(STAFF, `select staff_create('Parent One', 'parent.one', 'volunteer', 'longpassword1')`), /Only an admin/);
  await refused(as(STAFF, `select staff_update($1, 'X', 'x', 'admin', true)`, [STAFF.sub]), /Only an admin/);
  await refused(as(STAFF, `select staff_set_password($1, 'longpassword1')`, [STAFF.sub]), /Only an admin/);
  await refused(as(STAFF, `insert into staff (id, login, name, role) values (gen_random_uuid(), 'sneaky', 'Sneaky', 'admin')`), /permission denied/);
});
let parent;
await check('an admin adds a parent volunteer, with a hashed password', async () => {
  parent = (await asRows(ADMIN, `select staff_create(' Parent One ', 'parent.one', 'volunteer', 'correct-horse-1') id`))[0].id;
  const u = (await pool.query(`select email, encrypted_password = crypt('correct-horse-1', encrypted_password) ok from auth.users where id = $1`, [parent])).rows[0];
  assert.deepEqual(u, { email: 'parent.one@sfmo.local', ok: true });
  const st = (await asRows(STAFF, `select name, role, active from staff where id = $1`, [parent]))[0];
  assert.deepEqual(st, { name: 'Parent One', role: 'volunteer', active: true });
  assert.equal((await pool.query(`select count(*)::int n from auth.identities where user_id = $1`, [parent])).rows[0].n, 1);
  await refused(as(ADMIN, `select staff_create('Parent One', 'parent.one', 'volunteer', 'another-pass-2')`), /already an account/);
  await refused(as(ADMIN, `select staff_create('P', 'Bad Login', 'volunteer', 'another-pass-2')`), /cannot be used to sign in/);
  await refused(as(ADMIN, `select staff_create('P', 'p.two', 'volunteer', 'short')`), /at least 10/);
  const vol = { role: 'authenticated', sub: parent };
  await as(vol, `insert into sheets (id, team, answers) values ('04B','04','{1}')`);
  assert.equal((await asRows(vol, `select entered_by from sheets where id = '04B'`))[0].entered_by, 'Parent One');
});
await check('an admin renames, resets and turns off accounts; the change bites at once', async () => {
  await as(ADMIN, `select staff_update($1, 'Parent Uno', 'parent.uno', 'volunteer', true)`, [parent]);
  assert.equal((await pool.query(`select email from auth.users where id = $1`, [parent])).rows[0].email, 'parent.uno@sfmo.local');
  await pool.query(`insert into auth.sessions (user_id) values ($1)`, [parent]);
  await as(ADMIN, `select staff_set_password($1, 'new-password-9')`, [parent]);
  assert.equal((await pool.query(`select encrypted_password = crypt('new-password-9', encrypted_password) ok from auth.users where id = $1`, [parent])).rows[0].ok, true);
  assert.equal((await pool.query(`select count(*)::int n from auth.sessions where user_id = $1`, [parent])).rows[0].n, 0, 'signed out everywhere');
  await as(ADMIN, `select staff_update($1, 'Parent Uno', 'parent.uno', 'volunteer', false)`, [parent]);
  const vol = { role: 'authenticated', sub: parent };
  assert.equal((await asRows(vol, `select * from sheets`)).length, 0, 'a turned-off account sees nothing');
  await refused(as(vol, `insert into sheets (id, team) values ('04C','04')`), /row-level security/);
});
await check('an admin cannot lock themselves out', async () => {
  await refused(as(ADMIN, `select staff_update($1, 'Thomas Ni', 'thomas.ni', 'grader', true)`, [ADMIN.sub]), /your own account/);
  await refused(as(ADMIN, `select staff_update($1, 'Thomas Ni', 'thomas.ni', 'admin', false)`, [ADMIN.sub]), /your own account/);
  await refused(as(ADMIN, `select staff_delete($1)`, [ADMIN.sub]), /your own account/);
});
await check('removing an account keeps everything they entered', async () => {
  await as(ADMIN, `select staff_delete($1)`, [parent]);
  assert.equal((await pool.query(`select count(*)::int n from auth.users where id = $1`, [parent])).rows[0].n, 0);
  assert.equal((await asRows(STAFF, `select entered_by from sheets where id = '04B'`))[0].entered_by, 'Parent One');
});
await check('presence: each person writes only their own row', async () => {
  await as(STAFF, `insert into presence (id) values ($1) on conflict (id) do update set last_seen = now()`, [STAFF.sub]);
  await refused(as(STAFF, `insert into presence (id) values ($1)`, [STAFF2.sub]), /row-level security/);
  assert.equal((await asRows(ADMIN, `select * from presence`)).length, 1);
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
  assert.equal(await n('staff'), 3, 'accounts are not results');
  assert.equal((await pool.query(`select count(*)::int n from answer_key where answer is not null`)).rows[0].n, 60);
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

// The online division's site lives in the same Supabase project, in a schema
// called online. This is a stand-in for it, with the same names as ours on
// purpose, so that a statement that reaches too wide shows up as a change.
console.log('a shared database');
const ONLINE = { role: 'authenticated', sub: '00000000-0000-4000-8000-0000000000e1' };
const ONLINE_ADMIN = { role: 'authenticated', sub: '00000000-0000-4000-8000-0000000000e2' };
const TABLES = ['settings', 'clocks', 'answer_key', 'teams', 'students', 'sheets', 'guts_sets', 'mystery_events', 'claims', 'staff', 'presence'];
const PUBLIC_FUNCTIONS = ['guts_board()', 'mystery_board()'];
const online = async () => {
  const one = async (sql) => (await pool.query(sql)).rows;
  const out = {};
  for (const t of [...TABLES, 'graders']) out[t] = await one(`select * from online.${t} order by 1`);
  out.objects = await one(`select c.relname, c.relkind, c.relacl::text acl, c.relrowsecurity rls from pg_class c where c.relnamespace = 'online'::regnamespace order by 1`);
  out.functions = await one(`select oid::regprocedure::text f, md5(prosrc) src, proacl::text acl, proconfig from pg_proc where pronamespace = 'online'::regnamespace order by 1`);
  out.policies = await one(`select * from pg_policies where schemaname = 'online' order by tablename, policyname`);
  out.triggers = await one(`select t.tgname, c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace = 'online'::regnamespace order by 1, 2`);
  out.schema = await one(`select nspacl::text acl from pg_namespace where nspname = 'online'`);
  out.realtime = await one(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'online' order by 1`);
  out.logins = await one(`select * from auth.users where email not like '%@sfmo.local' order by email`);
  out.identities = await one(`select * from auth.identities where user_id in (select id from auth.users where email not like '%@sfmo.local') order by id`);
  out.sessions = await one(`select * from auth.sessions where user_id in (select id from auth.users where email not like '%@sfmo.local') order by id`);
  return JSON.stringify(out);
};
const grading = async () => {
  const out = {};
  for (const t of TABLES) out[t] = (await pool.query(`select * from public.${t} order by 1, 2`)).rows;
  out.logins = (await pool.query(`select * from auth.users where email like '%@sfmo.local' order by email`)).rows;
  return JSON.stringify(out);
};
await pool.query(`
  create schema online;
  grant usage on schema online to anon, authenticated;
  ${[...TABLES, 'graders'].map((t) => `create table online.${t} (id uuid primary key default gen_random_uuid(), note text); insert into online.${t} (note) values ('${t} 1'), ('${t} 2'); grant select, insert, update, delete on online.${t} to authenticated; alter table online.${t} enable row level security; create policy staff_read on online.${t} for select to authenticated using (true); create policy staff_write on online.${t} for all to authenticated using (true) with check (true);`).join('\n')}
  create function online.jwt_email() returns text language sql as 'select null::text';
  create function online.is_admin() returns boolean language sql as 'select true';
  create function online.claim_sheet(text, text, text, text, int) returns text language sql as 'select null::text';
  create function online.clear_results() returns void language sql as 'delete from online.sheets where false';
  alter publication supabase_realtime add table online.sheets;
`);
for (const [who, email] of [[ONLINE, 'team12@online.test'], [ONLINE_ADMIN, 'thomas.ni@online.test']]) {
  await pool.query(`insert into auth.users (id, email, encrypted_password) values ($1, $2, 'untouched')`, [who.sub, email]);
  await pool.query(`insert into auth.identities (id, user_id, provider_id, identity_data, provider) values (gen_random_uuid(), $1, $2, '{}', 'email')`, [who.sub, who.sub]);
  await pool.query(`insert into auth.sessions (user_id) values ($1)`, [who.sub]);
}
const onlineBefore = await online();

await check('running schema.sql again leaves the online schema alone', async () => {
  await pool.query(schema);
  assert.equal(await online(), onlineBefore);
});
await check('schema.sql leaves it alone even with online on the search path', async () => {
  const c = await pool.connect();
  try {
    await c.query('set search_path = public, online');
    await c.query(schema);
  } finally {
    await c.query('reset search_path');
    c.release();
  }
  assert.equal(await online(), onlineBefore);
});
await check('schema.sql stops if it would land in another schema', async () => {
  const c = await pool.connect();
  try {
    await c.query('set search_path = online, public');
    await refused(c.query(schema), /belongs in the public schema/);
  } finally {
    await c.query('reset search_path');
    c.release();
  }
  assert.equal(await online(), onlineBefore);
});
await check('an online sign-in reads nothing here, not even a row count', async () => {
  for (const who of [ONLINE, ONLINE_ADMIN]) {
    for (const t of TABLES) {
      const r = await as(who, `select * from public.${t}`).catch((e) => ({ rowCount: 0, e }));
      assert.equal(r.rowCount, 0, t);
    }
  }
  assert.ok((await asRows(STAFF, 'select 1 from sheets')).length > 0, 'there was something to see');
});
await check('an online sign-in changes nothing here, by table or by function', async () => {
  const before = await grading();
  const attempts = [];
  for (const t of TABLES) {
    const col = (await pool.query(`select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position limit 1`, [t])).rows[0].c;
    attempts.push(`delete from public.${t}`, `update public.${t} set ${col} = ${col}`, `insert into public.${t} select * from public.${t}`, `insert into public.${t} default values`);
  }
  attempts.push(
    `insert into public.sheets (id, team, answers) values ('99A', '99', '{1}')`,
    `insert into public.presence (id) values ('${ONLINE.sub}')`,
    `insert into public.staff (id, login, name, role) values ('${ONLINE.sub}', 'me', 'Me', 'admin')`,
  );
  // Every function a signed-in person may call. A new one has to be added here.
  const calls = {
    'answer_right(text,text)': `answer_right('1', '1')`,
    'claim_sheet(text,text,text,integer)': `claim_sheet('ind', '01A', 'x', 60)`,
    'clear_results()': 'clear_results()',
    'clock_action(text,text,numeric)': `clock_action('guts', 'start', null)`,
    'clock_elapsed(clocks,timestamp with time zone)': `clock_elapsed(null::clocks, now())`,
    'is_admin()': 'is_admin()',
    'is_staff()': 'is_staff()',
    'jwt_uid()': 'jwt_uid()',
    'my_name()': 'my_name()',
    'mystery_act(text,text,text,integer,text,numeric,numeric)': `mystery_act('rescue', '01', null, 1, '101', null, null)`,
    'mystery_undo(bigint,boolean)': 'mystery_undo((select 1), true)',
    'norm_answer(text)': `norm_answer('1')`,
    'release_sheet(text,text,text)': `release_sheet('ind', '01A', 'x')`,
    'staff_create(text,text,text,text)': `staff_create('Me', 'me', 'admin', 'long-password-1')`,
    'staff_delete(uuid)': `staff_delete('${STAFF.sub}')`,
    'staff_set_password(uuid,text)': `staff_set_password('${STAFF.sub}', 'long-password-1')`,
    'staff_update(uuid,text,text,text,boolean)': `staff_update('${STAFF.sub}', 'X', 'x', 'admin', false)`,
  };
  const open = (await pool.query(`select oid::regprocedure::text f from pg_proc where pronamespace = 'public'::regnamespace and prorettype <> 'trigger'::regtype and not exists (select 1 from pg_depend d where d.objid = pg_proc.oid and d.deptype = 'e') and has_function_privilege('authenticated', oid, 'execute') order by 1`)).rows.map((r) => r.f);
  assert.deepEqual(open.filter((f) => !calls[f] && !PUBLIC_FUNCTIONS.includes(f)), [], 'functions this test does not cover');
  for (const f of Object.keys(calls)) assert.ok(open.includes(f), `${f} is gone; take it out of this test`);
  for (const who of [ONLINE, ONLINE_ADMIN]) {
    for (const sql of attempts) await as(who, sql).catch(() => {});
    for (const f of Object.values(calls)) await as(who, `select ${f}`).catch(() => {});
    const r = (await asRows(who, 'select is_admin() a, is_staff() s, my_name() n'))[0];
    assert.deepEqual(r, { a: false, s: false, n: null });
  }
  assert.equal(await grading(), before);
});
await check('a grading admin cannot reach an online sign-in through Accounts', async () => {
  await refused(as(ADMIN, `select staff_set_password($1, 'long-password-1')`, [ONLINE.sub]), /No such account/);
  await refused(as(ADMIN, `select staff_update($1, 'X', 'x', 'grader', true)`, [ONLINE.sub]), /No such account/);
  await refused(as(ADMIN, `select staff_delete($1)`, [ONLINE.sub]), /No such account/);
  // Even with a staff row put there by hand, the sign-in is not ours to change.
  await pool.query(`insert into public.staff (id, login, name, role) values ($1, 'team12', 'Team 12', 'grader')`, [ONLINE.sub]);
  await refused(as(ADMIN, `select staff_set_password($1, 'long-password-1')`, [ONLINE.sub]), /not a grading sign-in/);
  await refused(as(ADMIN, `select staff_update($1, 'X', 'x', 'grader', false)`, [ONLINE.sub]), /not a grading sign-in/);
  await as(ADMIN, `select staff_delete($1)`, [ONLINE.sub]);
  assert.equal((await pool.query(`select 1 from public.staff where id = $1`, [ONLINE.sub])).rowCount, 0, 'the staff row goes');
  assert.equal(await online(), onlineBefore, 'the sign-in stays');
});
await check('the same name can have an account on each side', async () => {
  const id = (await asRows(ADMIN, `select staff_create('Team 12', 'team12', 'grader', 'long-password-1') id`))[0].id;
  await as(ADMIN, `select staff_set_password($1, 'long-password-2')`, [id]);
  await as(ADMIN, `select staff_update($1, 'Team Twelve', 'team.twelve', 'grader', false)`, [id]);
  await as(ADMIN, `select staff_delete($1)`, [id]);
  assert.equal((await pool.query(`select 1 from auth.users where id = $1`, [id])).rowCount, 0);
  assert.equal(await online(), onlineBefore);
});
await check('clearing results and emptying the roster leave the online side alone', async () => {
  await as(ADMIN, 'select clear_results()');
  await as(ADMIN, `delete from students where id <> ''`);
  await as(ADMIN, `delete from teams where team <> ''`);
  assert.equal((await pool.query('select 1 from public.sheets')).rowCount, 0);
  assert.equal(await online(), onlineBefore);
});
await check('no grading function mentions the online schema', async () => {
  const { rows } = await pool.query(`select oid::regprocedure::text f from pg_proc where pronamespace = 'public'::regnamespace and (prosrc ~* '\\monline\\M\\.' or proconfig::text ~* 'online')`);
  assert.deepEqual(rows, []);
});

await pool.end();
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
