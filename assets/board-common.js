// What both projector boards share: polling with server time, the
// connection line, the full-screen button and a hidden cursor.

import { resolvedConfig } from './config.js?v=2026.12.21.2';
import { createBoardSource } from './store.js?v=2026.12.21.2';
import { h } from './ui.js?v=2026.12.21.2';

export const cfg = resolvedConfig(location.search, { allowUrlParams: true });

/**
 * Calls fetchFn every cfg.BOARD_POLL_MS. onData(data, offsetMs) gets each
 * answer; offsetMs is the server clock minus this laptop's. A failed poll
 * keeps the last picture up and says so in the footer.
 */
export async function startPolling(pick, onData, connEl) {
  let source;
  try {
    source = await createBoardSource(cfg);
  } catch (e) {
    connEl.textContent = `Cannot load: ${e.message}`;
    setTimeout(() => location.reload(), 15000);
    return;
  }
  let offset = 0;
  let fails = 0;
  let lastOk = 0;
  const poll = async () => {
    const t0 = Date.now();
    try {
      const data = await pick(source)();
      const t1 = Date.now();
      if (data?.now) offset = Date.parse(data.now) - (t0 + t1) / 2;
      fails = 0;
      lastOk = Date.now();
      connEl.textContent = '';
      onData(data, offset);
    } catch (e) {
      fails++;
      if (fails >= 2) connEl.textContent = `Reconnecting… last update ${Math.round((Date.now() - lastOk) / 1000)} s ago`;
      if (!lastOk) connEl.textContent = 'Connecting…';
    } finally {
      setTimeout(poll, fails ? Math.min(15000, cfg.BOARD_POLL_MS * (fails + 1)) : cfg.BOARD_POLL_MS);
    }
  };
  poll();
  // Demo boards in the same browser hear changes straight away.
  if (cfg.DEMO) {
    addEventListener('storage', (e) => {
      if (e.key === 'sfmo-grading-demo') pick(source)().then((d) => onData(d, 0)).catch(() => {});
    });
  }
}

export function chrome() {
  const fs = h('button', { class: 'b-fs', type: 'button', onClick: () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  } }, 'Full screen');
  document.body.appendChild(fs);
  let t = null;
  const wake = () => {
    document.body.classList.remove('idle');
    clearTimeout(t);
    t = setTimeout(() => document.body.classList.add('idle'), 3000);
  };
  addEventListener('mousemove', wake);
  addEventListener('keydown', (e) => {
    if (e.key === 'f') fs.click();
    wake();
  });
  wake();
  // A board left up all day picks up a new version after a deploy.
  setInterval(() => {
    if (document.visibilityState === 'visible') location.reload();
  }, 6 * 3600 * 1000);
}

export function teamHue(team, index) {
  const n = Number(team) || index || 0;
  return Math.round((n * 137.508) % 360);
}
