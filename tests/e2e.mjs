// Browser tests of the portal and both boards, in practice mode (no server),
// and of the live code against a stand-in for Supabase.
//   node tests/e2e.mjs
// Needs Playwright with Chromium (npm i -D playwright && npx playwright install chromium).

import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'out');
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json', '.txt': 'text/plain',
};

const server = createServer(async (req, res) => {
  try {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
    if (path.startsWith('..')) throw new Error('outside');
    const body = await readFile(join(ROOT, path || 'index.html'));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch();
let passed = 0;
let failed = 0;

async function check(name, fn, { allow = null } = {}) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !allow?.test(m.text()) && errors.push(`console: ${m.text()}`));
  try {
    await fn(page, context);
    if (errors.length) throw new Error(errors.join('\n'));
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(e.message || e).split('\n').join('\n     ')}`);
    await page.screenshot({ path: join(OUT, `${name.replace(/\W+/g, '-')}.png`), fullPage: true }).catch(() => {});
  } finally {
    await context.close();
  }
}

const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

async function signIn(page, name = 'Thomas Ni', password = 'admin') {
  await page.goto(`${BASE}/index.html?demo=1`);
  await page.fill('#signin-name', name);
  await page.fill('#signin-pass', password);
  await page.click('form button[type=submit]');
  await page.waitForSelector('.rail');
}

async function go(page, route) {
  await page.evaluate((r) => (location.hash = r), `#/${route}`);
  await page.waitForTimeout(250);
}

/** Clicks the OK button of the open dialog. */
async function confirm(page) {
  await page.waitForSelector('dialog[open] button[type=submit]');
  await page.click('dialog[open] button[type=submit]');
  await page.waitForTimeout(250);
}

async function toastText(page, re) {
  await page.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(src).test(t.textContent)), re.source, { timeout: 4000 });
}

async function loadSample(page) {
  await go(page, 'admin/settings');
  await page.click('text=Load a sample contest');
  await confirm(page);
  await toastText(page, /Sample contest loaded/);
}

// ---------------------------------------------------------------------------

await check('sign in and every page draws', async (page) => {
  await signIn(page);
  await loadSample(page);
  for (const r of ['', 'individual', 'guts', 'mystery', 'results', 'admin/key', 'admin/teams', 'admin/clocks', 'admin/reports', 'admin/settings', 'admin/accounts']) {
    await go(page, r);
    await page.waitForSelector('main h1');
  }
});

async function setTeamNumbers(page, text) {
  await go(page, 'admin/teams');
  await page.fill('.team-nums', text);
  await page.click('.team-numbers .btn-primary');
  await confirm(page);
}
const teamNums = (page) => page.$$eval('.team-num', (els) => els.map((e) => e.textContent).join(','));

await check('team numbers: a mixed list, trimmed later, teams with papers kept', async (page) => {
  await signIn(page);
  await setTeamNumbers(page, '2, 7, 11-13');
  await page.waitForFunction(() => document.querySelectorAll('.team-row').length === 5);
  expect((await teamNums(page)) === '02,07,11,12,13', `teams were ${await teamNums(page)}`);
  expect((await page.inputValue('.team-nums')) === '02, 07, 11-13', 'the box should show the saved list');

  // A typo is caught before anything is saved.
  await page.fill('.team-nums', '2, 7A');
  await page.waitForSelector('.nums-note .text-danger:has-text("7A")');
  expect(await page.isDisabled('.team-numbers .btn-primary'), 'Save list should be off with a typo');

  // Team 11 has a paper in, so it stays when the box leaves it out.
  await go(page, 'individual');
  await page.fill('#ind-id', '11A');
  await page.fill('.ans-input >> nth=0', '3');
  await page.click('text=Save sheet');
  await toastText(page, /Saved 11A/);
  await setTeamNumbers(page, '2 7');
  await page.waitForFunction(() => document.querySelectorAll('.team-row').length === 3);
  expect((await teamNums(page)) === '02,07,11', `teams were ${await teamNums(page)}`);
});

