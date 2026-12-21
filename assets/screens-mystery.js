// The Mystery Dive desk: a team brings an answer, the proctor checks it, and
// the team chooses to rescue its own sub or sabotage another team's.
// Admins also run the staff events here, which treat every team the same.

import { h, fill, toast, confirmBox, fmtTime, plural } from './ui.js?v=2026.12.21.1';
import {
  normTeam, teamSort, clockElapsed, clockSummary, formatClock, mysteryReplay, mysteryCheck, sortEvents,
  activeWindows, STAFF_EVENTS, STAFF_DEFAULTS,
} from './screens-common.js?v=2026.12.21.1';
import { flip, countTo, rollText, slideIndicator, shake } from './motion.js?v=2026.12.21.1';

const UNDO_WINDOW_MS = 10 * 60 * 1000;

/** "2 min", "1 min 30 s", "45 s". */
export function fmtDuration(sec) {
  const t = Math.round(Number(sec) || 0);
  const m = Math.floor(t / 60);
  const r = t % 60;
  if (!m) return `${r} s`;
  return r ? `${m} min ${r} s` : `${m} min`;
}

const num = (x) => (Number.isInteger(Number(x)) ? String(Number(x)) : Number(x).toFixed(1));

/** How many times a rescue at round second `at` counts (double rescue). */
export function rescueTimes(events, at) {
  return Math.max(1, ...activeWindows(events, Number(at)).filter((w) => w.kind === 'double').map((w) => w.amount ?? 2));
}

export const STAFF_INFO = {
  supply: { name: 'Supply drop', verb: 'Start' },
  salvage: { name: 'Salvage', verb: 'Start' },
  calm: { name: 'Calm water', verb: 'Start' },
  double: { name: 'Double rescue', verb: 'Start' },
  quiet: { name: 'Quiet running', verb: 'Start' },
};

export function describeEvent(ev, s, events = null) {
  const p = ev.problem ? `problem ${ev.problem}` : '';
  switch (ev.kind) {
    case 'rescue': {
      const times = events ? rescueTimes(events, ev.elapsed_s) : 1;
      return `${ev.team} rescued · +${num(s.md_rescue * times)}${times > 1 ? ` (×${num(times)})` : ''} · ${p}`;
    }
    case 'sabotage': return `${ev.team} sabotaged ${ev.target} · −${s.md_sabotage} · ${p}`;
    case 'wrong': return `${ev.team} wrong answer on ${p}${ev.answer ? ` ("${ev.answer}")` : ''}`;
    case 'supply': return `Supply drop · +${num(ev.amount ?? STAFF_DEFAULTS.supply.amount)} to every team not at Rock Bottom`;
    case 'salvage': {
      const to = num(ev.amount ?? s.md_salvage);
      return ev.target ? `Salvage for ${ev.target} · set to ${to}` : `Salvage · every team at Rock Bottom back to ${to}`;
    }
    case 'calm': return `Calm water · scores stop dropping for ${fmtDuration(ev.duration_s)}`;
    case 'double': return `Double rescue · rescues ×${num(ev.amount ?? 2)} for ${fmtDuration(ev.duration_s)}`;
    case 'quiet': return `Quiet running · no sabotage for ${fmtDuration(ev.duration_s)}`;
    case 'nuke': return `NUKE on ${ev.target} · −${s.md_nuke}`;
    default: return ev.kind;
  }
}

/** Badge text for a running timed event. */
export function effectLabel(w) {
  if (w.kind === 'calm') return 'Calm water';
  if (w.kind === 'double') return `Rescues ×${num(w.amount ?? 2)}`;
  if (w.kind === 'quiet') return 'Quiet running';
  return w.kind;
}

