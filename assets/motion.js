// Motion helpers. Everything here is decoration: if an animation cannot run
// (old browser, reduced motion) the page simply changes without it.

export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(.2, .8, .2, 1)';

/**
 * Smooth re-ordering ("FLIP"): call snapshot() before a list is redrawn and
 * play() after. Rows are matched on data-key.
 */
export function flipSnapshot(container) {
  const map = new Map();
  if (!container || reduced()) return map;
  for (const el of container.querySelectorAll('[data-key]')) map.set(el.dataset.key, el.getBoundingClientRect().top);
  return map;
}

export function flipPlay(container, before) {
  if (!container || reduced() || !before?.size) return;
  for (const el of container.querySelectorAll('[data-key]')) {
    const was = before.get(el.dataset.key);
    if (was === undefined) {
      el.animate?.([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: EASE });
      continue;
    }
    const dy = was - el.getBoundingClientRect().top;
    if (Math.abs(dy) > 1) el.animate?.([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 520, easing: EASE });
  }
}

/** Redraws a list and lets its rows glide to their new places. */
export function flip(container, redraw) {
  const before = flipSnapshot(container);
  redraw();
  flipPlay(container, before);
}

/** Counts a number up or down to its new value. */
export function countTo(el, to, { decimals = 0, duration = 450, suffix = '' } = {}) {
  if (!el) return;
  const target = Number(to);
  const from = Number(el.dataset.v);
  el.dataset.v = String(target);
  const show = (x) => (el.textContent = `${x.toFixed(decimals)}${suffix}`);
  if (!Number.isFinite(from) || from === target || reduced()) {
    show(target);
    return;
  }
  cancelAnimationFrame(Number(el.dataset.raf));
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / duration);
    const e = 1 - (1 - k) ** 3;
    show(from + (target - from) * e);
    if (k < 1) el.dataset.raf = String(requestAnimationFrame(step));
  };
  el.dataset.raf = String(requestAnimationFrame(step));
}

/**
 * Sets text one character per span, rolling in only the characters that
 * changed: clocks tick like a split-flap counter instead of flickering.
 */
export function rollText(el, text) {
  if (!el) return;
  const s = String(text);
  if (el.dataset.text === s) return;
  const prev = el.dataset.text ?? '';
  el.dataset.text = s;
  el.setAttribute('aria-label', s);
  if (reduced() || prev.length !== s.length) {
    el.replaceChildren(...[...s].map((c) => span(c)));
    return;
  }
  const kids = el.children;
  [...s].forEach((c, i) => {
    if (prev[i] === c && kids[i]) return;
    const n = span(c, 'roll');
    if (kids[i]) kids[i].replaceWith(n);
    else el.appendChild(n);
  });
}

function span(c, cls) {
  const x = document.createElement('span');
  x.textContent = c;
  x.setAttribute('aria-hidden', 'true');
  if (cls) x.className = cls;
  if (c === ' ') x.style.whiteSpace = 'pre';
  return x;
}

/** A button briefly confirms what it did ("Saved") before going back. */
export function flashDone(btn, label = 'Saved') {
  if (!btn) return;
  const old = btn.dataset.label || btn.textContent;
  btn.dataset.label = old;
  btn.classList.add('is-done');
  btn.innerHTML = '';
  const tick = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  tick.setAttribute('viewBox', '0 0 24 24');
  tick.setAttribute('class', 'tick');
  tick.innerHTML = '<path d="M5 12.5l4.2 4.2L19 7" />';
  btn.append(tick, document.createTextNode(` ${label}`));
  clearTimeout(Number(btn.dataset.t));
  btn.dataset.t = String(setTimeout(() => {
    btn.classList.remove('is-done');
    btn.textContent = btn.dataset.label;
  }, 1100));
}

/** A short shake for something that was refused. */
export function shake(el) {
  if (!el || reduced()) return;
  el.animate?.([
    { transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(5px)' },
    { transform: 'translateX(-3px)' }, { transform: 'translateX(0)' },
  ], { duration: 360, easing: 'ease-out' });
}

/** Moves a highlight behind the active item of a tab row or menu. */
export function slideIndicator(container, activeSel = '.active, .on', { vertical = false } = {}) {
  if (!container) return;
  let ind = container.querySelector(':scope > .indicator');
  if (!ind) {
    ind = document.createElement('span');
    ind.className = 'indicator';
    ind.setAttribute('aria-hidden', 'true');
    container.prepend(ind);
  }
  const active = container.querySelector(activeSel);
  if (!active) {
    ind.style.opacity = '0';
    return;
  }
  const first = !ind.dataset.ready;
  if (first) ind.style.transition = 'none';
  ind.style.opacity = '1';
  if (vertical) {
    ind.style.transform = `translateY(${active.offsetTop}px)`;
    ind.style.height = `${active.offsetHeight}px`;
  } else {
    ind.style.transform = `translateX(${active.offsetLeft}px)`;
    ind.style.width = `${active.offsetWidth}px`;
  }
  if (first) {
    ind.dataset.ready = '1';
    ind.getBoundingClientRect();
    ind.style.transition = '';
  }
}

/** Numbers each child so CSS can stagger their entrance. */
export function stagger(el, sel = ':scope > *') {
  if (!el) return;
  [...el.querySelectorAll(sel)].forEach((c, i) => c.style.setProperty('--i', String(Math.min(i, 12))));
}