await check('individual: any student on a listed team, a prompt for one not on the list', async (page) => {
  await signIn(page);
  await setTeamNumbers(page, '1-3');
  await page.waitForFunction(() => document.querySelectorAll('.team-row').length === 3);

  // Only team numbers: no prompt.
  await go(page, 'individual');
  await page.fill('#ind-id', '02c');
  await page.fill('.ans-input >> nth=0', '3');
  await page.click('text=Save sheet');
  await toastText(page, /Saved 02C/);

  // A team that is not on the list is refused.
  await page.fill('#ind-id', '09A');
  await page.fill('.ans-input >> nth=0', '3');
  await page.click('text=Save sheet');
  await page.waitForSelector('.form-error:has-text("no team 09")');
  await page.click('text=Clear');
  await confirm(page);

  // With a student list, someone missing from it asks first.
  await go(page, 'admin/teams');
  await page.fill('input[aria-label="New student ID"]', '01A');
  await page.fill('input[aria-label="New student name"]', 'Ada Lovelace');
  await page.click('text=Add student');
  await toastText(page, /Saved 01A/);
  await go(page, 'individual');
  await page.fill('#ind-id', '01B');
  await page.fill('.ans-input >> nth=0', '3');
  await page.click('text=Save sheet');
  await page.waitForSelector('dialog[open] h2:has-text("Save 01B anyway?")');
  await confirm(page);
  await toastText(page, /Saved 01B/);
});

await check('tiebreaker: the box, the answer, and the places it decides', async (page) => {
  await signIn(page);
  await setTeamNumbers(page, '1-3');
  await page.waitForFunction(() => document.querySelectorAll('.team-row').length === 3);
  await go(page, 'admin/key');
  await page.fill('input[aria-label="Individual problem 1"]', '3');
  await page.click('text=Save Individual key');
  await toastText(page, /Saved 1 answer in the Individual key/);

  await go(page, 'individual');
  const enter = async (id, estimate) => {
    await page.fill('#ind-id', id);
    await page.press('#ind-id', 'Enter');
    await page.fill('.ans-input >> nth=0', '3');
    // Enter on problem 20 goes to the estimate, and from there to Save.
    await page.focus('input[aria-label="Problem 20"]');
    await page.keyboard.press('Enter');
    if (estimate) await page.keyboard.type(estimate);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await toastText(page, new RegExp(`Saved ${id}: 1`));
    await page.waitForFunction(() => document.querySelector('#ind-id').value === '');
    expect((await page.inputValue('input[aria-label="Tiebreaker estimate"]')) === '', 'the box should empty after saving');
  };
  await enter('01A', '900');
  await enter('02A', '1,300');
  await enter('03A', '');

  // Something that is not a number says so. A saved estimate comes back.
  await page.fill('#ind-id', '02A');
  await page.waitForFunction(() => document.querySelector('input[aria-label="Tiebreaker estimate"]').value === '1,300');
  await page.fill('input[aria-label="Tiebreaker estimate"]', 'about 5');
  await page.waitForSelector('.tie-hint.text-danger:has-text("Not a number")');
  await page.fill('input[aria-label="Tiebreaker estimate"]', '1,300');
  await page.waitForSelector('.tie-hint:not(.text-danger)');

  const places = async () => {
    await go(page, 'results');
    await page.click('.tabs button:has-text("Individual")');
    await page.waitForSelector('.results-body tbody tr');
    return page.$$eval('.results-body tbody tr', (trs) => trs.map((tr) => `${tr.children[0].textContent} ${tr.children[1].textContent}`).join(', '));
  };
  let got = await places();
  expect(got === '1st 01A, 1st 02A, 1st 03A', `before the answer: ${got}`);
  await page.waitForSelector('.note-warn:has-text("No tiebreaker answer in the key yet")');

  await go(page, 'admin/key');
  await page.fill('input[aria-label="Tiebreaker answer"]', 'twelve');
  expect(await page.isDisabled('text=Save tiebreaker answer'), 'the answer has to be a number');
  await page.fill('input[aria-label="Tiebreaker answer"]', '1250');
  await page.click('text=Save tiebreaker answer');
  await toastText(page, /Saved the tiebreaker answer/);
  got = await places();
  expect(got === '1st 02A, 2nd 01A, 3rd 03A', `after the answer: ${got}`);
  await page.waitForSelector('.note-warn:has-text("no tiebreaker estimate: 03A")');
  await page.waitForSelector('td:has-text("1,300 · off by 50")');
});

