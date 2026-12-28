// The grading portal: sign-in, the page frame and the router.

import { APP_VERSION, resolvedConfig, writeOverride, readOverride } from './config.js?v=2026.12.28.1';
import { createStore } from './store.js?v=2026.12.28.1';
import { rememberName, clockPhase, clockRemaining, clockElapsed, formatClock, keyGaps, plural } from './screens-common.js?v=2026.12.28.1';
import { h, fill, confirmBox } from './ui.js?v=2026.12.28.1';
import { slideIndicator, stagger, countTo, rollText } from './motion.js?v=2026.12.28.1';
import { individualScreen, gutsScreen } from './screens-entry.js?v=2026.12.28.1';
import { mysteryScreen } from './screens-mystery.js?v=2026.12.28.1';
import { resultsScreen } from './screens-results.js?v=2026.12.28.1';
import { reportsScreen } from './screens-reports.js?v=2026.12.28.1';
import { keyScreen, teamsScreen, clocksScreen, settingsScreen, accountsScreen } from './screens-admin.js?v=2026.12.28.1';

const cfg = resolvedConfig(location.search);
const root = document.getElementById('app');
const NAMES_KEY = 'sfmo-grading-names';

let store = null;
let current = null; // { route, screen }
let ignoreHash = false;

const ROUTES = {
  '': { title: 'Home', make: homeScreen, bare: true },
  individual: { n: '01', title: 'Individual', make: individualScreen, head: 'Individual', lede: 'Type the ID from the top of the sheet, then each answer exactly as written.' },
  guts: { n: '02', title: 'Guts', make: gutsScreen, head: 'Guts', lede: 'Type the team number and the set, then the answers on that slip.' },
  mystery: { n: '03', title: 'Mystery Dive', make: mysteryScreen, head: 'Mystery Dive', lede: 'Check the answer a team brings, then record what the team chooses.' },
  results: { n: '04', title: 'Results', make: resultsScreen, head: 'Results', lede: 'Standings update as papers come in.' },
  'admin/key': { n: '05', title: 'Answer key', make: keyScreen, admin: true, head: 'Answer key' },
  'admin/teams': { n: '05', title: 'Teams', make: teamsScreen, admin: true, head: 'Teams' },
  'admin/clocks': { n: '05', title: 'Clocks', make: clocksScreen, admin: true, head: 'Clocks' },
  'admin/reports': { n: '05', title: 'Reports', make: reportsScreen, admin: true, head: 'Score reports', lede: 'One page for each competitor ID, with their scores and where they landed in the field.' },
  'admin/settings': { n: '05', title: 'Settings', make: settingsScreen, admin: true, head: 'Settings' },
  'admin/accounts': { n: '05', title: 'Accounts', make: accountsScreen, admin: true, head: 'Accounts' },
};
const ADMIN_PAGES = ['admin/key', 'admin/teams', 'admin/clocks', 'admin/reports', 'admin/settings', 'admin/accounts'];

const demoSuffix = () => (cfg.DEMO ? '?demo=1' : '');

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function boot() {
  document.documentElement.dataset.mode = cfg.DEMO ? 'demo' : 'live';
  try {
    store = await createStore(cfg);
  } catch (e) {
    return fatal('The page did not load fully.', e.message);
  }
  const r = await store.restore().catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) return signInScreen(r.error);
  return enter(r.offline);
}

function fatal(title, detail) {
  fill(root, h('main', { class: 'fatal' },
    h('div', { class: 'card', style: { maxWidth: '28rem' } },
      h('h1', null, title),
      detail ? h('p', { class: 'muted' }, detail) : null,
      h('button', { class: 'btn btn-primary', onClick: () => location.reload() }, 'Reload'))));
}

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------

