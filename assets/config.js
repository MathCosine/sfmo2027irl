// SFMO 2027 grading portal: configuration.
//
// SUPABASE_URL and SUPABASE_ANON_KEY are public by design: every staff table
// is behind row level security that needs the shared staff sign-in. Leave
// them blank and the portal runs in DEMO MODE, stored in this browser only.
// Add ?demo=1 to a configured URL for the same sandbox (training volunteers).

// Bump on every deploy, together with data-app-version in the three HTML
// files and every ?v= import. A unit test checks they all agree.
export const APP_VERSION = '2027.01.03.1';

export const CONFIG = {
  SUPABASE_URL: 'https://auyqatsqxhfdxlsmmiev.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_cytiL7dRwFp-5-Uz2KF-Hw_a3GLR2Wd',

  // Two shared accounts. Graders use the staff password; directors use the
  // admin one. Which account signs in is decided by the password typed.
  STAFF_EMAIL: 'staff@sfmo.local',
  ADMIN_EMAIL: 'admin@sfmo.local',

  CONTEST_NAME: 'SFMO 2027',

  // Shape of the day. Point values, Mystery Dive numbers and score weights
  // are edited in Admin -> Settings and live in the database; these are the
  // defaults the demo uses and the schema seeds.
  INDIVIDUAL_PROBLEMS: 20,
  GUTS_SETS: 6,
  GUTS_PER_SET: 4,
  MEMBERS: ['A', 'B', 'C', 'D'],

  // A sheet lock lasts this long without a renewal; a grader who walks away
  // frees their sheet after it.
  CLAIM_TTL_S: 120,
  CLAIM_RENEW_MS: 60000,
  PRESENCE_MS: 60000,
  // Every screen re-reads everything this often, as a safety net under
  // realtime.
  RESYNC_MS: 60000,
  // The projector boards poll; they hold no realtime connection.
  BOARD_POLL_MS: 3000,
};

// Credentials can also be set from the sign-in screen's Connection panel,
// stored in this browser, which wins over the values above. The public boards
// also accept ?url=&key= so a projector laptop can be pointed at a project;
// the portal never does, because it asks for a password.
const OVERRIDE_KEY = 'sfmo-grading-connection';

export function readOverride() {
  try {
    const raw = localStorage.getItem(OVERRIDE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeOverride(url, key) {
  try {
    if (!url && !key) localStorage.removeItem(OVERRIDE_KEY);
    else localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ url, key }));
    return true;
  } catch {
    return false;
  }
}

export function resolvedConfig(search = '', { allowUrlParams = false } = {}) {
  const params = new URLSearchParams(search);
  const fromUrl = allowUrlParams ? params.get('url') : null;
  const fromKey = allowUrlParams ? params.get('key') : null;
  const stored = readOverride();
  const cfg = {
    ...CONFIG,
    SUPABASE_URL: fromUrl || stored?.url || CONFIG.SUPABASE_URL,
    SUPABASE_ANON_KEY: fromKey || stored?.key || CONFIG.SUPABASE_ANON_KEY,
    FROM_ADDRESS_BAR: Boolean(fromUrl || fromKey),
  };
  cfg.DEMO = params.get('demo') === '1' || !cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY;
  return cfg;
}