await check('individual: an estimate typed but not saved survives a reload', async (page) => {
  await signIn(page);
  await setTeamNumbers(page, '1-3');
  await page.waitForFunction(() => document.querySelectorAll('.team-row').length === 3);
  await go(page, 'individual');
  await page.fill('#ind-id', '01A');
  await page.fill('input[aria-label="Tiebreaker estimate"]', '77');
  page.on('dialog', (d) => d.accept());
  await page.reload();
  await page.click('text=Bring them back');
  await page.waitForFunction(() => document.querySelector('input[aria-label="Tiebreaker estimate"]').value === '77');
});

await check('guts: save a set', async (page) => {
  await signIn(page);
  await loadSample(page);
  await go(page, 'guts');
  await page.fill('#guts-team', '12');
  await page.press('#guts-team', 'Enter');
  await page.fill('#guts-set', '1');
  await page.press('#guts-set', 'Enter');
  await page.fill('.ans-input >> nth=0', '101');
  await page.click('text=Save set');
  await toastText(page, /Saved team 12, set 1: 1 right/);
});

await check('mystery: rescue, staff events, quiet running stops sabotage', async (page) => {
  await signIn(page);
  await loadSample(page);
  await go(page, 'mystery');
  // Problems 12-15 are unused in the sample; the key for p is 200+p.
  await page.fill('#md-team', '01');
  await page.press('#md-team', 'Enter');
  await page.fill('#md-problem', '12');
  await page.press('#md-problem', 'Enter');
  await page.fill('#md-answer', '212');
  await page.press('#md-answer', 'Enter');
  await page.waitForSelector('.verdict-right');
  await page.click('.btn-rescue');
  await toastText(page, /Team 01 rescued: \+20/);

  // Double rescue makes the next rescue worth 40.
  await page.click('.staff-double .btn-staff');
  await confirm(page);
  await toastText(page, /Double rescue/);
  await page.waitForSelector('.effect-double');
  await page.fill('#md-team', '02');
  await page.press('#md-team', 'Enter');
  await page.fill('#md-problem', '13');
  await page.fill('#md-answer', '213');
  await page.press('#md-answer', 'Enter');
  await page.waitForSelector('.btn-rescue:has-text("+40")');
  await page.click('.btn-rescue');
  await toastText(page, /\+40/);

  // Quiet running: the sabotage button is off.
  await page.click('.staff-quiet .btn-staff');
  await confirm(page);
  await page.waitForSelector('.effect-quiet');
  await page.fill('#md-team', '03');
  await page.press('#md-team', 'Enter');
  await page.fill('#md-problem', '14');
  await page.fill('#md-answer', '214');
  await page.press('#md-answer', 'Enter');
  await page.waitForSelector('.verdict-right');
  expect(await page.isDisabled('.btn-sabotage'), 'sabotage should be off during quiet running');
  await page.waitForSelector('text=Quiet running: sabotage is off');

  // Supply drop shows in the log; undo it.
  await page.click('text=Clear');
  await page.click('.staff-supply .btn-staff');
  await confirm(page);
  await page.waitForSelector('.log-supply');
  const before = await page.$$eval('.log-supply', (e) => e.length);
  await page.click('.log-row.log-supply >> nth=0 >> button');
  await confirm(page);
  await page.waitForFunction((n) => document.querySelectorAll('.log-supply.log-undone').length >= 1 && document.querySelectorAll('.log-supply').length === n, before);
});

await check('results tabs and problem check', async (page) => {
  await signIn(page);
  await loadSample(page);
  await go(page, 'results');
  for (const t of ['Individual', 'Guts', 'Mystery Dive', 'Problem check', 'Teams overall']) {
    await page.click(`.tabs button:has-text("${t}")`);
    await page.waitForSelector('.table, .problem-check, .muted');
  }
});