function signInScreen(message) {
  const names = JSON.parse(localStorage.getItem(NAMES_KEY) || '[]');
  const name = h('input', { class: 'input input-lg', id: 'signin-name', autocomplete: 'username', autocapitalize: 'words', spellcheck: 'false', required: true });
  const pass = h('input', { class: 'input input-lg', id: 'signin-pass', type: 'password', autocomplete: 'current-password', required: true });
  const err = h('p', { class: 'form-error', role: 'alert', hidden: !message }, message || '');
  const btn = h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Sign in');

  const chips = names.length
    ? h('div', { class: 'chips' },
      names.map((n) => h('button', { class: 'chip', type: 'button', onClick: () => { name.value = n; pass.focus(); } }, n)))
    : null;

  const form = h('form', { class: 'signin-card', novalidate: true },
    h('span', { class: 'eyebrow' }, cfg.DEMO ? 'Practice mode' : 'Staff sign-in'),
    h('h1', null, 'Grading'),
    cfg.DEMO
      ? h('div', { class: 'note note-demo' },
        'Everything stays in this browser and never reaches the real results. Any name works; the password ',
        h('code', null, 'admin'), ' opens the admin pages.')
      : null,
    h('label', { class: 'field', htmlFor: 'signin-name' }, h('span', null, 'Your name'), name),
    chips,
    h('label', { class: 'field', htmlFor: 'signin-pass' }, h('span', null, 'Password'), pass),
    err,
    btn,
    h('p', { class: 'muted small' }, cfg.DEMO
      ? h('a', { href: location.pathname }, 'Leave practice mode')
      : ['No account, or forgot your password? Ask Thomas. ', h('a', { href: '?demo=1' }, 'Practice mode')]),
    connectionPanel(),
    h('p', { class: 'version' }, `v${APP_VERSION}`));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    const r = await store.signIn(name.value, pass.value);
    if (!r.ok) {
      btn.disabled = false;
      btn.textContent = 'Sign in';
      err.textContent = r.error;
      err.hidden = false;
      pass.select();
      return;
    }
    localStorage.setItem(NAMES_KEY, JSON.stringify(rememberName(names, store.me.name)));
    enter(false);
  });

  fill(root, h('main', { class: 'signin' },
    h('section', { class: 'signin-art', 'aria-hidden': 'true' },
      h('div', { class: 'grid-lines' }),
      h('span', { class: 'eyebrow', style: { color: '#8f887a' } }, 'San Francisco Math Open'),
      h('div', { class: 'big' }, 'SFMO', h('br'), h('em', null, '2027')),
      h('div', { class: 'foot' }, 'Saturday, January 16, 2027 · In person')),
    h('section', { class: 'signin-pane' }, form)));
  (names.length ? pass : name).focus();
  if (names.length) name.value = names[0];
}

function connectionPanel() {
  if (cfg.DEMO) return null;
  const o = readOverride();
  const url = h('input', { class: 'input', value: o?.url || '', placeholder: cfg.SUPABASE_URL, spellcheck: 'false' });
  const key = h('input', { class: 'input', value: o?.key || '', placeholder: 'publishable key', spellcheck: 'false' });
  return h('details', { class: 'connection' },
    h('summary', null, 'Connection'),
    h('p', { class: 'muted small' }, 'Only if Thomas asks you to point this laptop at a different database. Leave blank for the normal one.'),
    h('label', { class: 'field' }, h('span', null, 'Project URL'), url),
    h('label', { class: 'field' }, h('span', null, 'Publishable key'), key),
    h('button', { class: 'btn', type: 'button', onClick: () => { writeOverride(url.value.trim(), key.value.trim()); location.reload(); } }, 'Save and reload'));
}

// ---------------------------------------------------------------------------
// Signed in
// ---------------------------------------------------------------------------

let statusBar;
let navEl;
let navLinks = {};
let connEl;
let main;
let adminNav;

const ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17L17 7M9 7h8v8"/></svg>';

