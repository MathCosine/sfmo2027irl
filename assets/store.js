// The data layer. One interface, two backends:
//   live  Supabase: Postgres with row level security, realtime, sign-in.
//   demo  this browser only (localStorage), for training and for the tests.
// The demo applies the same rules as supabase/schema.sql's functions, so a
// volunteer who practises on it meets the same behaviour on the day.

import {
  loginFor, clockElapsed, gutsShouldFreeze, gutsStandings, indexKey, withDefaults,
  normTeam, markAnswer, mysteryReplay, MYSTERY_KINDS, STAFF_EVENTS, WINDOW_EVENTS, STAFF_DEFAULTS,
} from './scoring.js?v=2026.12.28.1';

const SUPABASE_JS = new URL('./vendor/supabase-js-2.45.4/supabase.js', import.meta.url).href;

let supabaseLoading = null;
function loadSupabase() {
  if (globalThis.supabase?.createClient) return Promise.resolve(globalThis.supabase);
  if (!supabaseLoading) {
    supabaseLoading = new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = SUPABASE_JS;
      tag.onload = () => (globalThis.supabase?.createClient ? resolve(globalThis.supabase) : reject(new Error('supabase-js did not load')));
      tag.onerror = () => {
        supabaseLoading = null;
        reject(new Error('Could not load the page fully. Reload it.'));
      };
      document.head.appendChild(tag);
    });
  }
  return supabaseLoading;
}

// ---------------------------------------------------------------------------
// Errors people can act on
// ---------------------------------------------------------------------------

export const OFFLINE_MESSAGE = 'Cannot reach the server. Check the wifi, then try again. Nothing was lost.';

function isNetworkError(e) {
  const m = String(e?.message || e || '');
  return /Failed to fetch|NetworkError|Load failed|network|ECONNREFUSED|timeout|fetch failed/i.test(m) || e?.name === 'AuthRetryableFetchError';
}

/** A Postgres or network error, as one sentence for a volunteer. */
export function friendlyError(e) {
  if (!e) return 'Something went wrong.';
  if (isNetworkError(e)) return OFFLINE_MESSAGE;
  const m = String(e.message || e);
  if (/row-level security|permission denied|JWT|not authorized/i.test(m)) {
    return 'Your sign-in has expired or this needs an admin. Sign out and in again, or ask Thomas.';
  }
  return m.replace(/^ERROR:\s*/, '');
}

function fail(e) {
  const err = new Error(friendlyError(e));
  err.offline = isNetworkError(e);
  err.cause = e;
  return err;
}

const PK = {
  settings: (r) => String(r.id),
  clocks: (r) => r.round,
  answer_key: (r) => `${r.round}:${r.problem}`,
  teams: (r) => r.team,
  students: (r) => r.id,
  sheets: (r) => r.id,
  guts_sets: (r) => `${r.team}:${r.set_no}`,
  mystery_events: (r) => String(r.id),
  staff: (r) => r.id,
};

const TABLE_FIELD = {
  answer_key: 'keyRows',
  teams: 'teams',
  students: 'students',
  sheets: 'sheets',
  guts_sets: 'gutsSets',
  mystery_events: 'events',
  staff: 'staff',
};

function emptyData() {
  return {
    settings: withDefaults({}),
    clocks: { guts: null, mystery: null },
    keyRows: [],
    teams: [],
    students: [],
    sheets: [],
    gutsSets: [],
    events: [],
    staff: [],
  };
}

/** Shared by both backends: derived views the screens use. */
function decorate(store) {
  store.listeners = new Set();
  store.statusListeners = new Set();
  store.status = 'connecting';
  store.offset = 0; // server clock minus this laptop's clock, in ms
  store.data = emptyData();
  store.on = (fn) => (store.listeners.add(fn), () => store.listeners.delete(fn));
  store.onStatus = (fn) => (store.statusListeners.add(fn), () => store.statusListeners.delete(fn));
  store.emit = (table) => store.listeners.forEach((fn) => fn(table));
  store.setStatus = (s) => {
    if (store.status === s) return;
    store.status = s;
    store.statusListeners.forEach((fn) => fn(s));
  };
  store.serverNow = () => Date.now() + store.offset;
  store.key = () => indexKey(store.data.keyRows);
  store.settings = () => withDefaults(store.data.settings);
  store.patch = (table, row, deleted = false) => {
    if (table === 'settings') {
      if (!deleted) store.data.settings = withDefaults({ ...store.data.settings, ...row });
    } else if (table === 'clocks') {
      if (!deleted) store.data.clocks = { ...store.data.clocks, [row.round]: row };
    } else {
      const field = TABLE_FIELD[table];
      if (!field) return;
      const k = PK[table](row);
      const list = store.data[field].filter((r) => PK[table](r) !== k);
      if (!deleted) list.push(row);
      store.data[field] = list;
    }
    store.emit(table);
  };
  return store;
}

const tabId = (() => {
  try {
    let id = sessionStorage.getItem('sfmo-grading-tab');
    if (!id) sessionStorage.setItem('sfmo-grading-tab', (id = Math.random().toString(36).slice(2, 10)));
    return id;
  } catch {
    return Math.random().toString(36).slice(2, 10);
  }
})();

// ===========================================================================
// Live: Supabase
// ===========================================================================