/** Clicks something that downloads, saying yes to the "not final" question; returns the file. */
async function downloadFrom(page, selector) {
  const wait = page.waitForEvent('download', { timeout: 60000 });
  await page.click(selector);
  await confirm(page);
  const d = await wait;
  return { name: d.suggestedFilename(), bytes: await readFile(await d.path()) };
}
/** The file names listed in a ZIP. */
function zipNames(bytes) {
  const names = [];
  for (let p = 0; bytes.readUInt32LE(p) === 0x04034b50;) {
    const n = bytes.readUInt16LE(p + 26);
    names.push(bytes.toString('utf8', p + 30, p + 30 + n));
    expect(bytes.toString('latin1', p + 30 + n, p + 35 + n) === '%PDF-', `${names.at(-1)} is not a PDF`);
    p += 30 + n + bytes.readUInt32LE(p + 18);
  }
  return names;
}

await check('score reports: preview, one PDF per ID, one PDF to print, CSV', async (page) => {
  await signIn(page);
  await loadSample(page);
  await go(page, 'admin/reports');
  await page.waitForSelector('h2:has-text("30 reports ready")');
  await page.waitForSelector('.note-warn:has-text("Not final yet")');

  // The preview follows the list and the search box.
  await page.click('.report-item[data-id="02C"]');
  const text = () => page.textContent('.report-page');
  expect((await text()).includes('02C') && !(await text()).includes('02A'), 'the page should be about 02C only');
  await page.fill('input[aria-label="Find a report"]', '07b');
  await page.waitForFunction(() => document.querySelectorAll('.report-item').length === 1);
  const one = await downloadFrom(page, '.report-bar .btn');
  expect(one.name === '07B.pdf' && one.bytes.toString('latin1', 0, 5) === '%PDF-', `got ${one.name}`);
  expect(!one.bytes.includes('/Subtype /Image'), 'plain names should be text');
  await page.fill('input[aria-label="Find a report"]', '');

  const all = await downloadFrom(page, 'text=Download PDFs (ZIP)');
  await toastText(page, /Downloaded 30 reports\./);
  const names = zipNames(all.bytes);
  expect(names.length === 30 && names[0] === '01A.pdf' && names[29] === '08B.pdf', `ZIP held ${names.join(' ')}`);

  const print = await downloadFrom(page, 'text=One PDF to print');
  expect((print.bytes.toString('latin1').match(/\/Type \/Page\b/g) || []).length === 30, 'one page each');

  const csv = (await downloadFrom(page, 'text=Download CSV')).bytes.toString('utf8').trim().split('\n');
  expect(csv.length === 31 && csv[0].startsWith('id,name,team,') && csv[1].startsWith('01A,'), 'CSV rows');

  // Students with no paper are left out unless asked for.
  await page.click('text=Include 18 students');
  await page.waitForSelector('h2:has-text("48 reports ready")');
});

await check('score reports: a name our font cannot write is drawn, not blank', async (page) => {
  await signIn(page);
  await loadSample(page);
  await go(page, 'admin/teams');
  await page.fill('input[aria-label="New student ID"]', '01A');
  await page.fill('input[aria-label="New student name"]', 'Nguy\u1ec5n Minh Anh');
  await page.click('text=Add student');
  await toastText(page, /Saved 01A/);
  await go(page, 'admin/reports');
  await page.click('.report-item[data-id="01A"]');
  const one = await downloadFrom(page, '.report-bar .btn');
  expect(one.bytes.includes('/Subtype /Image'), 'the name should be drawn as a picture');
});

await check('a grader cannot open admin pages', async (page) => {
  await signIn(page, 'Pat Grader', 'x');
  const admin = await page.$('.rail-nav a[href="#/admin/key"], .rail-nav a:has-text("Admin")');
  expect(!admin, 'grader should not see Admin');
  await go(page, 'admin/key');
  await page.waitForTimeout(200);
  expect(!(await page.$('.key-grid, .admin-key')), 'grader reached the key page');
  await go(page, 'admin/reports');
  expect(!(await page.$('.reports')), 'grader reached the reports');
});