export function mysteryScreen({ store, me }) {
  let s = store.settings();
  let team = null;
  let pending = null; // { team, problem, answer, mark }
  let busy = false;
  let logFilter = 'all';
  let lastStandings = 0;
  let choice = null; // live bits of the rescue / sabotage panel

  const elapsed = () => clockElapsed(store.data.clocks.mystery, store.serverNow());
  const replay = () => mysteryReplay({ teams: store.data.teams, events: store.data.events, settings: s, atElapsed: elapsed() });
  const windowsNow = () => activeWindows(store.data.events, elapsed());

  const clockEl = h('div', { class: 'big-clock', role: 'timer' });
  const clockNote = h('div', { class: 'note', hidden: true });
  const effectsEl = h('div', { class: 'effects', 'aria-live': 'polite' });
  const clockBtns = h('div', { class: 'row gap' });
  const teamInput = h('input', { class: 'input id-input', id: 'md-team', autocomplete: 'off', inputmode: 'numeric', maxlength: 3, placeholder: '07' });
  const problemInput = h('input', { class: 'input id-input id-input-sm', id: 'md-problem', autocomplete: 'off', inputmode: 'numeric', maxlength: 3, placeholder: '1' });
  const answerInput = h('input', { class: 'input input-lg', id: 'md-answer', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: 100 });
  const checkBtn = h('button', { class: 'btn btn-primary btn-lg', type: 'button', onClick: () => check() }, 'Check answer');
  const teamCard = h('div', { class: 'team-card' });
  const verdictEl = h('div', { class: 'verdict', 'aria-live': 'polite' });
  const logEl = h('div', { class: 'log' });
  const segAll = h('button', { type: 'button', class: 'on', onClick: () => setFilter('all') }, 'All teams');
  const segTeam = h('button', { type: 'button', onClick: () => setFilter('team') }, 'This team');
  const logToggle = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }, segAll, segTeam);
  const standingsEl = h('div', { class: 'standings' });
  const adminEl = me.admin ? h('section', { class: 'card' }) : null;

  const el = h('div', { class: 'entry mystery' },
    h('section', { class: 'entry-main' },
      h('div', { class: 'card' },
        h('div', { class: 'row between wrap' }, h('h2', null, 'Clock'), clockEl),
        clockNote,
        effectsEl,
        me.admin ? clockBtns : null),
      h('div', { class: 'card' },
        h('div', { class: 'entry-head' },
          h('label', { class: 'field id-field', htmlFor: 'md-team' }, h('span', null, 'Team'), teamInput),
          h('label', { class: 'field id-field', htmlFor: 'md-problem' }, h('span', null, 'Problem'), problemInput),
          h('label', { class: 'field grow', htmlFor: 'md-answer' }, h('span', null, 'Answer'), answerInput)),
        h('div', { class: 'row gap' }, checkBtn, h('button', { class: 'btn', type: 'button', onClick: () => reset() }, 'Clear')),
        teamCard,
        verdictEl),
      h('div', { class: 'card' },
        h('div', { class: 'row between wrap' }, h('h2', null, 'Recent actions'), logToggle),
        logEl),
      adminEl),
    h('aside', { class: 'entry-side' },
      h('section', { class: 'card' }, h('h2', null, 'Standings'), standingsEl)));

  // ---- input flow ---------------------------------------------------------

  function pickTeam() {
    const t = normTeam(teamInput.value);
    const known = t && store.data.teams.some((x) => x.team === t);
    team = known ? t : null;
    if (t) teamInput.value = t;
    pending = null;
    choice = null;
    renderCard(true);
    segTeam.textContent = team ? `Team ${team}` : 'This team';
    if (logFilter === 'team') renderLog();
    slideIndicator(logToggle, '.on');
    if (!t && teamInput.value.trim()) showVerdict('error', 'Type a team number, like 07.');
    else if (t && !known) showVerdict('error', `Team ${t} is not on the team list. Check the number.`);
    else fill(verdictEl);
    if (teamInput.value.trim() && !known) shake(teamInput);
    return known;
  }

  teamInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (pickTeam()) problemInput.focus();
  });
  teamInput.addEventListener('change', pickTeam);
  teamInput.addEventListener('input', () => {
    if (team && normTeam(teamInput.value) !== team) {
      team = null;
      pending = null;
      choice = null;
      renderCard(true);
      fill(verdictEl);
    }
  });
  problemInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    answerInput.focus();
  });
  for (const inp of [problemInput, answerInput]) {
    inp.addEventListener('input', () => {
      if (pending) {
        pending = null;
        choice = null;
        fill(verdictEl);
      }
    });
  }
  answerInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    check();
  });

  function showVerdict(kind, ...content) {
    fill(verdictEl, h('div', { class: `verdict-box verdict-${kind}` }, ...content));
  }

  function check() {
    if (busy) return;
    if (!team && !pickTeam()) {
      teamInput.focus();
      return;
    }
    const problem = Number(problemInput.value.trim());
    const answer = answerInput.value.trim();
    const r = mysteryCheck({
      team, problem, answer, key: store.key(), events: store.data.events, settings: s, atElapsed: elapsed(), teams: store.data.teams,
    });
    choice = null;
    if (!r.ok) {
      pending = null;
      showVerdict('error', r.reason);
      const bad = Number.isInteger(problem) && problem >= 1 ? answerInput : problemInput;
      shake(bad);
      bad.focus();
      return;
    }
    if (r.alreadySolved) {
      pending = null;
      const used = sortEvents(store.data.events).find((e) => e.team === team && e.problem === problem && (e.kind === 'rescue' || e.kind === 'sabotage'));
      showVerdict('error',
        h('strong', null, `Team ${team} already used problem ${problem}.`),
        used ? h('div', { class: 'muted' }, `${describeEvent(used, s, store.data.events)}, entered by ${used.entered_by || 'someone'} at ${fmtTime(used.created_at)}.`) : null,
        h('div', null, 'Each problem counts once per team.'));
      return;
    }
    pending = { team, problem, answer, mark: r.mark };
    if (r.mark === 'wrong') {
      showVerdict('wrong',
        h('strong', { class: 'verdict-title' }, 'Not correct'),
        h('p', null, 'Check you typed what the team wrote. If it is right as typed, record it and send the team back.'),
        h('div', { class: 'row gap' },
          h('button', { class: 'btn', type: 'button', onClick: () => act('wrong') }, 'Record wrong answer'),
          h('button', { class: 'btn btn-quiet', type: 'button', onClick: () => answerInput.select() }, 'Fix the typing')));
      return;
    }
    renderChoice();
  }

  function renderChoice() {
    const rep = replay();
    const mine = rep.get(team);
    const sunk = Boolean(mine?.sunk);
    const targetInput = h('input', { class: 'input id-input id-input-sm', autocomplete: 'off', inputmode: 'numeric', maxlength: 3, placeholder: '12', 'aria-label': 'Team to sabotage' });
    const targetInfo = h('div', { class: 'muted small target-info' }, 'Which team?');
    const sabBtn = h('button', { class: 'btn btn-sabotage btn-lg', type: 'button', disabled: true }, `Sabotage −${s.md_sabotage}`);
    const rescueBtn = h('button', { class: 'btn btn-rescue btn-lg', type: 'button', disabled: sunk, onClick: () => act('rescue') }, `Rescue +${s.md_rescue}`);
    const rescueNote = h('div', { class: 'muted small' });
    const sabNote = h('div', { class: 'small text-danger', hidden: true });

    const setText = (node, text) => {
      if (node.textContent !== text) node.textContent = text;
    };
    // Works out the sabotage side and sets each control once, so a button
    // that has focus is never switched off and on again.
    const showTarget = () => {
      const quiet = windowsNow().filter((w) => w.kind === 'quiet');
      sabNote.hidden = !quiet.length;
      if (targetInput.disabled !== Boolean(quiet.length)) targetInput.disabled = Boolean(quiet.length);
      let enable = false;
      let label = `Sabotage −${s.md_sabotage}`;
      let info = 'Which team?';
      if (quiet.length) {
        const left = Math.max(...quiet.map((w) => w.end)) - elapsed();
        setText(sabNote, `Quiet running: sabotage is off for another ${fmtDuration(Math.ceil(left))}. The team can rescue, or come back later.`);
        label = 'Sabotage is off';
        info = '';
      } else if (targetInput.value.trim()) {
        const t = normTeam(targetInput.value);
        const tm = t && store.data.teams.find((x) => x.team === t);
        if (!tm) info = h('span', { class: 'text-danger' }, t ? `Team ${t} is not on the list.` : 'Type a team number.');
        else if (t === team) info = h('span', { class: 'text-danger' }, 'A team cannot sabotage itself.');
        else {
          const st = replay().get(t);
          enable = true;
          label = `Sabotage team ${t} −${s.md_sabotage}`;
          info = [`${tm.name || `Team ${t}`} · ${st ? st.score.toFixed(1) : s.md_start}`,
            st?.sunk ? h('span', { class: 'text-danger' }, ' · already at Rock Bottom, so this changes nothing') : null];
        }
      }
      if (sabBtn.disabled === enable) sabBtn.disabled = !enable;
      setText(sabBtn, label);
      const key = JSON.stringify(typeof info === 'string' ? info : [targetInput.value, info?.textContent ?? '', Array.isArray(info) ? info[0] : '']);
      if (targetInfo.dataset.k !== key) {
        targetInfo.dataset.k = key;
        fill(targetInfo, ...(Array.isArray(info) ? info : [info]));
      }
    };
    const showRescue = () => {
      const times = rescueTimes(store.data.events, elapsed());
      const gain = s.md_rescue * times;
      const label = `Rescue +${num(gain)}`;
      if (rescueBtn.dataset.label !== label) {
        rescueBtn.dataset.label = label;
        rescueBtn.replaceChildren(label, times > 1 ? h('span', { class: 'times' }, `×${num(times)}`) : '');
      }
      fill(rescueNote, sunk
        ? `Team ${team} is at Rock Bottom and cannot gain points. It can still sabotage.`
        : times > 1 ? `Double rescue is on: a rescue is worth ${num(gain)} right now.` : `Adds ${s.md_rescue} to team ${team}.`);
    };
    targetInput.addEventListener('input', showTarget);
    targetInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!sabBtn.disabled) sabBtn.click();
      }
    });
    sabBtn.addEventListener('click', () => act('sabotage', normTeam(targetInput.value)));
    showVerdict('right',
      h('strong', { class: 'verdict-title' }, `Correct · team ${team}, problem ${pending.problem}`),
      h('p', null, 'Ask the team what they want to do.'),
      h('div', { class: 'choice' },
        h('div', { class: 'choice-col' }, rescueBtn, rescueNote),
        h('div', { class: 'choice-col' },
          h('div', { class: 'row gap' }, targetInput, sabBtn),
          targetInfo, sabNote)));
    showRescue();
    showTarget();
    choice = { refresh: () => { showRescue(); showTarget(); } };
    (sunk ? targetInput : rescueBtn).focus();
  }

  async function act(kind, target = null) {
    if (busy || !pending) return;
    const p = pending;
    const times = kind === 'rescue' ? rescueTimes(store.data.events, elapsed()) : 1;
    busy = true;
    choice = null;
    verdictEl.querySelectorAll('button, input').forEach((b) => (b.disabled = true));
    try {
      await store.mysteryAct(kind, p.team, target, p.problem, p.answer);
    } catch (e) {
      busy = false;
      showVerdict('error', h('strong', null, 'Not recorded. '), e.message,
        h('div', null, h('button', { class: 'btn btn-sm', type: 'button', onClick: () => check() }, 'Try again')));
      return;
    }
    busy = false;
    if (kind === 'rescue') toast(`Team ${p.team} rescued: +${num(s.md_rescue * times)}`);
    else if (kind === 'sabotage') toast(`Team ${p.team} sabotaged team ${target}: −${s.md_sabotage}`);
    else toast(`Recorded a wrong answer for team ${p.team}, problem ${p.problem}`, 'info');
    reset();
  }

  function reset() {
    team = null;
    pending = null;
    choice = null;
    teamInput.value = '';
    problemInput.value = '';
    answerInput.value = '';
    segTeam.textContent = 'This team';
    fill(verdictEl);
    renderCard(true);
    if (logFilter === 'team') renderLog();
    slideIndicator(logToggle, '.on');
    teamInput.focus();
  }

  // ---- views --------------------------------------------------------------

  let clockPhase = null;
  function renderClock() {
    const c = store.data.clocks.mystery;
    const now = store.serverNow();
    const sum = clockSummary(c, now);
    clockEl.className = `big-clock phase-${sum.phase}`;
    rollText(clockEl, sum.text);
    const note = {
      idle: 'The clock has not started, so scores are not dropping yet. Answers can still be recorded.',
      paused: 'The clock is paused. Scores are not dropping.',
      over: 'The round is over. Anything recorded now counts at the final second.',
    }[sum.phase];
    clockNote.hidden = !note;
    clockNote.textContent = note || '';
    renderEffects();
    if (me.admin && clockPhase !== sum.phase) {
      clockPhase = sum.phase;
      const run = (fn) => async () => {
        try {
          await fn();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
      fill(clockBtns,
        sum.phase === 'running'
          ? h('button', { class: 'btn', type: 'button', onClick: run(() => store.clock('mystery', 'pause')) }, 'Pause')
          : h('button', { class: 'btn btn-primary', type: 'button', disabled: sum.phase === 'over', onClick: run(() => store.clock('mystery', 'start')) }, sum.phase === 'idle' ? 'Start the round' : 'Resume'),
        h('button', { class: 'btn', type: 'button', onClick: run(() => store.clock('mystery', 'add', 60)) }, '+1 minute'),
        h('a', { class: 'btn btn-quiet', href: '#/admin/clocks' }, 'More clock controls'));
    }
  }

  // Running staff events, as badges with the time they have left.
  const effectEls = new Map();
  function renderEffects() {
    const at = elapsed();
    const wins = windowsNow();
    const live = new Set(wins.map((w) => String(w.id)));
    for (const [id, node] of effectEls) {
      if (!live.has(id)) {
        node.remove();
        effectEls.delete(id);
      }
    }
    for (const w of wins) {
      const id = String(w.id);
      let node = effectEls.get(id);
      if (!node) {
        node = h('span', { class: `effect effect-${w.kind}` }, h('span', { class: 'effect-dot', 'aria-hidden': 'true' }), effectLabel(w), h('span', { class: 'mono effect-left' }));
        effectEls.set(id, node);
        effectsEl.append(node);
      }
      rollText(node.querySelector('.effect-left'), formatClock(Math.max(0, w.end - at)));
    }
    effectsEl.hidden = !wins.length;
    choice?.refresh();
  }

  let cardTeam = null;
  function renderCard(rebuild = false) {
    if (!team) {
      cardTeam = null;
      fill(teamCard);
      return;
    }
    const tm = store.data.teams.find((x) => x.team === team);
    const st = replay().get(team);
    const used = st ? [...st.solved].sort((a, b) => a - b) : [];
    if (rebuild || cardTeam !== team || !teamCard.firstChild) {
      cardTeam = team;
      fill(teamCard,
        h('div', { class: 'team-card-main' },
          h('div', null, h('div', { class: 'who-name' }, `${team} · ${tm?.name || ''}`), h('div', { class: 'muted small used' })),
          h('div', { class: 'team-score' }, h('span', { class: 'n' }), h('div', { class: 'muted small unit' }))));
    }
    const box = teamCard.querySelector('.team-score');
    const n = box.querySelector('.n');
    box.classList.toggle('team-score-sunk', Boolean(st?.sunk));
    if (st?.sunk) {
      delete n.dataset.v;
      n.textContent = 'Rock Bottom';
      box.querySelector('.unit').textContent = `since ${formatClock(st.sunkAt ?? 0)} in`;
    } else {
      countTo(n, (st?.score ?? s.md_start), { decimals: 1 });
      box.querySelector('.unit').textContent = 'points';
    }
    teamCard.querySelector('.used').textContent = used.length ? `Used problems ${used.join(', ')}` : 'No problems used yet';
  }

  function canUndo(ev) {
    if (me.admin) return true;
    return !ev.undone && ev.by_id === me.id && store.serverNow() - Date.parse(ev.created_at) < UNDO_WINDOW_MS;
  }

  async function undo(ev) {
    const restoring = ev.undone;
    const ok = await confirmBox({
      title: restoring ? 'Put this action back?' : 'Undo this action?',
      body: `${describeEvent(ev, s, store.data.events)}. Every score is worked out again as if it ${restoring ? 'had happened' : 'never happened'}.`,
      ok: restoring ? 'Put back' : 'Undo', danger: !restoring,
    });
    if (!ok) return;
    try {
      await store.mysteryUndo(ev.id, !restoring);
      toast(restoring ? 'Put back.' : 'Undone.');
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function setFilter(k) {
    logFilter = k;
    segAll.classList.toggle('on', k === 'all');
    segTeam.classList.toggle('on', k === 'team');
    slideIndicator(logToggle, '.on');
    renderLog();
  }

  function renderLog() {
    let evs = [...store.data.events].sort((a, b) => b.id - a.id);
    if (logFilter === 'team') evs = team ? evs.filter((e) => e.team === team || e.target === team || STAFF_EVENTS.includes(e.kind)) : [];
    evs = evs.slice(0, 30);
    if (!evs.length) {
      fill(logEl, h('p', { class: 'muted' }, logFilter === 'team' && !team ? 'Type a team number above.' : 'Nothing recorded yet.'));
      return;
    }
    let list = logEl.querySelector('.log-list');
    if (!list) {
      list = h('ol', { class: 'log-list' });
      fill(logEl, list);
    }
    flip(list, () => fill(list, evs.map((ev) => {
      const staff = STAFF_EVENTS.includes(ev.kind) || ev.kind === 'nuke';
      return h('li', { class: `log-row log-${ev.kind}${staff ? ' log-staff' : ''}${ev.undone ? ' log-undone' : ''}`, 'data-key': String(ev.id) },
        h('span', { class: 'log-t' }, formatClock(Number(ev.elapsed_s))),
        h('span', { class: 'log-what' }, describeEvent(ev, s, store.data.events),
          h('span', { class: 'muted small' }, ` · ${ev.entered_by || 'someone'}${ev.undone ? ` · undone${ev.undone_by ? ` by ${ev.undone_by}` : ''}` : ''}`)),
        canUndo(ev) ? h('button', { class: 'btn btn-sm btn-quiet', type: 'button', onClick: () => undo(ev) }, ev.undone ? 'Put back' : 'Undo') : h('span'));
    })));
  }

  function renderStandings() {
    const rep = replay();
    const teams = store.data.teams.filter((t) => !t.dq);
    if (!teams.length) {
      fill(standingsEl, h('p', { class: 'muted' }, 'No teams yet.'));
      return;
    }
    const rows = teams.map((t) => ({ t, st: rep.get(t.team) }))
      .sort((a, b) => (b.st?.sunk ? -1 : b.st?.score ?? 0) - (a.st?.sunk ? -1 : a.st?.score ?? 0) || teamSort(a.t.team, b.t.team));
    let list = standingsEl.querySelector('.standings-list');
    if (!list) {
      list = h('ol', { class: 'standings-list' });
      fill(standingsEl, list);
    }
    flip(list, () => fill(list, rows.map(({ t, st }) => h('li', {
      class: `${st?.sunk ? 'sunk' : ''}${t.team === team ? ' on' : ''}`, 'data-key': t.team,
    },
    h('span', { class: 'st-team' }, t.team),
    h('span', { class: 'st-name' }, t.name),
    h('span', { class: 'st-score' }, st?.sunk ? 'Rock Bottom' : (st?.score ?? s.md_start).toFixed(1))))));
  }

  // ---- staff events (admins) ------------------------------------------------

  function renderAdmin() {
    if (!adminEl) return;
    const numBox = (value, { min, max, step = 1, label, unit }) => {
      const input = h('input', { class: 'input num-input', type: 'number', inputmode: 'decimal', value: String(value), min, max, step, 'aria-label': label });
      return { input, el: h('label', { class: 'inline-num' }, input, h('span', { class: 'muted small' }, unit)) };
    };
    const minutes = (box) => Math.round(Number(box.input.value) * 60);
    const fieldsOk = (checks) => {
      for (const [ok, box, msg] of checks) {
        if (!ok) {
          shake(box.input);
          box.input.focus();
          toast(msg, 'error');
          return false;
        }
      }
      return true;
    };
    const clockWord = () => {
      const ph = clockSummary(store.data.clocks.mystery, store.serverNow()).phase;
      if (ph === 'running') return '';
      if (ph === 'over') return ' The round is over, so this has no effect on the scores.';
      return ' The clock is not running, so the time starts counting when the round runs.';
    };
    const start = async (kind, opts, confirm) => {
      const ok = await confirmBox({ title: confirm.title, body: `${confirm.body} It is logged, shows on the projector, and you can undo it from Recent actions.${clockWord()}`, ok: STAFF_INFO[kind].verb });
      if (!ok) return;
      try {
        await store.mysteryAct(kind, null, null, null, null, opts);
        toast(confirm.done);
      } catch (e) {
        toast(e.message, 'error');
      }
    };

    const sunkCount = () => {
      const rep = replay();
      return store.data.teams.filter((t) => !t.dq && rep.get(t.team)?.sunk).length;
    };
    const afloat = () => store.data.teams.filter((t) => !t.dq).length - sunkCount();

    const supplyPts = numBox(STAFF_DEFAULTS.supply.amount, { min: 1, max: 1000, label: 'Points for every team', unit: 'points' });
    const salvPts = numBox(s.md_salvage, { min: 1, max: 100000, label: 'Score to come back at', unit: 'points' });
    const calmMin = numBox(STAFF_DEFAULTS.calm.duration_s / 60, { min: 0.5, max: 30, step: 0.5, label: 'Calm water minutes', unit: 'min' });
    const dblTimes = numBox(STAFF_DEFAULTS.double.amount, { min: 1, max: 5, step: 0.5, label: 'Rescue multiplier', unit: '×' });
    const dblMin = numBox(STAFF_DEFAULTS.double.duration_s / 60, { min: 0.5, max: 30, step: 0.5, label: 'Double rescue minutes', unit: 'min' });
    const quietMin = numBox(STAFF_DEFAULTS.quiet.duration_s / 60, { min: 0.5, max: 30, step: 0.5, label: 'Quiet running minutes', unit: 'min' });
    const durOk = (box) => [minutes(box) >= 10 && minutes(box) <= 1800, box, 'Pick 10 seconds to 30 minutes.'];

    const card = (kind, text, inputs, onGo) => h('div', { class: `staff-event staff-${kind}` },
      h('div', { class: 'staff-event-head' }, h('span', { class: `staff-glyph glyph-${kind}`, 'aria-hidden': 'true' }), h('h3', null, STAFF_INFO[kind].name)),
      h('p', null, text),
      h('div', { class: 'row gap wrap' }, ...inputs.map((b) => b.el)),
      h('button', { class: 'btn btn-staff', type: 'button', onClick: onGo }, STAFF_INFO[kind].verb));

    fill(adminEl,
      h('div', { class: 'row between wrap' }, h('h2', null, 'Staff events'), h('span', { class: 'eyebrow' }, 'Admins only')),
      h('p', { class: 'muted small' }, 'Each one treats every team the same. Change the numbers before you start one if you like.'),
      h('div', { class: 'staff-events' },
        card('supply', 'Adds points to every team not at Rock Bottom.', [supplyPts], () => {
          const pts = Number(supplyPts.input.value);
          if (!fieldsOk([[pts > 0 && pts <= 1000, supplyPts, 'A supply drop is 1 to 1000 points.']])) return;
          const n = afloat();
          start('supply', { amount: pts }, {
            title: `Supply drop: +${num(pts)}?`,
            body: `${plural(n, 'team')} not at Rock Bottom ${n === 1 ? 'gets' : 'get'} ${num(pts)} points.`,
            done: `Supply drop: +${num(pts)}.`,
          });
        }),
        card('salvage', 'Every team at Rock Bottom goes back to this score and can gain points again.', [salvPts], () => {
          const pts = Number(salvPts.input.value);
          if (!fieldsOk([[pts > 0 && pts <= 100000, salvPts, 'Pick a score above 0.']])) return;
          const n = sunkCount();
          start('salvage', { amount: pts }, {
            title: n ? `Salvage ${plural(n, 'team')} at Rock Bottom?` : 'Salvage? No team is at Rock Bottom',
            body: n ? `${plural(n, 'team')} ${n === 1 ? 'goes' : 'go'} back to ${num(pts)} points. Other teams are not changed.` : 'No team is at Rock Bottom right now, so nothing changes.',
            done: n ? `Salvage: ${plural(n, 'team')} back to ${num(pts)}.` : 'Salvage recorded. No team was at Rock Bottom.',
          });
        }),
        card('calm', 'Scores stop dropping for this long. Rescues and sabotage still count.', [calmMin], () => {
          if (!fieldsOk([durOk(calmMin)])) return;
          const d = minutes(calmMin);
          start('calm', { duration: d }, {
            title: `Calm water for ${fmtDuration(d)}?`,
            body: `Scores stop dropping for ${fmtDuration(d)}.`,
            done: `Calm water: ${fmtDuration(d)}.`,
          });
        }),
        card('double', 'Rescues are worth this many times as much for this long.', [dblTimes, dblMin], () => {
          const x = Number(dblTimes.input.value);
          if (!fieldsOk([[x >= 1 && x <= 5, dblTimes, 'Pick 1 to 5 times.'], durOk(dblMin)])) return;
          const d = minutes(dblMin);
          start('double', { amount: x, duration: d }, {
            title: `Rescues ×${num(x)} for ${fmtDuration(d)}?`,
            body: `A rescue is worth ${num(s.md_rescue * x)} instead of ${s.md_rescue} for ${fmtDuration(d)}.`,
            done: `Double rescue: ×${num(x)} for ${fmtDuration(d)}.`,
          });
        }),
        card('quiet', 'No sabotage for this long. Rescues still count.', [quietMin], () => {
          if (!fieldsOk([durOk(quietMin)])) return;
          const d = minutes(quietMin);
          start('quiet', { duration: d }, {
            title: `Quiet running for ${fmtDuration(d)}?`,
            body: `The desk will not record a sabotage for ${fmtDuration(d)}. Teams can still rescue.`,
            done: `Quiet running: no sabotage for ${fmtDuration(d)}.`,
          });
        })));
  }

  renderClock();
  renderCard(true);
  renderLog();
  renderStandings();
  renderAdmin();

  return {
    el,
    focus: () => teamInput.focus(),
    mounted: () => slideIndicator(logToggle, '.on'),
    dirty: () => (pending && pending.mark === 'right' ? `Team ${pending.team}'s correct answer to problem ${pending.problem} is not recorded yet.` : null),
    update(table) {
      if (table === 'settings' || table === '*') {
        s = store.settings();
        renderAdmin();
      }
      if (['mystery_events', 'teams', 'settings', 'clocks', '*'].includes(table)) {
        renderCard();
        renderLog();
        renderStandings();
        renderEffects();
      }
      if (['clocks', '*'].includes(table)) renderClock();
    },
    tick() {
      renderClock();
      renderCard();
      if (Date.now() - lastStandings > 2000) {
        lastStandings = Date.now();
        renderStandings();
      }
    },
  };
}