async function liveStore(cfg) {
  const lib = await loadSupabase();
  const client = lib.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    db: { schema: 'public' },
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'sfmo-grading-auth' },
    realtime: { params: { eventsPerSecond: 20 } },
  });
  const store = decorate({ mode: 'live', client, me: null });
  let channel = null;
  let everSubscribed = false;
  let realtime = null; // null until the first answer, then true or false
  let rejoin = null;
  let joins = 0;
  let timers = [];

  const ME_CACHE = 'sfmo-grading-me';

  async function loadMe(userId) {
    const { data, error } = await client.from('staff').select('*').eq('id', userId).maybeSingle();
    if (error) throw error;
    if (!data || !data.active) return null;
    return { id: data.id, name: data.name, role: data.role, admin: data.role === 'admin', login: data.login };
  }

  store.signIn = async (name, password) => {
    const login = loginFor(name);
    if (!login || !password) return { ok: false, error: 'Type your name and your password.' };
    try {
      const { data, error } = await client.auth.signInWithPassword({ email: `${login}@${cfg.LOGIN_DOMAIN}`, password });
      if (error) {
        if (isNetworkError(error) || error.status === 0 || error.status >= 500) return { ok: false, error: OFFLINE_MESSAGE };
        if (error.status === 429) return { ok: false, error: 'Too many sign-ins from this network. Wait a minute and try again.' };
        return { ok: false, error: 'That name and password were not accepted.' };
      }
      const me = await loadMe(data.user.id);
      if (!me) {
        await client.auth.signOut({ scope: 'local' });
        return { ok: false, error: 'This account is turned off. Ask Thomas.' };
      }
      store.me = me;
      localStorage.setItem(ME_CACHE, JSON.stringify(me));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: friendlyError(e) };
    }
  };

  /** Coming back to a signed-in tab. Only a "no" from the server signs out. */
  store.restore = async () => {
    const { data } = await client.auth.getSession();
    if (!data?.session) return { ok: false };
    try {
      const { data: u, error } = await client.auth.getUser();
      if (error) {
        if (isNetworkError(error) || !error.status || error.status >= 500) throw error;
        await client.auth.signOut({ scope: 'local' });
        return { ok: false };
      }
      const me = await loadMe(u.user.id);
      if (!me) {
        await client.auth.signOut({ scope: 'local' });
        return { ok: false, error: 'This account is turned off. Ask Thomas.' };
      }
      store.me = me;
      localStorage.setItem(ME_CACHE, JSON.stringify(me));
      return { ok: true };
    } catch (e) {
      const cached = JSON.parse(localStorage.getItem(ME_CACHE) || 'null');
      if (cached && isNetworkError(e)) {
        store.me = cached;
        return { ok: true, offline: true };
      }
      return { ok: false, error: friendlyError(e) };
    }
  };

  store.signOut = async () => {
    timers.forEach(clearInterval);
    timers = [];
    clearTimeout(rejoin);
    rejoin = null;
    dropChannel();
    localStorage.removeItem(ME_CACHE);
    try {
      await client.auth.signOut({ scope: 'local' });
    } catch {
      /* the local session is cleared either way */
    }
    for (const k of Object.keys(localStorage)) if (k.startsWith('sfmo-grading-auth')) localStorage.removeItem(k);
    store.me = null;
  };

  // Every row, not just the first page: Supabase caps a request at 1000 rows
  // and returns the first page without an error.
  async function fetchAll(table, columns = '*') {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client.from(table).select(columns).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }

  async function syncClock() {
    const t0 = Date.now();
    const { data, error } = await client.rpc('guts_board');
    if (error) throw error;
    const t1 = Date.now();
    store.offset = Date.parse(data.now) - (t0 + t1) / 2;
  }

  store.load = async () => {
    try {
      const [settings, clocks, keyRows, teams, students, sheets, gutsSets, events, staff] = await Promise.all([
        fetchAll('settings', 'id,contest_name,individual_problems,guts_sets,guts_per_set,guts_points,freeze_minutes,freeze_mode,guts_frozen_at,md_problems,md_start,md_decay,md_rescue,md_sabotage,md_nuke,md_salvage,w_individual,w_guts,w_mystery,best_of,updated_at'),
        fetchAll('clocks'),
        fetchAll('answer_key', 'round,problem,answer,updated_at'),
        fetchAll('teams'),
        fetchAll('students'),
        fetchAll('sheets'),
        fetchAll('guts_sets'),
        fetchAll('mystery_events'),
        fetchAll('staff'),
        syncClock(),
      ]);
      const d = emptyData();
      d.settings = withDefaults(settings[0] || {});
      for (const c of clocks) d.clocks[c.round] = c;
      Object.assign(d, { keyRows, teams, students, sheets, gutsSets, events, staff });
      store.data = d;
      store.setStatus('online');
      store.emit('*');
    } catch (e) {
      if (isNetworkError(e)) store.setStatus('offline');
      throw fail(e);
    }
  };

  // Realtime dropped. That can be the wifi, or only realtime (its connections
  // are limited, and shared with the online site), so ask the database: if it
  // answers, saving works and the changes are read every POLL_MS instead.
  function realtimeDown() {
    if (realtime === false) return;
    realtime = false;
    const slow = setTimeout(() => store.setStatus('offline'), 6000);
    store.load().catch(() => store.setStatus('offline')).finally(() => clearTimeout(slow));
  }

  // One retry at a time. supabase-js reconnects a dropped socket itself but
  // never rejoins a channel the server refused or closed.
  function rejoinIn(ms) {
    if (rejoin) return;
    rejoin = setTimeout(() => {
      rejoin = null;
      if (store.me && realtime === false) subscribe();
    }, ms);
  }

  function dropChannel() {
    const old = channel;
    channel = null; // first, so its "closed" is not taken for the server's
    if (old) client.removeChannel(old);
  }

  function subscribe() {
    dropChannel();
    const mine = client.channel(`sfmo-grading-${tabId}-${++joins}`);
    channel = mine;
    for (const t of ['settings', 'clocks', 'answer_key', 'teams', 'students', 'sheets', 'guts_sets', 'mystery_events', 'staff']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, (p) => {
        if (p.eventType === 'DELETE') store.patch(t, p.old, true);
        else store.patch(t, p.new);
      });
    }
    channel.subscribe((status) => {
      if (channel !== mine || !store.me) return;
      if (status === 'SUBSCRIBED') {
        // A reconnect may have missed changes: read everything once.
        const missed = everSubscribed || realtime === false;
        realtime = true;
        everSubscribed = true;
        store.setStatus('online');
        if (missed) store.load().catch(() => {});
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        realtimeDown();
        // Spread out, so a room of laptops does not come back all at once.
        rejoinIn(cfg.POLL_MS * (1 + Math.random()));
      } else if (status === 'CLOSED') {
        realtimeDown();
        rejoinIn(3000);
      }
    });
  }

  store.start = () => {
    subscribe();
    const presence = () => client.from('presence').upsert({ id: store.me.id, last_seen: new Date(store.serverNow()).toISOString() }).then(() => {}, () => {});
    presence();
    timers.push(setInterval(presence, cfg.PRESENCE_MS));
    // The safety net under realtime, only while someone is looking.
    timers.push(setInterval(() => {
      if (document.visibilityState === 'visible') store.load().catch(() => {});
    }, cfg.RESYNC_MS));
    timers.push(setInterval(() => {
      if (realtime === false && document.visibilityState === 'visible') store.load().catch(() => store.setStatus('offline'));
    }, cfg.POLL_MS));
    window.addEventListener('online', () => store.load().catch(() => {}));
    window.addEventListener('offline', () => store.setStatus('offline'));
  };

  async function call(p) {
    const { data, error } = await p;
    if (error) throw fail(error);
    return data;
  }

  store.saveSheet = async (id, team, answers, tiebreaker = '') => {
    const row = await call(client.from('sheets').upsert({ id, team, answers, tiebreaker }).select().single());
    store.patch('sheets', row);
    return row;
  };
  store.deleteSheet = async (id) => {
    await call(client.from('sheets').delete().eq('id', id));
    store.patch('sheets', { id }, true);
  };
  store.saveGuts = async (team, set_no, answers) => {
    const row = await call(client.from('guts_sets').upsert({ team, set_no, answers }).select().single());
    store.patch('guts_sets', row);
    return row;
  };
  store.deleteGuts = async (team, set_no) => {
    await call(client.from('guts_sets').delete().eq('team', team).eq('set_no', set_no));
    store.patch('guts_sets', { team, set_no }, true);
  };
  store.claim = (scope, ref) => call(client.rpc('claim_sheet', { p_scope: scope, p_ref: ref, p_client: tabId, p_ttl: cfg.CLAIM_TTL_S }));
  store.release = (scope, ref) => call(client.rpc('release_sheet', { p_scope: scope, p_ref: ref, p_client: tabId })).catch(() => {});

  store.mysteryAct = async (kind, team, target, problem, answer, { amount = null, duration = null } = {}) => {
    const ev = await call(client.rpc('mystery_act', {
      p_kind: kind, p_team: team, p_target: target, p_problem: problem, p_answer: answer,
      p_amount: amount, p_duration: duration,
    }));
    store.patch('mystery_events', ev);
    return ev;
  };
  store.mysteryUndo = async (id, undone) => {
    const ev = await call(client.rpc('mystery_undo', { p_id: id, p_undone: undone }));
    store.patch('mystery_events', ev);
    return ev;
  };
  store.clock = async (round, action, value = 0) => {
    const r = await call(client.rpc('clock_action', { p_round: round, p_action: action, p_value: value }));
    store.patch('clocks', r.clock);
    return r.clock;
  };

  store.saveKey = async (rows) => {
    if (!rows.length) return;
    const saved = await call(client.from('answer_key').upsert(rows.map((r) => ({ round: r.round, problem: r.problem, answer: r.answer }))).select());
    saved.forEach((r) => store.patch('answer_key', r));
  };
  store.saveSettings = async (patch) => {
    const row = await call(client.from('settings').update(patch).eq('id', 1).select().single());
    store.patch('settings', row);
  };
  store.upsertTeams = async (rows) => {
    if (!rows.length) return;
    const saved = await call(client.from('teams').upsert(rows).select());
    saved.forEach((r) => store.patch('teams', r));
  };
  store.upsertStudents = async (rows) => {
    if (!rows.length) return;
    const saved = await call(client.from('students').upsert(rows).select());
    saved.forEach((r) => store.patch('students', r));
  };
  store.deleteTeam = async (team) => {
    await call(client.from('students').delete().eq('team', team));
    await call(client.from('teams').delete().eq('team', team));
    store.data.students.filter((s) => s.team === team).forEach((s) => store.patch('students', s, true));
    store.patch('teams', { team }, true);
  };
  store.deleteStudent = async (id) => {
    await call(client.from('students').delete().eq('id', id));
    store.patch('students', { id }, true);
  };
  store.clearRoster = async () => {
    await call(client.from('students').delete().neq('id', ''));
    await call(client.from('teams').delete().neq('team', ''));
    store.data.students = [];
    store.data.teams = [];
    store.emit('teams');
    store.emit('students');
  };
  store.clearResults = async () => {
    await call(client.rpc('clear_results'));
    await store.load();
  };

  store.staffCreate = async (name, role, password) => {
    const id = await call(client.rpc('staff_create', { p_name: name, p_login: loginFor(name), p_role: role, p_password: password }));
    await store.reloadStaff();
    return id;
  };
  store.staffUpdate = async (id, { name, role, active }) => {
    await call(client.rpc('staff_update', { p_id: id, p_name: name, p_login: loginFor(name), p_role: role, p_active: active }));
    await store.reloadStaff();
  };
  store.staffSetPassword = (id, password) => call(client.rpc('staff_set_password', { p_id: id, p_password: password }));
  store.staffDelete = async (id) => {
    await call(client.rpc('staff_delete', { p_id: id }));
    store.patch('staff', { id }, true);
  };
  store.reloadStaff = async () => {
    store.data.staff = await fetchAll('staff');
    store.emit('staff');
  };
  store.presence = () => call(client.from('presence').select('*'));
  store.syncClock = syncClock;
  store.gutsBoard = () => call(client.rpc('guts_board'));
  return store;
}

