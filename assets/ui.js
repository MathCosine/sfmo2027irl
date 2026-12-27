// Small DOM helpers shared by the portal screens and the boards.

/** h('div', { class: 'x', onClick: fn }, 'text', child, [more]) */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (['value', 'checked', 'disabled', 'hidden', 'selected', 'textContent', 'htmlFor', 'indeterminate'].includes(k)) el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const k of kids) {
    if (k === null || k === undefined || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

export function fill(el, ...kids) {
  el.replaceChildren();
  append(el, kids);
  return el;
}

// ---------------------------------------------------------------------------
// Toasts: short confirmations that do not take focus
// ---------------------------------------------------------------------------

let toastBox = null;
export function toast(text, kind = 'ok', ms) {
  if (!toastBox) {
    toastBox = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(toastBox);
  }
  const ttl = ms ?? (kind === 'error' ? 9000 : 4000);
  const t = h('div', { class: `toast toast-${kind}` }, h('span', null, text));
  t.style.setProperty('--ttl', `${ttl}ms`);
  let gone = false;
  const close = () => {
    if (gone) return;
    gone = true;
    t.classList.add('out');
    setTimeout(() => t.remove(), 280);
  };
  t.appendChild(h('button', { class: 'toast-x', type: 'button', 'aria-label': 'Dismiss', onClick: close }, '×'));
  toastBox.appendChild(t);
  setTimeout(close, ttl);
  while (toastBox.children.length > 4) toastBox.firstChild.remove();
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

/**
 * A yes/no question. With `typed`, the person must type that word first
 * (for things that cannot be undone).
 */
export function confirmBox({ title, body, ok = 'OK', cancel = 'Cancel', danger = false, typed = null }) {
  return new Promise((resolve) => {
    const input = typed ? h('input', { class: 'input', autocomplete: 'off', spellcheck: 'false', 'aria-label': `Type ${typed}` }) : null;
    const okBtn = h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'submit', disabled: Boolean(typed) }, ok);
    const dlg = h('dialog', { class: 'dialog' },
      h('form', { method: 'dialog' },
        h('h2', null, title),
        body ? (typeof body === 'string' ? h('p', null, body) : body) : null,
        typed ? h('label', { class: 'field' }, h('span', null, `Type ${typed} to continue`), input) : null,
        h('div', { class: 'dialog-actions' },
          h('button', { class: 'btn', type: 'button', onClick: () => done(false) }, cancel),
          okBtn)));
    if (input) input.addEventListener('input', () => (okBtn.disabled = input.value.trim().toUpperCase() !== typed.toUpperCase()));
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
      closeAnimated(dlg);
    };
    dlg.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!okBtn.disabled) done(true);
    });
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(false);
    });
    document.body.appendChild(dlg);
    dlg.showModal();
    (input || okBtn).focus();
  });
}

/** Shows something once (a new password), with a Copy button. */
export function showBox({ title, body, copy = null, ok = 'Done' }) {
  return new Promise((resolve) => {
    const copyBtn = copy
      ? h('button', { class: 'btn', type: 'button', onClick: async () => {
        copyBtn.textContent = (await copyText(copy)) ? 'Copied' : 'Select and copy it by hand';
      } }, 'Copy')
      : null;
    const dlg = h('dialog', { class: 'dialog' },
      h('form', { method: 'dialog' },
        h('h2', null, title),
        body,
        h('div', { class: 'dialog-actions' }, copyBtn, h('button', { class: 'btn btn-primary', type: 'submit' }, ok))));
    dlg.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      closeAnimated(dlg);
    });
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      closeAnimated(dlg);
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve();
    });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}

function closeAnimated(dlg) {
  if (dlg.classList.contains('closing')) return;
  dlg.classList.add('closing');
  setTimeout(() => {
    if (dlg.open) dlg.close();
    dlg.remove();
  }, 170);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/** data: text, or bytes for a PDF or ZIP. */
export function download(filename, data, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([data], { type: typeof data === 'string' ? `${type};charset=utf-8` : type }));
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 20000);
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** 183.456 -> "183.46", 20 -> "20" */
export function fmtNum(x, digits = 2) {
  const n = Number(x);
  if (!Number.isFinite(n)) return '';
  const r = Math.round(n * 10 ** digits) / 10 ** digits;
  return String(r);
}

export function fmtScore1(x) {
  const n = Number(x);
  return Number.isFinite(n) ? n.toFixed(1) : '';
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function ago(iso, nowMs = Date.now()) {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000));
  if (s < 90) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60);
  if (hr < 24) return `${hr} h ago`;
  return new Date(iso).toLocaleDateString();
}

// ---------------------------------------------------------------------------
// Passwords: three short words and two digits, easy to read aloud.
// ---------------------------------------------------------------------------

const WORDS = (
  'acorn amber anchor apple arrow aspen autumn badge bamboo banjo barley basil beacon berry birch biscuit ' +
  'blossom bramble breeze brick bridge brook bubble cabin cactus camel candle canyon carrot castle cedar ' +
  'cherry cider clover cobalt comet copper coral cotton crane crayon cricket crystal daisy delta denim ' +
  'desert dolphin dragon drum eagle ember falcon feather fern fiddle field fig firefly flint forest fox ' +
  'garden garnet ginger glacier globe goose granite grape gravel harbor hazel heron hickory honey horizon ' +
  'island ivory jacket jade jasmine kayak kettle kiwi koala lagoon lantern laurel lemon lilac lily linen ' +
  'lotus maple marble meadow melon meteor mint mitten moss mountain nectar needle nutmeg oak oasis ocean ' +
  'olive orbit orchid otter owl paddle panda parrot pearl pebble pepper pine planet plum pocket pony ' +
  'poppy prairie pumpkin quartz quill rabbit raven reef ribbon river robin rocket saddle sage salmon ' +
  'sapphire scarf shell sierra silver sparrow spruce squash star stone summit sunset swan thistle thunder ' +
  'tiger timber topaz tulip tundra turtle valley velvet violet walnut walrus willow window winter zephyr'
).split(' ');

export function makePassword() {
  const pick = (n) => {
    const a = new Uint32Array(1);
    crypto.getRandomValues(a);
    return a[0] % n;
  };
  const w = [];
  while (w.length < 3) {
    const x = WORDS[pick(WORDS.length)];
    if (!w.includes(x)) w.push(x);
  }
  return `${w.join('-')}-${String(10 + pick(90))}`;
}

// ---------------------------------------------------------------------------

/** Enter moves to the next field of a list instead of submitting. */
export function enterMovesOn(inputs, onLast) {
  inputs.forEach((inp, i) => {
    inp.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      if (i + 1 < inputs.length) {
        inputs[i + 1].focus();
        inputs[i + 1].select?.();
      } else onLast?.();
    });
  });
}

export function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