await check('guts board draws from practice data', async (page) => {
  await signIn(page);
  await loadSample(page);
  await page.goto(`${BASE}/guts.html?demo=1`);
  await page.waitForSelector('.g-row', { timeout: 8000 });
  await page.screenshot({ path: join(OUT, 'board-guts.png') });
});

await check('mystery board draws one sub per team', async (page) => {
  await signIn(page);
  await loadSample(page);
  await page.goto(`${BASE}/mystery.html?demo=1`);
  await page.waitForSelector('.sub', { timeout: 8000 });
  const subs = await page.$$eval('.sub', (e) => e.length);
  expect(subs >= 1, 'no subs drawn');
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(OUT, 'board-mystery.png') });
});

// ---------------------------------------------------------------------------
// The live code, against a stand-in for Supabase. The real project is shared
// with the online site, so realtime running out must not stop the grading.
// ---------------------------------------------------------------------------

const ME = '00000000-0000-4000-8000-00000000000b';
const ORIGIN = 'https://auyqatsqxhfdxlsmmiev.supabase.co';

async function fakeSupabase(page, { staff = true, realtime = 'ok' } = {}) {
  const f = { realtime, down: false, joins: 0, sockets: [], profiles: new Set(), paths: new Set(), tables: {
    staff: staff ? [{ id: ME, login: 'seojin.lee', name: 'Seojin Lee', role: 'admin', active: true }] : [],
    settings: [{ id: 1 }],
    clocks: ['individual', 'guts', 'mystery'].map((round) => ({ round, running: false, started_at: null, elapsed_before: 0, duration_s: 3600 })),
    teams: [{ team: '02', name: 'Two', dq: false }], students: [], sheets: [], guts_sets: [], mystery_events: [], answer_key: [], presence: [], claims: [],
  } };
  // Practice speeds: poll every second instead of every fifteen.
  await page.route('**/assets/config.js*', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replace('POLL_MS: 15000', 'POLL_MS: 1000') });
  });
  const user = { id: ME, aud: 'authenticated', role: 'authenticated', email: 'seojin.lee@sfmo.local', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  await page.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (f.down) return route.fulfill({ status: 503, headers, json: { message: 'upstream connect error' } });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    f.paths.add(pathname);
    if (pathname === '/auth/v1/token') return route.fulfill({ headers, json: { access_token: 'x.e30.x', refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user } });
    if (pathname === '/auth/v1/user') return route.fulfill({ headers, json: user });
    if (pathname.startsWith('/auth/')) return route.fulfill({ status: 204, headers });
    f.profiles.add(req.headers()['accept-profile'] || req.headers()['content-profile']);
    if (pathname.startsWith('/rest/v1/rpc/')) return route.fulfill({ headers, json: { now: new Date().toISOString(), teams: [], clock: f.tables.clocks[1], settings: {} } });
    const rows = f.tables[pathname.slice('/rest/v1/'.length)];
    return rows ? route.fulfill({ headers, json: rows }) : route.fulfill({ status: 404, headers, json: { message: `no table ${pathname}` } });
  });
  await page.routeWebSocket(/supabase\.co\/realtime/, (ws) => {
    f.sockets.push(ws);
    ws.onMessage((raw) => {
      const m = JSON.parse(raw);
      const reply = (status, response = {}) => ws.send(JSON.stringify({ topic: m.topic, event: 'phx_reply', ref: m.ref, payload: { status, response } }));
      if (m.event !== 'phx_join') return reply('ok');
      f.joins++;
      f.topic = m.topic;
      if (f.realtime !== 'ok') return reply('error', { reason: 'too_many_connections' });
      return reply('ok', { postgres_changes: m.payload.config.postgres_changes.map((c, i) => ({ id: i + 1, ...c })) });
    });
  });
  return f;
}