// ===========================================================================
// Demo: this browser only
// ===========================================================================

const DEMO_KEY = 'sfmo-grading-demo';
const DEMO_ME = 'sfmo-grading-demo-me';

function demoSeed() {
  const now = new Date().toISOString();
  const s = withDefaults({});
  const keyRows = [];
  for (let p = 1; p <= s.individual_problems; p++) keyRows.push({ round: 'individual', problem: p, answer: null });
  for (let p = 1; p <= s.guts_sets * s.guts_per_set; p++) keyRows.push({ round: 'guts', problem: p, answer: null });
  for (let p = 1; p <= s.md_problems; p++) keyRows.push({ round: 'mystery', problem: p, answer: null });
  keyRows.push({ round: 'tiebreaker', problem: 1, answer: null });
  return {
    settings: { ...s, guts_snapshot: null, guts_frozen_at: null, updated_at: now },
    clocks: {
      guts: { round: 'guts', duration_s: 3600, running: false, started_at: null, elapsed_before: 0 },
      mystery: { round: 'mystery', duration_s: 2700, running: false, started_at: null, elapsed_before: 0 },
    },
    keyRows,
    teams: [],
    students: [],
    sheets: [],
    gutsSets: [],
    events: [],
    staff: [{ id: 'demo-thomas.ni', login: 'thomas.ni', name: 'Thomas Ni', role: 'admin', active: true, created_at: now }],
    claims: [],
    presence: [],
    nextEventId: 1,
  };
}