async function enter(offline) {
  const me = store.me;
  statusBar = h('div', { class: 'statusbar', hidden: true, role: 'status' });
  main = h('main', { class: 'main', id: 'main' }, h('div', { class: 'loading' }, 'Loading'));
  connEl = h('div', { class: 'conn' }, h('i'), h('span', null, 'Live'));

  const link = (route, n, label) => (navLinks[route] = h('a', { href: `#/${route}` },
    h('span', { class: 'n' }, n), h('span', null, label), h('span', { class: 'meta' })));
  navEl = h('nav', { class: 'rail-nav', 'aria-label': 'Main' },
    link('individual', '01', 'Individual'),
    link('guts', '02', 'Guts'),
    link('mystery', '03', 'Mystery Dive'),
    link('results', '04', 'Results'),
    me.admin ? link('admin/key', '05', 'Admin') : null);
  adminNav = me.admin ? h('div', { class: 'subnav' }, ADMIN_PAGES.map((p) => h('a', { href: `#/${p}`, dataset: { route: p } }, ROUTES[p].title))) : null;

  fill(root, h('div', { class: 'shell' },
    h('aside', { class: 'rail' },
      h('a', { class: 'mark', href: '#/' },
        h('span', { class: 'mark-sfmo' }, 'SFMO'), h('span', { class: 'mark-year' }, '27'),
        h('span', { class: 'mark-sub' }, 'Grading')),
      navEl,
      h('div', { class: 'rail-foot' },
        connEl,
        h('div', null, h('div', { class: 'me-name' }, me.name), h('div', { class: 'me-role' }, me.admin ? 'Admin' : me.role === 'volunteer' ? 'Volunteer' : 'Grader')),
        h('button', { class: 'btn btn-sm', type: 'button', onClick: signOut }, 'Sign out'))),
    h('div', { class: 'stage' },
      cfg.DEMO ? h('div', { class: 'demo-strip' }, 'Practice mode · nothing here reaches the real results') : null,
      statusBar,
      main)));

  store.onStatus(showStatus);
  showStatus(offline ? 'offline' : store.status);
  try {
    await store.load();
  } catch (e) {
    showStatus('offline');
    fill(main, h('div', { class: 'card' },
      h('h1', null, 'Could not load the results'),
      h('p', null, e.message),
      h('button', { class: 'btn btn-primary', onClick: () => location.reload() }, 'Try again')));
    store.start();
    return;
  }
  store.start();
  store.on((table) => {
    if (table === 'staff' && store.mode === 'live' && !store.data.staff.some((s) => s.id === me.id && s.active)) {
      // An admin turned this account off: stop at once.
      store.signOut().then(() => location.reload());
      return;
    }
    current?.screen.update?.(table);
    navMeta();
  });
  window.addEventListener('hashchange', onHash);
  window.addEventListener('beforeunload', (e) => {
    if (current?.screen.dirty?.()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  window.addEventListener('resize', () => {
    slideIndicator(navEl, '.active', { vertical: true });
    if (adminNav?.isConnected) slideIndicator(adminNav, '.active');
  });
  setInterval(() => {
    current?.screen.tick?.();
    navMeta();
  }, 1000);
  route();
}

function showStatus(s) {
  if (!statusBar) return;
  const off = s === 'offline';
  connEl.classList.toggle('off', off);
  connEl.lastChild.textContent = off ? 'Offline' : s === 'connecting' ? 'Connecting' : 'Live';
  statusBar.hidden = !off;
  statusBar.className = 'statusbar statusbar-off';
  statusBar.textContent = 'Not connected. Keep the papers; anything you have typed stays on screen. Saving works again once the wifi is back.';
}

/** The small live numbers beside each menu item. */
function navMeta() {
  const d = store.data;
  const s = store.settings();
  const teams = d.teams.filter((t) => !t.dq);
  const students = d.students.filter((x) => !x.dq).length;
  const set = (r, text) => {
    const m = navLinks[r]?.querySelector('.meta');
    if (m && m.textContent !== text) m.textContent = text;
  };
  set('individual', students ? `${d.sheets.length}/${students}` : d.sheets.length ? String(d.sheets.length) : '');
  set('guts', teams.length ? `${d.gutsSets.length}/${teams.length * s.guts_sets}` : '');
  const mc = d.clocks.mystery;
  const ph = clockPhase(mc, store.serverNow());
  set('mystery', ph === 'running' || ph === 'paused' ? formatClock(clockRemaining(mc, store.serverNow())) : ph === 'over' ? 'done' : '');
}

function currentRoute() {
  return location.hash.replace(/^#\/?/, '').replace(/\/$/, '');
}

async function onHash() {
  if (ignoreHash) {
    ignoreHash = false;
    return;
  }
  const warn = current?.screen.dirty?.();
  if (warn) {
    const leave = await confirmBox({ title: 'Leave without saving?', body: warn, ok: 'Leave', danger: true });
    if (!leave) {
      ignoreHash = true;
      location.hash = `#/${current.route}`;
      return;
    }
  }
  route();
}

let enterTimer = null;

function route() {
  let r = currentRoute();
  let def = ROUTES[r];
  if (!def || (def.admin && !store.me.admin)) {
    r = '';
    def = ROUTES[''];
    if (location.hash && location.hash !== '#/') {
      ignoreHash = true;
      location.hash = '#/';
    }
  }
  current?.screen.destroy?.();
  const ctx = { store, cfg, me: store.me, demoSuffix: demoSuffix(), go: (to) => (location.hash = `#/${to}`) };
  const screen = def.make(ctx);
  current = { route: r, screen };
  document.title = `${def.title} · ${cfg.CONTEST_NAME} grading`;

  const parts = [];
  if (def.admin) {
    adminNav.querySelectorAll('a').forEach((a) => a.classList.toggle('active', a.dataset.route === r));
    parts.push(adminNav);
  }
  if (!def.bare) {
    parts.push(h('header', { class: 'page-head' },
      h('span', { class: 'eyebrow' }, def.admin ? `${def.n} · Admin` : `${def.n} · ${def.title}`),
      h('h1', null, def.head),
      def.lede ? h('p', { class: 'lede' }, def.lede) : null));
  }
  parts.push(screen.el);
  fill(main, parts);

  // Menu highlight glides to the new page; the page rises in.
  Object.entries(navLinks).forEach(([k, a]) => a.classList.toggle('active', k === r || (k === 'admin/key' && r.startsWith('admin/'))));
  slideIndicator(navEl, '.active', { vertical: true });
  if (def.admin) slideIndicator(adminNav, '.active');
  main.classList.remove('enter');
  void main.offsetWidth;
  stagger(main, '.page-head, .subnav, .card, .tile, .table-wrap, .note');
  main.classList.add('enter');
  clearTimeout(enterTimer);
  enterTimer = setTimeout(() => main.classList.remove('enter'), 1200);

  screen.mounted?.();
  screen.focus?.();
  navMeta();
  window.scrollTo({ top: 0 });
}

async function signOut() {
  const warn = current?.screen.dirty?.();
  if (warn && !(await confirmBox({ title: 'Sign out without saving?', body: warn, ok: 'Sign out', danger: true }))) return;
  current?.screen.destroy?.();
  current = null;
  await store.signOut();
  location.reload();
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------

function homeScreen({ store: st, me, demoSuffix: ds }) {
  const tiles = {};
  const tile = (key, href, n, title) => {
    const big = h('span', { class: 'tile-big' });
    const sub = h('span', { class: 'tile-sub' });
    const barFill = h('i');
    const bar = h('div', { class: 'bar' }, barFill);
    const arrow = h('span', { class: 'tile-arrow' });
    arrow.innerHTML = ARROW;
    tiles[key] = { big, sub, barFill, bar };
    return h('a', { class: 'tile', href }, arrow, h('span', { class: 'tile-n' }, n), h('span', { class: 'tile-title' }, title), big, sub, bar);
  };
  const warnEl = h('div');
  const hello = h('div', { class: 'page-head' },
    h('span', { class: 'eyebrow' }, new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })),
    h('h1', null, 'Home'),
    h('p', { class: 'lede' }, 'Pick what you are entering. Your name is saved with everything you enter.'));
  const el = h('div', { class: 'home' },
    hello,
    h('div', { class: 'tiles' },
      tile('ind', '#/individual', '01', 'Individual'),
      tile('guts', '#/guts', '02', 'Guts'),
      tile('md', '#/mystery', '03', 'Mystery Dive'),
      tile('res', '#/results', '04', 'Results')),
    warnEl,
    h('div', { class: 'card' },
      h('h2', null, 'Projector boards'),
      h('p', { class: 'muted' }, 'Open these on the projector laptop. They need no sign-in and show only team numbers, names and scores.'),
      h('div', { class: 'boards' },
        h('a', { class: 'btn', href: `guts.html${ds}`, target: '_blank', rel: 'noopener' }, 'Guts board'),
        h('a', { class: 'btn', href: `mystery.html${ds}`, target: '_blank', rel: 'noopener' }, 'Mystery Dive board'))));

  const setTile = (k, value, of, sub, p) => {
    const t = tiles[k];
    if (typeof value === 'number') {
      if (!t.big.firstChild || t.big.firstChild.nodeType !== 1) fill(t.big, h('span', { dataset: { v: '0' } }, '0'), h('small'));
      countTo(t.big.firstChild, value, { duration: 700 });
      t.big.lastChild.textContent = of ? ` / ${of}` : '';
    } else {
      if (!t.big.firstChild || t.big.firstChild.nodeType !== 1 || !t.big.firstChild.classList.contains('clock')) fill(t.big, h('span', { class: 'clock' }));
      rollText(t.big.firstChild, value);
    }
    t.sub.textContent = sub;
    t.bar.hidden = p === null;
    if (p !== null) requestAnimationFrame(() => t.barFill.style.setProperty('--p', String(Math.max(0, Math.min(1, p)))));
  };

  const render = () => {
    const d = st.data;
    const s = st.settings();
    const key = st.key();
    const now = st.serverNow();
    const teamDq = new Set(d.teams.filter((t) => t.dq).map((t) => t.team));
    const students = d.students.filter((x) => !x.dq && !teamDq.has(x.team));
    const sheetIds = new Set(d.sheets.map((x) => x.id));
    const entered = students.filter((x) => sheetIds.has(x.id)).length;
    const teams = d.teams.filter((t) => !t.dq);
    const gutsDone = d.gutsSets.filter((g) => !teamDq.has(g.team)).length;
    const mc = d.clocks.mystery;
    const ph = clockPhase(mc, now);

    setTile('ind', students.length ? entered : d.sheets.length, students.length || null, students.length ? 'sheets entered' : 'sheets entered · no student list yet', students.length ? entered / students.length : null);
    setTile('guts', gutsDone, teams.length * s.guts_sets || null, 'sets entered', teams.length ? gutsDone / (teams.length * s.guts_sets) : null);
    setTile('md', ph === 'idle' ? formatClock(mc?.duration_s ?? 0) : ph === 'over' ? 'Over' : formatClock(clockRemaining(mc, now)),
      null, { idle: 'not started', running: 'left in the round', paused: 'left · paused', over: 'round finished' }[ph],
      mc ? clockElapsed(mc, now) / mc.duration_s : null);
    setTile('res', teams.length, null, `${plural(teams.length, 'team')} · standings and exports`, null);
    tiles.res.big.lastChild.textContent = '';

    const gaps = [
      ['individual', keyGaps(key.individual, s.individual_problems)],
      ['guts', keyGaps(key.guts, s.guts_sets * s.guts_per_set)],
      ['Mystery Dive', keyGaps(key.mystery, s.md_problems)],
      ['tiebreaker', keyGaps(key.tiebreaker, 1)],
    ].filter(([, g]) => g.length);
    const warns = [];
    if (me.admin && !d.teams.length) warns.push(['No teams yet. ', h('a', { href: '#/admin/teams' }, 'Add the team numbers or import the roster')]);
    if (me.admin && gaps.length) warns.push(['Answer key not finished: ', gaps.map(([r, g]) => (r === 'tiebreaker' ? 'tiebreaker missing' : `${r} ${g.length} missing`)).join(' · '), '. ', h('a', { href: '#/admin/key' }, 'Fill it in')]);
    const sig = JSON.stringify(warns.map((w) => w.filter((x) => typeof x === 'string')));
    if (warnEl.dataset.sig !== sig) {
      warnEl.dataset.sig = sig;
      fill(warnEl, warns.map((w) => h('div', { class: 'note note-warn' }, w)));
    }
  };
  render();
  return { el, update: render, tick: render };
}

boot();