async function liveSignIn(page) {
  await page.goto(`${BASE}/index.html`);
  await page.fill('#signin-name', 'Seojin Lee');
  await page.fill('#signin-pass', 'a-long-password');
  await page.click('form button[type=submit]');
}
const conn = (page, text, timeout = 9000) => page.waitForFunction((t) => document.querySelector('.conn')?.textContent === t, text, { timeout });

await check('live: only the public schema, and sign-out leaves the online site signed in', async (page) => {
  const f = await fakeSupabase(page);
  await page.addInitScript(() => localStorage.setItem('sfmo-online-auth', 'theirs'));
  await liveSignIn(page);
  await page.waitForSelector('.rail');
  await conn(page, 'Live');
  await go(page, 'admin/teams');
  await page.waitForFunction(() => document.querySelector('.team-num')?.textContent.includes('02'));
  expect([...f.profiles].join() === 'public', `schemas asked for: ${[...f.profiles]}`);
  expect(/sfmo-grading-/.test(f.topic), `channel ${f.topic}`);
  const names = await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]);
  const other = names.filter((k) => !k.startsWith('sfmo-grading-') && k !== 'sfmo-online-auth');
  expect(!other.length, `browser storage outside sfmo-grading-: ${other}`);
  await page.click('text=Sign out');
  await page.waitForSelector('#signin-name');
  expect((await page.evaluate(() => localStorage.getItem('sfmo-online-auth'))) === 'theirs', 'the online sign-in was removed');
  expect((await page.evaluate(() => localStorage.getItem('sfmo-grading-auth'))) === null, 'still signed in here');
});

await check('live: a sign-in that is not grading staff gets no further', async (page) => {
  const f = await fakeSupabase(page, { staff: false });
  await liveSignIn(page);
  await page.waitForFunction(() => /turned off|not a grading/i.test(document.body.textContent));
  expect(!(await page.$('.rail')), 'the grading pages opened');
  expect((await page.evaluate(() => localStorage.getItem('sfmo-grading-auth'))) === null, 'the session was kept');
  expect([...f.paths].filter((p) => p.startsWith('/rest/')).join() === '/rest/v1/staff', `read ${[...f.paths]}`);
});

await check('live: with no realtime left, changes still arrive and nobody is told to stop', async (page) => {
  const f = await fakeSupabase(page, { realtime: 'full' });
  await liveSignIn(page);
  await page.waitForSelector('.rail');
  await go(page, 'admin/teams');
  await page.waitForFunction(() => document.querySelectorAll('.team-num').length === 1);
  await page.waitForTimeout(1500);
  expect(f.joins >= 1, 'realtime was never tried');
  expect(!(await page.isVisible('.statusbar')), 'it said Not connected while the database answers');
  f.tables.teams.push({ team: '07', name: 'Seven', dq: false });
  await page.waitForFunction(() => document.querySelectorAll('.team-num').length === 2, null, { timeout: 5000 });
  await conn(page, 'Live');
  // The database stops answering as well: now it says so, until it answers again.
  f.down = true;
  await conn(page, 'Offline');
  expect(await page.isVisible('.statusbar'), 'nothing said it was offline');
  f.down = false;
  await conn(page, 'Live');
  // Realtime comes back by itself.
  f.realtime = 'ok';
  const at = f.joins;
  await page.waitForTimeout(6000);
  expect(f.joins > at, 'it did not try realtime again');
  const settled = f.joins;
  await page.waitForTimeout(4000);
  expect(f.joins === settled, `kept rejoining: ${settled} then ${f.joins}`);
  await conn(page, 'Live');
}, { allow: /status of 503/ });

await check('live: a channel the server closes is joined again, once', async (page) => {
  const f = await fakeSupabase(page);
  await liveSignIn(page);
  await page.waitForSelector('.rail');
  await conn(page, 'Live');
  await page.waitForTimeout(500);
  const before = f.joins;
  f.sockets.at(-1).send(JSON.stringify({ topic: f.topic, event: 'phx_close', ref: null, payload: {} }));
  await page.waitForTimeout(8000);
  expect(f.joins === before + 1, `joined ${f.joins - before} times`);
  await conn(page, 'Live');
});

await browser.close();
server.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