export function readDemoDb() {
  try {
    const raw = localStorage.getItem(DEMO_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    /* fall through to a fresh one */
  }
  return demoSeed();
}

function writeDemoDb(db) {
  localStorage.setItem(DEMO_KEY, JSON.stringify(db));
}

/** The public guts board, from the demo database: the same rules as guts_board(). */
export function demoGutsBoard(db, nowMs = Date.now()) {
  const s = withDefaults(db.settings);
  const c = db.clocks.guts;
  const should = gutsShouldFreeze(c, s, nowMs);
  const live = () => gutsStandings({ teams: db.teams, gutsSets: db.gutsSets, key: indexKey(db.keyRows), settings: s })
    .filter((r) => !r.dq)
    .map((r) => ({ team: r.team, name: r.name, score: r.score, solved: r.solved, mask: r.sets.reduce((m, d, i) => m | (d ? 1 << i : 0), 0) }))
    .sort((a, b) => a.team.localeCompare(b.team));
  let changed = false;
  if (should && !db.settings.guts_snapshot) {
    db.settings.guts_snapshot = live();
    db.settings.guts_frozen_at = new Date(nowMs).toISOString();
    changed = true;
  } else if (!should && db.settings.guts_snapshot) {
    db.settings.guts_snapshot = null;
    db.settings.guts_frozen_at = null;
    changed = true;
  }
  return {
    changed,
    board: {
      now: new Date(nowMs).toISOString(),
      contest: s.contest_name,
      clock: c,
      sets: s.guts_sets,
      frozen: should,
      frozen_at: db.settings.guts_frozen_at,
      rows: should ? db.settings.guts_snapshot : live(),
    },
  };
}

export function demoMysteryBoard(db, nowMs = Date.now()) {
  const s = withDefaults(db.settings);
  return {
    now: new Date(nowMs).toISOString(),
    contest: s.contest_name,
    clock: db.clocks.mystery,
    settings: { md_start: s.md_start, md_decay: s.md_decay, md_rescue: s.md_rescue, md_sabotage: s.md_sabotage, md_nuke: s.md_nuke, md_salvage: s.md_salvage },
    teams: db.teams.filter((t) => !t.dq).map((t) => [t.team, t.name]).sort((a, b) => a[0].localeCompare(b[0])),
    events: db.events.filter((e) => !e.undone && e.kind !== 'wrong').sort((a, b) => a.id - b.id)
      .map((e) => [e.id, e.kind, e.team, e.target, e.elapsed_s, e.problem, e.amount ?? null, e.duration_s ?? null]),
  };
}

function demoStore(cfg) {
  const store = decorate({ mode: 'demo', me: null });
  let db = readDemoDb();
  let bc = null;
  try {
    bc = new BroadcastChannel('sfmo-grading-demo');
  } catch {
    bc = null;
  }

  const publish = (table) => {
    writeDemoDb(db);
    bc?.postMessage({ table });
    refresh(table);
  };
  const refresh = (table = '*') => {
    store.data = {
      settings: withDefaults(db.settings),
      clocks: { ...db.clocks },
      keyRows: db.keyRows.map((r) => ({ ...r })),
      teams: db.teams.map((r) => ({ ...r })),
      students: db.students.map((r) => ({ ...r })),
      sheets: db.sheets.map((r) => ({ ...r })),
      gutsSets: db.gutsSets.map((r) => ({ ...r })),
      events: db.events.map((r) => ({ ...r })),
      staff: db.staff.map((r) => ({ ...r })),
    };
    store.emit(table);
  };
  if (bc) {
    bc.onmessage = (m) => {
      db = readDemoDb();
      refresh(m.data?.table || '*');
    };
  }
  window.addEventListener('storage', (e) => {
    if (e.key === DEMO_KEY) {
      db = readDemoDb();
      refresh('*');
    }
  });

  const meRow = () => db.staff.find((s) => s.id === store.me?.id && s.active);
  const requireStaff = () => {
    if (!meRow()) throw new Error('Sign in first.');
  };
  const requireAdmin = (what = 'do that') => {
    const r = meRow();
    if (!r || r.role !== 'admin') throw new Error(`Only an admin can ${what}.`);
  };
  const tick = () => new Promise((r) => setTimeout(r, 30)); // writes are never synchronous on the day either

  store.signIn = async (name, password) => {
    const login = loginFor(name);
    if (!login || !password) return { ok: false, error: 'Type your name and your password.' };
    let row = db.staff.find((s) => s.login === login);
    // In the demo, anybody can sign in: "admin" as the password makes an admin.
    if (!row) {
      row = { id: `demo-${login}`, login, name: String(name).trim().replace(/\s+/g, ' '), role: password === 'admin' ? 'admin' : 'grader', active: true, created_at: new Date().toISOString() };
      db.staff.push(row);
      publish('staff');
    } else if (password === 'admin' && row.role !== 'admin') {
      row.role = 'admin';
      publish('staff');
    }
    if (!row.active) return { ok: false, error: 'This account is turned off. Ask Thomas.' };
    store.me = { id: row.id, name: row.name, role: row.role, admin: row.role === 'admin', login: row.login };
    localStorage.setItem(DEMO_ME, JSON.stringify(store.me));
    return { ok: true };
  };
  store.restore = async () => {
    const me = JSON.parse(localStorage.getItem(DEMO_ME) || 'null');
    const row = me && db.staff.find((s) => s.id === me.id && s.active);
    if (!row) return { ok: false };
    store.me = { id: row.id, name: row.name, role: row.role, admin: row.role === 'admin', login: row.login };
    return { ok: true };
  };
  store.signOut = async () => {
    localStorage.removeItem(DEMO_ME);
    store.me = null;
  };
  store.load = async () => {
    db = readDemoDb();
    refresh('*');
    store.setStatus('online');
  };
  store.start = () => {
    setInterval(() => {
      const r = demoGutsBoard(db);
      if (r.changed) publish('settings');
    }, 2000);
  };

  const stampName = () => meRow()?.name || '';

  store.saveSheet = async (id, team, answers, tiebreaker = '') => {
    await tick();
    requireStaff();
    const row = { id, team, answers: [...answers], tiebreaker, entered_by: stampName(), updated_at: new Date().toISOString() };
    db.sheets = db.sheets.filter((s) => s.id !== id).concat(row);
    publish('sheets');
    return row;
  };
  store.deleteSheet = async (id) => {
    await tick();
    requireStaff();
    db.sheets = db.sheets.filter((s) => s.id !== id);
    publish('sheets');
  };
  store.saveGuts = async (team, set_no, answers) => {
    await tick();
    requireStaff();
    const row = { team, set_no, answers: [...answers], entered_by: stampName(), updated_at: new Date().toISOString() };
    db.gutsSets = db.gutsSets.filter((g) => !(g.team === team && g.set_no === set_no)).concat(row);
    publish('guts_sets');
    return row;
  };
  store.deleteGuts = async (team, set_no) => {
    await tick();
    requireStaff();
    db.gutsSets = db.gutsSets.filter((g) => !(g.team === team && g.set_no === set_no));
    publish('guts_sets');
  };
  store.claim = async (scope, ref) => {
    requireStaff();
    db = readDemoDb();
    const now = Date.now();
    const held = db.claims.find((c) => c.scope === scope && c.ref === ref);
    if (held && held.client_id !== tabId && now - held.at < cfg.CLAIM_TTL_S * 1000) return held.holder;
    db.claims = db.claims.filter((c) => !(c.scope === scope && c.ref === ref));
    db.claims.push({ scope, ref, client_id: tabId, holder: stampName(), holder_id: store.me.id, at: now });
    writeDemoDb(db);
    return null;
  };
  store.release = async (scope, ref) => {
    db = readDemoDb();
    db.claims = db.claims.filter((c) => !(c.scope === scope && c.ref === ref && c.client_id === tabId));
    writeDemoDb(db);
  };

  store.mysteryAct = async (kind, team, target, problem, answer, { amount = null, duration = null } = {}) => {
    await tick();
    requireStaff();
    db = readDemoDb();
    const s = withDefaults(db.settings);
    if (!MYSTERY_KINDS.includes(kind)) throw new Error(`Unknown action ${kind}`);
    const staffKind = STAFF_EVENTS.includes(kind) || kind === 'nuke';
    if (staffKind && meRow()?.role !== 'admin') throw new Error('Only an admin can start a staff event.');
    const e = Math.round(clockElapsed(db.clocks.mystery) * 100) / 100;
    const onList = (t) => db.teams.some((x) => x.team === t);
    if (['rescue', 'sabotage', 'wrong'].includes(kind)) {
      if (!onList(team)) throw new Error(`Team ${team} is not on the team list.`);
      if (!problem || problem < 1 || problem > s.md_problems) throw new Error(`Problem must be 1 to ${s.md_problems}.`);
      if (kind !== 'wrong') {
        const key = db.keyRows.find((r) => r.round === 'mystery' && r.problem === problem)?.answer;
        if (markAnswer(answer, key) !== 'right') throw new Error(`That answer does not match the key for problem ${problem}.`);
        if (db.events.some((x) => x.team === team && x.problem === problem && ['rescue', 'sabotage'].includes(x.kind) && !x.undone)) {
          throw new Error(`Team ${team} already used problem ${problem}.`);
        }
      }
    }
    if (kind === 'sabotage') {
      if (!onList(target)) throw new Error(`Team ${target} is not on the team list.`);
      if (target === team) throw new Error('A team cannot sabotage itself.');
      const quiet = db.events.filter((x) => x.kind === 'quiet' && !x.undone && x.elapsed_s <= e && e < x.elapsed_s + x.duration_s);
      if (quiet.length) {
        const left = Math.max(...quiet.map((x) => x.elapsed_s + x.duration_s)) - e;
        throw new Error(`Quiet running: sabotage is off for another ${Math.ceil(left)} seconds.`);
      }
    }
    if (kind === 'nuke' && !onList(target)) throw new Error(`Team ${target} is not on the team list.`);
    if (kind === 'salvage' && target != null && !onList(target)) throw new Error(`Team ${target} is not on the team list.`);

    let amt = amount == null || amount === '' ? null : Number(amount);
    let dur = duration == null || duration === '' ? null : Number(duration);
    if (kind === 'supply') {
      amt = amt ?? STAFF_DEFAULTS.supply.amount;
      if (!(amt > 0 && amt <= 1000)) throw new Error('A supply drop is 1 to 1000 points.');
    } else if (kind === 'salvage') {
      amt = amt ?? s.md_salvage;
      if (!(amt > 0 && amt <= 100000)) throw new Error('Salvage sets a score above 0.');
    } else if (kind === 'double') {
      amt = amt ?? STAFF_DEFAULTS.double.amount;
      if (!(amt >= 1 && amt <= 5)) throw new Error('Rescues can be worth 1 to 5 times as much.');
    } else amt = null;
    if (WINDOW_EVENTS.includes(kind)) {
      dur = dur ?? STAFF_DEFAULTS[kind].duration_s;
      if (!(dur >= 10 && dur <= 1800)) throw new Error('Staff events last 10 seconds to 30 minutes.');
    } else dur = null;

    const ev = {
      id: db.nextEventId++,
      kind,
      team: staffKind ? null : team,
      target: ['sabotage', 'nuke', 'salvage'].includes(kind) ? (target ?? null) : null,
      problem: staffKind ? null : problem,
      answer: staffKind ? null : String(answer ?? '').slice(0, 100),
      amount: amt,
      duration_s: dur,
      elapsed_s: e,
      entered_by: stampName(),
      by_id: store.me.id,
      created_at: new Date().toISOString(),
      undone: false,
      undone_by: '',
    };
    db.events.push(ev);
    publish('mystery_events');
    return ev;
  };
  store.mysteryUndo = async (id, undone) => {
    await tick();
    requireStaff();
    db = readDemoDb();
    const ev = db.events.find((e) => e.id === id);
    if (!ev) throw new Error('No such action.');
    const admin = meRow()?.role === 'admin';
    if (!admin) {
      if (!undone) throw new Error('Only an admin can restore an action.');
      if (ev.by_id !== store.me.id || Date.now() - Date.parse(ev.created_at) > 600000) throw new Error('Ask an admin to undo this one.');
    }
    if (!undone && ['rescue', 'sabotage'].includes(ev.kind) &&
        db.events.some((e) => e.id !== id && e.team === ev.team && e.problem === ev.problem && ['rescue', 'sabotage'].includes(e.kind) && !e.undone)) {
      throw new Error(`Team ${ev.team} has since used problem ${ev.problem} again.`);
    }
    ev.undone = undone;
    ev.undone_by = stampName();
    publish('mystery_events');
    return ev;
  };
  store.clock = async (round, action, value = 0) => {
    await tick();
    requireAdmin('run the clock');
    db = readDemoDb();
    const c = db.clocks[round];
    const e = clockElapsed(c);
    if (action === 'start') {
      if (e < c.duration_s && !c.running) Object.assign(c, { running: true, started_at: new Date().toISOString(), elapsed_before: e });
    } else if (action === 'pause') {
      Object.assign(c, { running: false, started_at: null, elapsed_before: e });
    } else if (action === 'reset') {
      Object.assign(c, { running: false, started_at: null, elapsed_before: 0 });
      if (round === 'guts') Object.assign(db.settings, { freeze_mode: 'auto', guts_snapshot: null, guts_frozen_at: null });
    } else if (action === 'add') {
      c.duration_s = Math.max(Math.ceil(e), c.duration_s + Math.trunc(value));
    } else if (action === 'length') {
      c.duration_s = Math.max(Math.ceil(e), Math.max(60, Math.trunc(value)));
    }
    publish('clocks');
    return c;
  };

  store.saveKey = async (rows) => {
    await tick();
    requireAdmin('change the answer key');
    for (const r of rows) {
      const k = db.keyRows.find((x) => x.round === r.round && x.problem === r.problem);
      if (k) k.answer = r.answer;
      else db.keyRows.push({ round: r.round, problem: r.problem, answer: r.answer });
    }
    publish('answer_key');
  };
  store.saveSettings = async (patch) => {
    await tick();
    requireAdmin('change settings');
    Object.assign(db.settings, patch);
    publish('settings');
  };
  store.upsertTeams = async (rows) => {
    await tick();
    requireAdmin('change the team list');
    for (const r of rows) {
      const t = db.teams.find((x) => x.team === r.team);
      if (t) Object.assign(t, r);
      else db.teams.push({ name: '', dq: false, dq_reason: '', ...r });
    }
    publish('teams');
  };
  store.upsertStudents = async (rows) => {
    await tick();
    requireAdmin('change the student list');
    for (const r of rows) {
      const st = db.students.find((x) => x.id === r.id);
      if (st) Object.assign(st, r);
      else db.students.push({ name: '', dq: false, dq_reason: '', ...r });
    }
    publish('students');
  };
  store.deleteTeam = async (team) => {
    requireAdmin('change the team list');
    db.students = db.students.filter((s) => s.team !== team);
    db.teams = db.teams.filter((t) => t.team !== team);
    publish('*');
  };
  store.deleteStudent = async (id) => {
    requireAdmin('change the student list');
    db.students = db.students.filter((s) => s.id !== id);
    publish('students');
  };
  store.clearRoster = async () => {
    requireAdmin('change the team list');
    db.students = [];
    db.teams = [];
    publish('*');
  };
  store.clearResults = async () => {
    requireAdmin('clear results');
    db.sheets = [];
    db.gutsSets = [];
    db.events = [];
    db.claims = [];
    for (const c of Object.values(db.clocks)) Object.assign(c, { running: false, started_at: null, elapsed_before: 0 });
    Object.assign(db.settings, { freeze_mode: 'auto', guts_snapshot: null, guts_frozen_at: null });
    publish('*');
  };

  store.staffCreate = async (name, role, password) => {
    requireAdmin('add accounts');
    const login = loginFor(name);
    if (!String(name).trim()) throw new Error('Give the person a name.');
    if (!login) throw new Error('That name cannot be used to sign in.');
    if (String(password).length < 10) throw new Error('Passwords need at least 10 characters.');
    if (db.staff.some((s) => s.login === login)) throw new Error(`There is already an account for ${String(name).trim()}.`);
    const id = `demo-${login}`;
    db.staff.push({ id, login, name: String(name).trim(), role, active: true, created_at: new Date().toISOString() });
    publish('staff');
    return id;
  };
  store.staffUpdate = async (id, { name, role, active }) => {
    requireAdmin('change accounts');
    const row = db.staff.find((s) => s.id === id);
    if (!row) throw new Error('No such account.');
    if (id === store.me.id && (role !== 'admin' || !active)) throw new Error('You cannot demote or turn off your own account.');
    const login = loginFor(name);
    if (!String(name).trim()) throw new Error('Give the person a name.');
    if (login !== row.login && db.staff.some((s) => s.login === login)) throw new Error(`There is already an account for ${String(name).trim()}.`);
    Object.assign(row, { name: String(name).trim(), login, role, active });
    publish('staff');
  };
  store.staffSetPassword = async (id, password) => {
    requireAdmin('reset passwords');
    if (String(password).length < 10) throw new Error('Passwords need at least 10 characters.');
  };
  store.staffDelete = async (id) => {
    requireAdmin('remove accounts');
    if (id === store.me.id) throw new Error('You cannot remove your own account.');
    db.staff = db.staff.filter((s) => s.id !== id);
    publish('staff');
  };
  store.reloadStaff = async () => refresh('staff');
  store.presence = async () => db.staff.map((s) => ({ id: s.id, last_seen: s.id === store.me?.id ? new Date().toISOString() : null })).filter((p) => p.last_seen);
  store.syncClock = async () => {};
  store.gutsBoard = async () => demoGutsBoard(db).board;

  /** Fills the demo with a plausible half-graded contest. */
  store.loadDemoData = async () => {
    requireAdmin('load demo data');
    const fresh = demoSeed();
    fresh.staff = db.staff;
    const s = withDefaults(fresh.settings);
    const names = ['Kelp Forest', 'Pressure Point', 'Deep End', 'Anglerfish', 'Ballast', 'Trench Divers', 'Sonar', 'Coral Reef', 'Tidepool', 'Undertow', 'Abyssal Plain', 'Periscope'];
    const first = ['Ava', 'Ben', 'Chloe', 'Dev', 'Ella', 'Finn', 'Grace', 'Hugo', 'Isla', 'Jay', 'Kai', 'Lena', 'Max', 'Nora', 'Owen', 'Priya'];
    const last = ['Chen', 'Patel', 'Kim', 'Garcia', 'Nguyen', 'Singh', 'Lopez', 'Wang', 'Shah', 'Park'];
    fresh.keyRows = fresh.keyRows.map((r) => ({ ...r, answer: String({ individual: r.problem * 3, guts: 100 + r.problem, mystery: 200 + r.problem, tiebreaker: 1250 }[r.round]) }));
    let n = 0;
    names.forEach((name, i) => {
      const team = normTeam(i + 1);
      fresh.teams.push({ team, name, dq: false, dq_reason: '' });
      ['A', 'B', 'C', 'D'].forEach((m) => {
        fresh.students.push({ id: team + m, team, name: `${first[n % first.length]} ${last[(n * 7) % last.length]}`, dq: false, dq_reason: '' });
        n++;
      });
    });
    const rnd = (() => { let x = 11; return () => (x = (x * 48271) % 2147483647) / 2147483647; })();
    for (const [i, st] of fresh.students.slice(0, 30).entries()) {
      fresh.sheets.push({
        id: st.id, team: st.team, entered_by: 'Demo Grader', updated_at: new Date().toISOString(),
        tiebreaker: i % 9 === 8 ? '' : String(400 + ((i * 370) % 1900)),
        answers: Array.from({ length: s.individual_problems }, (_, i) => (rnd() < 0.85 - i * 0.03 ? String((i + 1) * 3) : rnd() < 0.5 ? '' : String(i + 7))),
      });
    }
    for (const t of fresh.teams.slice(0, 9)) {
      const sets = 1 + Math.floor(rnd() * s.guts_sets);
      for (let set_no = 1; set_no <= sets; set_no++) {
        fresh.gutsSets.push({
          team: t.team, set_no, entered_by: 'Demo Grader', updated_at: new Date().toISOString(),
          answers: Array.from({ length: s.guts_per_set }, (_, i) => (rnd() < 0.7 ? String(100 + (set_no - 1) * s.guts_per_set + i + 1) : '')),
        });
      }
    }
    // A Mystery Dive a few minutes in.
    fresh.clocks.mystery = { round: 'mystery', duration_s: 2700, running: false, started_at: null, elapsed_before: 600 };
    let t = 20;
    for (let i = 0; i < 26; i++) {
      t += 10 + Math.floor(rnd() * 20);
      const team = fresh.teams[Math.floor(rnd() * fresh.teams.length)].team;
      const problem = 1 + Math.floor(rnd() * 11);
      if (fresh.events.some((e) => e.team === team && e.problem === problem)) continue;
      const sabotage = rnd() < 0.45;
      let target = null;
      if (sabotage) {
        do target = fresh.teams[Math.floor(rnd() * fresh.teams.length)].team; while (target === team);
      }
      fresh.events.push({
        id: fresh.nextEventId++, kind: sabotage ? 'sabotage' : 'rescue', team, target, problem, answer: String(200 + problem),
        elapsed_s: Math.min(t, 600), entered_by: 'Demo Grader', by_id: 'demo', created_at: new Date().toISOString(), undone: false, undone_by: '',
      });
    }
    // One staff event, so the log and the board show what they look like.
    fresh.events.push({
      id: fresh.nextEventId++, kind: 'supply', team: null, target: null, problem: null, answer: null, amount: 15, duration_s: null,
      elapsed_s: 300, entered_by: 'Demo Admin', by_id: 'demo', created_at: new Date().toISOString(), undone: false, undone_by: '',
    });
    fresh.events.sort((a, b) => a.elapsed_s - b.elapsed_s || a.id - b.id);
    db = fresh;
    publish('*');
  };
  store.resetDemo = async () => {
    const staff = db.staff;
    db = demoSeed();
    db.staff = staff;
    publish('*');
  };
  return store;
}

// ===========================================================================

export async function createStore(cfg) {
  return cfg.DEMO ? demoStore(cfg) : liveStore(cfg);
}

/**
 * For the projector boards: no sign-in, two reads every few seconds, no
 * realtime connection (so a board link passed round costs the graders nothing).
 */
export async function createBoardSource(cfg) {
  if (cfg.DEMO) {
    return {
      mode: 'demo',
      guts: async () => {
        const db = readDemoDb();
        const r = demoGutsBoard(db);
        if (r.changed) writeDemoDb(db);
        return r.board;
      },
      mystery: async () => demoMysteryBoard(readDemoDb()),
    };
  }
  const lib = await loadSupabase();
  const client = lib.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    db: { schema: 'public' },
    auth: { persistSession: false, autoRefreshToken: false, storageKey: 'sfmo-grading-board' },
  });
  const rpc = async (fn) => {
    const { data, error } = await client.rpc(fn);
    if (error) throw fail(error);
    return data;
  };
  return { mode: 'live', guts: () => rpc('guts_board'), mystery: () => rpc('mystery_board') };
}

export { mysteryReplay };
