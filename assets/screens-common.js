// What several screens share: scoring re-exported, sheet locks, drafts that
// survive a reload, and a few small views.

export * from './scoring.js?v=2026.12.28.1';
export { plural } from './ui.js?v=2026.12.28.1';
import { h } from './ui.js?v=2026.12.28.1';
import { clockPhase, clockRemaining, formatClock, markAnswer } from './scoring.js?v=2026.12.28.1';

/**
 * Holds one sheet lock at a time and keeps it fresh while the sheet is open.
 * acquire() resolves to null when this tab holds the sheet, otherwise to the
 * name of the person who has it. If the server cannot be reached the sheet
 * opens anyway: saving needs the server, so nothing can collide unseen.
 */
export function lockKeeper(store, scope, { renewMs = 60000, onLost } = {}) {
  let ref = null;
  let timer = null;
  const stop = () => {
    clearInterval(timer);
    timer = null;
  };
  const keeper = {
    async acquire(r) {
      if (ref && ref !== r) await keeper.release();
      ref = r;
      let holder = null;
      try {
        holder = await store.claim(scope, r);
      } catch {
        holder = null;
      }
      if (ref !== r) return null; // moved on while waiting
      if (holder) {
        ref = null;
        return holder;
      }
      stop();
      timer = setInterval(async () => {
        if (!ref) return;
        const mine = ref;
        try {
          const who = await store.claim(scope, mine);
          if (who && ref === mine) {
            ref = null;
            stop();
            onLost?.(who);
          }
        } catch {
          /* offline: try again next time */
        }
      }, renewMs);
      return null;
    },
    async release() {
      stop();
      const r = ref;
      ref = null;
      if (r) await store.release(scope, r);
    },
    get held() {
      return ref;
    },
  };
  addEventListener('pagehide', () => {
    if (ref) store.release(scope, ref);
  });
  return keeper;
}

/** What was typed but not saved, kept in this browser in case the page closes. */
export function draftKeeper(name, maxAgeMs = 12 * 3600 * 1000) {
  const k = `sfmo-grading-draft-${name}`;
  return {
    save(value) {
      try {
        localStorage.setItem(k, JSON.stringify({ ...value, at: Date.now() }));
      } catch {
        /* storage full or blocked: drafts are a nicety */
      }
    },
    read() {
      try {
        const v = JSON.parse(localStorage.getItem(k) || 'null');
        if (!v || Date.now() - v.at > maxAgeMs) return null;
        return v;
      } catch {
        return null;
      }
    },
    clear() {
      localStorage.removeItem(k);
    },
  };
}

export function markClass(given, key) {
  return `mark-${markAnswer(given, key)}`;
}

export const MARK_WORD = { right: 'Right', wrong: 'Wrong', blank: 'Blank', nokey: 'No key yet' };

/** "12:41 left", "Paused, 12:41 left", "Not started", "Over" */
export function clockSummary(clock, nowMs) {
  const p = clockPhase(clock, nowMs);
  if (p === 'idle') return { phase: p, text: 'Not started' };
  if (p === 'over') return { phase: p, text: 'Over' };
  const left = formatClock(clockRemaining(clock, nowMs));
  return { phase: p, text: p === 'paused' ? `Paused · ${left} left` : `${left} left` };
}

export function clockPill(clock, nowMs) {
  const c = clockSummary(clock, nowMs);
  return h('span', { class: `pill pill-${c.phase}` }, c.text);
}

export function teamLabel(team, name) {
  return name ? `${team} · ${name}` : `Team ${team}`;
}

export function sameAnswers(a, b, n) {
  for (let i = 0; i < n; i++) if (String(a?.[i] ?? '').trim() !== String(b?.[i] ?? '').trim()) return false;
  return true;
}

export function padAnswers(a, n) {
  return Array.from({ length: n }, (_, i) => String(a?.[i] ?? ''));
}

export function table(headers, rows, { empty = 'Nothing yet.', rowClass, rowKey } = {}) {
  if (!rows.length) return h('p', { class: 'muted' }, empty);
  const isHead = (x) => typeof x === 'object' && !(x instanceof Node);
  return h('div', { class: 'table-wrap' },
    h('table', { class: 'table' },
      h('thead', null, h('tr', null, headers.map((x) => h('th', isHead(x) ? { class: x.class } : null, isHead(x) ? x.label : x)))),
      h('tbody', null, rows.map((r, i) => h('tr', { class: rowClass?.(i) || null, 'data-key': rowKey?.(i) ?? null },
        r.map((c) => (c instanceof Node && c.tagName === 'TD' ? c : h('td', null, c))))))));
}

export function td(content, cls) {
  return h('td', { class: cls }, content);
}
