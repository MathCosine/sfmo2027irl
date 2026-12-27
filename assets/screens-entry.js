// Entering papers: Individual sheets and Guts sets.

import { h, fill, toast, confirmBox, enterMovesOn, fmtTime, plural } from './ui.js?v=2026.12.27.3';
import {
  parseStudentId, normTeam, markAnswer, gradeSheet, gradeGutsSet, gutsProblemNumber, keyGaps, teamSort,
  lockKeeper, draftKeeper, sameAnswers, padAnswers, clockSummary, gutsShouldFreeze, parseEstimate, MARK_WORD, MEMBER_LETTERS,
} from './screens-common.js?v=2026.12.27.3';
import { countTo, flashDone, flip, rollText, shake } from './motion.js?v=2026.12.27.3';

const LOCK_RETRY_MS = 10000;

function answerBox(label, ariaLabel) {
  const input = h('input', {
    class: 'input ans-input', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: 60, 'aria-label': ariaLabel,
  });
  const markEl = h('span', { class: 'ans-mark', 'aria-hidden': 'true' });
  const wrap = h('label', { class: 'ans' }, h('span', { class: 'ans-n' }, label), input, markEl);
  return { wrap, input, markEl };
}

function paintBox(box, given, key) {
  const m = markAnswer(given, key);
  box.wrap.className = `ans mark-${m}`;
  box.markEl.textContent = m === 'right' ? '✓' : m === 'wrong' ? '✗' : '';
  box.input.title = MARK_WORD[m];
}

// ===========================================================================
// Individual
// ===========================================================================

export function individualScreen({ store, cfg }) {
  let locked = null;
  const lock = lockKeeper(store, 'ind', {
    renewMs: cfg.CLAIM_RENEW_MS,
    onLost: (who) => {
      locked = who;
      renderLock();
    },
  });
  const draft = draftKeeper('ind');
  let n = store.settings().individual_problems;
  let sel = null; // { id, team, member }
  let baseline = padAnswers([], n);
  let baseTie = '';
  let loadedAt = null;
  let saving = false;
  let lastRetry = 0;
  const recent = [];

  const idInput = h('input', {
    class: 'input id-input', id: 'ind-id', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 6, placeholder: '07A',
  });
  const whoEl = h('div', { class: 'who' });
  const lockEl = h('div', { class: 'note note-warn', hidden: true, role: 'status' });
  const changedEl = h('div', { class: 'note note-warn', hidden: true, role: 'status' });
  const draftEl = h('div', { class: 'note', hidden: true });
  const grid = h('div', { class: 'answer-grid' });
  let boxes = [];
  const tieBox = answerBox('Tiebreaker', 'Tiebreaker estimate');
  const tieHint = h('span', { class: 'tie-hint', role: 'status' });
  tieBox.input.addEventListener('input', () => onAnswerInput());
  const scoreEl = h('div', { class: 'score-line' });
  const msgEl = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const saveBtn = h('button', { class: 'btn btn-primary btn-lg', type: 'button', onClick: () => save() }, 'Save sheet');
  const clearBtn = h('button', { class: 'btn', type: 'button', onClick: () => clearForm() }, 'Clear');
  const delBtn = h('button', { class: 'btn btn-quiet text-danger', type: 'button', hidden: true, onClick: () => del() }, 'Delete saved sheet');
  const todoFilter = h('input', { class: 'input input-sm', placeholder: 'Team', inputmode: 'numeric', 'aria-label': 'Show one team', maxlength: 3 });
  const todoEl = h('div', { class: 'todo' });
  const recentEl = h('div', { class: 'recent' });

  const el = h('div', { class: 'entry' },
    h('section', { class: 'entry-main card' },
      h('div', { class: 'entry-head' },
        h('label', { class: 'field id-field', htmlFor: 'ind-id' }, h('span', null, 'Student ID'), idInput),
        whoEl),
      draftEl, lockEl, changedEl,
      grid,
      h('div', { class: 'tie-row' }, tieBox.wrap, tieHint),
      scoreEl,
      msgEl,
      h('div', { class: 'row gap entry-actions' }, saveBtn, clearBtn, h('span', { class: 'grow' }), delBtn),
      h('p', { class: 'muted small' }, 'Type each answer as written. Enter moves to the next box. Green matches the key, red does not.')),
    h('aside', { class: 'entry-side' },
      h('section', { class: 'card' },
        h('div', { class: 'row between' }, h('h2', null, 'Still to enter'), todoFilter),
        todoEl),
      h('section', { class: 'card' }, h('h2', null, 'You saved'), recentEl)));

  function buildGrid() {
    const vals = boxes.map((b) => b.input.value);
    boxes = Array.from({ length: n }, (_, i) => answerBox(String(i + 1), `Problem ${i + 1}`));
    fill(grid, boxes.map((b) => b.wrap));
    boxes.forEach((b, i) => {
      b.input.value = vals[i] ?? '';
      b.input.addEventListener('input', onAnswerInput);
    });
    enterMovesOn([...boxes.map((b) => b.input), tieBox.input], () => saveBtn.focus());
    paint();
  }

  const answers = () => boxes.map((b) => b.input.value.trim());
  const tie = () => tieBox.input.value.trim();
  const dirty = () => (sel && (tie() !== baseTie || !sameAnswers(answers(), baseline, n)) ? `The answers typed for ${sel.id} are not saved.` : null);

  function onAnswerInput() {
    paint();
    if (sel) draft.save({ id: sel.id, answers: answers(), tiebreaker: tie() });
    msgEl.hidden = true;
  }

  function paint() {
    const key = store.key().individual;
    boxes.forEach((b, i) => paintBox(b, b.input.value, key[i]));
    // An estimate is not right or wrong, but it has to be a number to count.
    const unreadable = tie() !== '' && parseEstimate(tie()) === null;
    tieBox.wrap.classList.toggle('mark-wrong', unreadable);
    tieBox.markEl.textContent = unreadable ? '!' : '';
    tieHint.classList.toggle('text-danger', unreadable);
    tieHint.textContent = unreadable
      ? 'Not a number, so it will not count as an estimate. Check the paper.'
      : 'The estimate at the bottom of the sheet. It only decides ties.';
    const { score } = gradeSheet(answers(), key, n);
    const gaps = keyGaps(key, n).length;
    if (!scoreEl.firstChild) {
      fill(scoreEl,
        h('strong', null, 'Score ', h('span', { class: 'score-n' }), ` / ${n}`),
        h('span', { class: 'muted score-gaps' }));
    }
    scoreEl.querySelector('strong').lastChild.textContent = ` / ${n}`;
    countTo(scoreEl.querySelector('.score-n'), score, { duration: 320 });
    scoreEl.querySelector('.score-gaps').textContent = gaps ? ` · ${plural(gaps, 'problem')} with no key yet, counted as not right for now` : '';
  }

  function setBoxes(vals, tiebreaker = '') {
    boxes.forEach((b, i) => (b.input.value = vals[i] ?? ''));
    tieBox.input.value = tiebreaker;
    paint();
  }

  function renderWho() {
    if (!sel) {
      const raw = idInput.value.trim();
      fill(whoEl, raw.length >= 2
        ? h('span', { class: 'muted' }, 'IDs are the team number and a letter A to D, like 07A.')
        : h('span', { class: 'muted' }, 'Type the ID on the sheet.'));
      delBtn.hidden = true;
      return;
    }
    const d = store.data;
    const st = d.students.find((x) => x.id === sel.id);
    const tm = d.teams.find((t) => t.team === sel.team);
    const sheet = d.sheets.find((x) => x.id === sel.id);
    const rosterKnown = d.students.length > 0;
    const teamMissing = !tm && d.teams.length > 0;
    fill(whoEl,
      h('div', { class: 'who-name' }, st?.name || (teamMissing ? 'Team not on the list' : rosterKnown ? 'Not on the student list' : `Student ${sel.id}`),
        st?.dq || tm?.dq ? h('span', { class: 'tag tag-danger' }, 'DQ') : null),
      h('div', { class: 'muted' }, tm ? `Team ${tm.team}${tm.name ? ` · ${tm.name}` : ''}` : `Team ${sel.team}`),
      sheet
        ? h('div', { class: 'who-saved' }, `Saved by ${sheet.entered_by || 'someone'} at ${fmtTime(sheet.updated_at)}. Saving again replaces it.`)
        : h('div', { class: 'who-new' }, 'Not entered yet.'),
      teamMissing
        ? h('div', { class: 'text-danger' }, `Check the ID. There is no team ${sel.team} on the team list.`)
        : !st && rosterKnown ? h('div', { class: 'muted small' }, 'Check the ID. If it is right, you can still save it.') : null);
    delBtn.hidden = !sheet;
  }

  function renderLock() {
    if (locked && sel) {
      lockEl.hidden = false;
      lockEl.textContent = `${locked} has ${sel.id} open right now. Wait for them to finish. If they have walked away it frees up within two minutes.`;
    } else lockEl.hidden = true;
    saveBtn.disabled = Boolean(locked) || saving;
  }

  /** preset: { answers, tiebreaker } typed earlier and never saved. */
  async function select(p, preset) {
    if (sel && p && p.id === sel.id) return;
    const warn = dirty();
    if (warn && !(await confirmBox({ title: 'Switch sheets?', body: `${warn} Switch anyway and lose them?`, ok: 'Switch', danger: true }))) {
      idInput.value = sel.id;
      return;
    }
    await lock.release();
    sel = p;
    locked = null;
    changedEl.hidden = true;
    msgEl.hidden = true;
    const sheet = p && store.data.sheets.find((x) => x.id === p.id);
    baseline = padAnswers(sheet?.answers, n);
    baseTie = sheet?.tiebreaker || '';
    loadedAt = sheet?.updated_at || null;
    if (preset) setBoxes(preset.answers, preset.tiebreaker);
    else setBoxes(baseline, baseTie);
    if (!preset && (!p || draft.read()?.id !== p.id)) draft.clear();
    renderWho();
    renderLock();
    renderTodo();
    if (!p) return;
    const who = await lock.acquire(p.id);
    if (sel !== p) return;
    locked = who;
    renderLock();
  }

  idInput.addEventListener('input', () => {
    const p = parseStudentId(idInput.value);
    if (p) {
      if (!sel || p.id !== sel.id) select(p);
    } else if (sel && !dirty()) {
      select(null);
    } else renderWho();
  });
  idInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const p = parseStudentId(idInput.value);
    if (p) {
      idInput.value = p.id;
      boxes[0]?.input.focus();
    } else {
      msgEl.hidden = false;
      msgEl.textContent = 'That is not a student ID. IDs look like 07A.';
    }
  });

  async function save() {
    if (saving) return;
    const show = (t) => {
      msgEl.textContent = t;
      msgEl.hidden = false;
    };
    if (!sel) {
      idInput.focus();
      return show('Type the student ID first.');
    }
    if (locked) return show(`${locked} has this sheet open. Wait for them to finish.`);
    const d = store.data;
    const st = d.students.find((x) => x.id === sel.id);
    if (d.teams.length && !d.teams.some((t) => t.team === sel.team)) {
      shake(idInput);
      return show(`There is no team ${sel.team} on the team list. Check the ID, or ask an admin to add the team under Admin → Teams.`);
    }
    if (!st && d.students.length && !(await confirmBox({
      title: `Save ${sel.id} anyway?`,
      body: `${sel.id} is not on the student list. If that is the ID written on the sheet, save it. An admin can add the name later.`,
      ok: 'Save anyway',
    }))) return;
    const vals = answers();
    const estimate = tie();
    const existing = d.sheets.find((x) => x.id === sel.id);
    if (!existing && !estimate && vals.every((v) => v === '') &&
        !(await confirmBox({ title: 'Save a blank sheet?', body: `Every answer for ${sel.id} is empty. It will score 0.`, ok: 'Save blank sheet' }))) return;
    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    const target = sel;
    try {
      await store.saveSheet(target.id, target.team, vals, estimate);
    } catch (e) {
      show(`Not saved. ${e.message}`);
      return;
    } finally {
      saving = false;
      saveBtn.textContent = 'Save sheet';
      renderLock();
    }
    flashDone(saveBtn, 'Saved');
    const { score } = gradeSheet(vals, store.key().individual, n);
    toast(`Saved ${target.id}${st?.name ? ` (${st.name})` : ''}: ${score} / ${n}`);
    recent.unshift({ id: target.id, name: st?.name || '', score, at: new Date().toISOString() });
    recent.length = Math.min(recent.length, 12);
    renderRecent();
    draft.clear();
    baseline = vals;
    baseTie = estimate;
    await finish();
  }

  async function finish() {
    await lock.release();
    sel = null;
    locked = null;
    baseline = padAnswers([], n);
    baseTie = '';
    idInput.value = '';
    setBoxes(baseline);
    changedEl.hidden = true;
    msgEl.hidden = true;
    renderWho();
    renderLock();
    renderTodo();
    idInput.focus();
  }

  async function clearForm() {
    const warn = dirty();
    if (warn && !(await confirmBox({ title: 'Clear this sheet?', body: `${warn} Clear them?`, ok: 'Clear', danger: true }))) return;
    draft.clear();
    baseline = answers(); // nothing to protect any more
    baseTie = tie();
    await finish();
  }

  async function del() {
    if (!sel) return;
    const ok = await confirmBox({
      title: `Delete the saved sheet for ${sel.id}?`,
      body: 'Its score comes off the results. Use this for a sheet entered under the wrong ID.',
      ok: 'Delete sheet', danger: true,
    });
    if (!ok) return;
    try {
      await store.deleteSheet(sel.id);
      toast(`Deleted the sheet for ${sel.id}.`);
      draft.clear();
      baseline = answers();
      baseTie = tie();
      await finish();
    } catch (e) {
      msgEl.textContent = `Not deleted. ${e.message}`;
      msgEl.hidden = false;
    }
  }

  function renderTodo() {
    const d = store.data;
    const done = new Set(d.sheets.map((x) => x.id));
    const teamDq = new Set(d.teams.filter((t) => t.dq).map((t) => t.team));
    const f = normTeam(todoFilter.value);
    const chip = (id, title) => h('button', {
      class: `chip${sel?.id === id ? ' chip-on' : ''}`, type: 'button', title,
      onClick: () => {
        idInput.value = id;
        select(parseStudentId(id)).then(() => boxes[0]?.input.focus());
      },
    }, id.slice(-1));
    if (!d.students.length) {
      if (!d.teams.length) {
        fill(todoEl, h('p', { class: 'muted' }, 'No team list yet. An admin adds the team numbers under Admin → Teams.'));
        return;
      }
      // Only team numbers are known: show the letters not entered yet.
      const teams = d.teams.filter((t) => !t.dq && (!f || t.team === f)).sort((a, b) => teamSort(a.team, b.team));
      const rows = teams.map((t) => ({ team: t.team, missing: MEMBER_LETTERS.filter((L) => !done.has(t.team + L)) }))
        .filter((r) => r.missing.length);
      const groups = rows.slice(0, 80);
      flip(todoEl, () => fill(todoEl,
        h('p', { class: 'muted small' }, rows.length
          ? `${plural(rows.length, 'team')} with fewer than ${MEMBER_LETTERS.length} sheets in. A team may have fewer students, so a letter here can be no one.`
          : 'Every team has all its sheets in.'),
        h('div', { class: 'todo-list' }, groups.map((r) => h('div', { class: 'todo-team', 'data-key': r.team },
          h('span', { class: 'todo-team-n' }, r.team),
          r.missing.map((L) => chip(r.team + L, `${r.team}${L}`))))),
        rows.length > groups.length ? h('p', { class: 'muted small' }, `and ${rows.length - groups.length} more teams`) : null));
      return;
    }
    const all = d.students.filter((s) => !s.dq && !teamDq.has(s.team));
    const left = all.filter((s) => !done.has(s.id));
    const shown = f ? left.filter((s) => s.team === f) : left;
    const byTeam = new Map();
    for (const s of shown.sort((a, b) => teamSort(a.team, b.team) || a.id.localeCompare(b.id))) {
      if (!byTeam.has(s.team)) byTeam.set(s.team, []);
      byTeam.get(s.team).push(s);
    }
    const groups = [...byTeam.entries()].slice(0, 80);
    flip(todoEl, () => fill(todoEl,
      h('p', { class: 'muted small' }, left.length ? `${left.length} of ${all.length} students` : `All ${all.length} sheets are in.`),
      h('div', { class: 'todo-list' }, groups.map(([team, list]) => h('div', { class: 'todo-team', 'data-key': team },
        h('span', { class: 'todo-team-n' }, team),
        list.map((s) => chip(s.id, s.name))))),
      byTeam.size > groups.length ? h('p', { class: 'muted small' }, `and ${byTeam.size - groups.length} more teams`) : null));
  }

  function renderRecent() {
    fill(recentEl, recent.length
      ? h('ol', { class: 'plain-list' }, recent.map((r) => h('li', null,
        h('button', { class: 'linkish', type: 'button', onClick: () => { idInput.value = r.id; select(parseStudentId(r.id)); } }, r.id),
        ` ${r.name} · ${r.score}/${n} · ${fmtTime(r.at)}`)))
      : h('p', { class: 'muted' }, 'Sheets you save appear here.'));
  }

  todoFilter.addEventListener('input', renderTodo);

  function offerDraft() {
    const dr = draft.read();
    const p = dr && parseStudentId(dr.id);
    if (!p || (!dr.tiebreaker && dr.answers.every((v) => !v))) return;
    const saved = store.data.sheets.find((x) => x.id === p.id);
    if (saved && (saved.tiebreaker || '') === (dr.tiebreaker || '') && sameAnswers(saved.answers, dr.answers, n)) {
      draft.clear();
      return;
    }
    fill(draftEl,
      `Answers typed for ${p.id} at ${fmtTime(new Date(dr.at).toISOString())} were never saved. `,
      h('button', { class: 'btn btn-sm', type: 'button', onClick: () => { draftEl.hidden = true; idInput.value = p.id; select(p, { answers: padAnswers(dr.answers, n), tiebreaker: dr.tiebreaker }); } }, 'Bring them back'),
      ' ',
      h('button', { class: 'btn btn-sm btn-quiet', type: 'button', onClick: () => { draftEl.hidden = true; draft.clear(); } }, 'Throw away'));
    draftEl.hidden = false;
  }

  buildGrid();
  renderWho();
  renderTodo();
  renderRecent();
  offerDraft();

  return {
    el,
    dirty,
    focus: () => idInput.focus(),
    update(table) {
      if (table === 'settings' || table === '*') {
        const m = store.settings().individual_problems;
        if (m !== n && !dirty()) {
          n = m;
          baseline = padAnswers(baseline, n);
          buildGrid();
        }
      }
      if (['answer_key', 'settings', '*'].includes(table)) paint();
      if (['sheets', '*'].includes(table) && sel) {
        const sheet = store.data.sheets.find((x) => x.id === sel.id);
        const at = sheet?.updated_at || null;
        if (at !== loadedAt && !saving) {
          if (!dirty()) {
            baseline = padAnswers(sheet?.answers, n);
            baseTie = sheet?.tiebreaker || '';
            setBoxes(baseline, baseTie);
          } else {
            changedEl.hidden = false;
            changedEl.textContent = sheet
              ? `${sheet.entered_by || 'Someone'} just saved ${sel.id} too. Check the paper: saving yours replaces theirs.`
              : `Someone just deleted the saved sheet for ${sel.id}.`;
          }
          loadedAt = at;
        }
      }
      if (['sheets', 'students', 'teams', '*'].includes(table)) {
        renderWho();
        renderTodo();
      }
    },
    tick() {
      if (locked && sel && Date.now() - lastRetry > LOCK_RETRY_MS) {
        lastRetry = Date.now();
        const p = sel;
        lock.acquire(p.id).then((who) => {
          if (sel === p) {
            locked = who;
            renderLock();
          }
        });
      }
    },
    destroy() {
      lock.release();
    },
  };
}

// ===========================================================================
// Guts
// ===========================================================================

export function gutsScreen({ store, cfg }) {
  let locked = null;
  const lock = lockKeeper(store, 'guts', {
    renewMs: cfg.CLAIM_RENEW_MS,
    onLost: (who) => {
      locked = who;
      renderLock();
    },
  });
  const draft = draftKeeper('guts');
  let s = store.settings();
  let team = null;
  let setNo = null;
  let baseline = padAnswers([], s.guts_per_set);
  let loadedAt = null;
  let saving = false;
  let lastRetry = 0;
  let lastTick = 0;

  const teamInput = h('input', { class: 'input id-input', id: 'guts-team', autocomplete: 'off', inputmode: 'numeric', maxlength: 3, placeholder: '07' });
  const setInput = h('input', { class: 'input id-input id-input-sm', id: 'guts-set', autocomplete: 'off', inputmode: 'numeric', maxlength: 2, placeholder: '1' });
  const whoEl = h('div', { class: 'who' });
  const setBtns = h('div', { class: 'set-buttons', role: 'group', 'aria-label': 'Set' });
  const lockEl = h('div', { class: 'note note-warn', hidden: true, role: 'status' });
  const changedEl = h('div', { class: 'note note-warn', hidden: true, role: 'status' });
  const draftEl = h('div', { class: 'note', hidden: true });
  const setHead = h('div', { class: 'set-head' });
  const grid = h('div', { class: 'answer-grid answer-grid-4' });
  let boxes = [];
  const scoreEl = h('div', { class: 'score-line' });
  const msgEl = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const saveBtn = h('button', { class: 'btn btn-primary btn-lg', type: 'button', onClick: () => save() }, 'Save set');
  const clearBtn = h('button', { class: 'btn', type: 'button', onClick: () => clearForm() }, 'Clear');
  const delBtn = h('button', { class: 'btn btn-quiet text-danger', type: 'button', hidden: true, onClick: () => del() }, 'Delete saved set');
  const clockEl = h('div', { class: 'side-clock' });
  const overviewEl = h('div', { class: 'guts-overview' });

  const el = h('div', { class: 'entry' },
    h('section', { class: 'entry-main card' },
      h('div', { class: 'entry-head' },
        h('label', { class: 'field id-field', htmlFor: 'guts-team' }, h('span', null, 'Team'), teamInput),
        h('label', { class: 'field id-field', htmlFor: 'guts-set' }, h('span', null, 'Set'), setInput),
        whoEl),
      setBtns,
      draftEl, lockEl, changedEl,
      setHead,
      grid,
      scoreEl,
      msgEl,
      h('div', { class: 'row gap entry-actions' }, saveBtn, clearBtn, h('span', { class: 'grow' }), delBtn),
      h('p', { class: 'muted small' }, 'Type the team number and press Enter, then the set number. Enter moves through the answers.')),
    h('aside', { class: 'entry-side' },
      h('section', { class: 'card' }, h('h2', null, 'Guts clock'), clockEl),
      h('section', { class: 'card' }, h('h2', null, 'Sets entered'), overviewEl)));

  const answers = () => boxes.map((b) => b.input.value.trim());
  const dirty = () => (team && setNo && !sameAnswers(answers(), baseline, s.guts_per_set)
    ? `The answers typed for team ${team}, set ${setNo} are not saved.` : null);

  function buildGrid() {
    boxes = Array.from({ length: s.guts_per_set }, () => answerBox('', ''));
    fill(grid, boxes.map((b) => b.wrap));
    boxes.forEach((b) => b.input.addEventListener('input', () => {
      paint();
      if (team && setNo) draft.save({ team, setNo, answers: answers() });
      msgEl.hidden = true;
    }));
    enterMovesOn(boxes.map((b) => b.input), () => saveBtn.focus());
    labelBoxes();
  }

  function labelBoxes() {
    boxes.forEach((b, i) => {
      const p = setNo ? gutsProblemNumber(setNo, i, s) : null;
      b.wrap.querySelector('.ans-n').textContent = p ? String(p) : '';
      b.input.setAttribute('aria-label', p ? `Problem ${p}` : `Answer ${i + 1}`);
      b.input.disabled = !setNo;
    });
  }

  function paint() {
    const key = store.key().guts;
    if (!setNo) {
      boxes.forEach((b) => paintBox(b, '', null));
      fill(setHead);
      fill(scoreEl);
      return;
    }
    boxes.forEach((b, i) => paintBox(b, b.input.value, key[gutsProblemNumber(setNo, i, s) - 1]));
    const r = gradeGutsSet(answers(), setNo, key, s);
    fill(setHead, h('h2', null, `Set ${setNo}`), h('span', { class: 'muted' }, ` · ${plural(s.guts_points[setNo - 1], 'point')} each`));
    if (!scoreEl.querySelector('.score-n')) {
      fill(scoreEl, h('strong', null, h('span', { class: 'score-c' }), ' right · ', h('span', { class: 'score-n' }), ' points'));
    }
    countTo(scoreEl.querySelector('.score-c'), r.correct, { duration: 300 });
    countTo(scoreEl.querySelector('.score-n'), r.points, { duration: 380 });
  }

  function setBoxes(vals) {
    boxes.forEach((b, i) => (b.input.value = vals[i] ?? ''));
    paint();
  }

  function renderSetButtons() {
    const done = new Set(team ? store.data.gutsSets.filter((g) => g.team === team).map((g) => g.set_no) : []);
    fill(setBtns, Array.from({ length: s.guts_sets }, (_, i) => {
      const k = i + 1;
      return h('button', {
        class: `set-btn${k === setNo ? ' set-btn-on' : ''}${done.has(k) ? ' set-btn-done' : ''}`, type: 'button', disabled: !team,
        'aria-pressed': String(k === setNo), onClick: () => chooseSet(k, true),
      }, `Set ${k}`, done.has(k) ? h('span', { class: 'set-check' }, ' ✓') : null);
    }));
  }

  function renderWho() {
    if (!team) {
      fill(whoEl, h('span', { class: 'muted' }, 'Type the team number from the answer sheet.'));
      delBtn.hidden = true;
      return;
    }
    const d = store.data;
    const tm = d.teams.find((t) => t.team === team);
    const g = setNo && d.gutsSets.find((x) => x.team === team && x.set_no === setNo);
    fill(whoEl,
      h('div', { class: 'who-name' }, tm ? tm.name || `Team ${team}` : d.teams.length ? 'Not on the team list' : 'No team list yet',
        tm?.dq ? h('span', { class: 'tag tag-danger' }, 'DQ') : null),
      h('div', { class: 'muted' }, `Team ${team}`),
      g ? h('div', { class: 'who-saved' }, `Set ${setNo} saved by ${g.entered_by || 'someone'} at ${fmtTime(g.updated_at)}. Saving again replaces it.`)
        : setNo ? h('div', { class: 'who-new' }, `Set ${setNo} not entered yet.`) : null,
      !tm && d.teams.length ? h('div', { class: 'text-danger' }, 'Check the number. An admin can add a missing team under Admin → Teams.') : null);
    delBtn.hidden = !g;
  }

  function renderLock() {
    if (locked && team && setNo) {
      lockEl.hidden = false;
      lockEl.textContent = `${locked} has team ${team}, set ${setNo} open right now. If they have walked away it frees up within two minutes.`;
    } else lockEl.hidden = true;
    saveBtn.disabled = Boolean(locked) || saving || !setNo;
  }

  async function confirmSwitch() {
    const warn = dirty();
    return !warn || confirmBox({ title: 'Switch sets?', body: `${warn} Switch anyway and lose them?`, ok: 'Switch', danger: true });
  }

  async function chooseTeam(t) {
    if (t === team) return true;
    if (!(await confirmSwitch())) {
      teamInput.value = team || '';
      return false;
    }
    await lock.release();
    team = t;
    setNo = null;
    locked = null;
    setInput.value = '';
    baseline = padAnswers([], s.guts_per_set);
    setBoxes(baseline);
    labelBoxes();
    paint();
    renderWho();
    renderSetButtons();
    renderLock();
    renderOverview();
    return true;
  }

  async function chooseSet(k, focus, preset) {
    if (!team) return;
    if (k !== setNo && !(await confirmSwitch())) {
      setInput.value = setNo || '';
      return;
    }
    if (k === setNo && !preset) {
      if (focus) boxes[0]?.input.focus();
      return;
    }
    await lock.release();
    setNo = k;
    locked = null;
    setInput.value = String(k);
    changedEl.hidden = true;
    msgEl.hidden = true;
    const g = store.data.gutsSets.find((x) => x.team === team && x.set_no === k);
    baseline = padAnswers(g?.answers, s.guts_per_set);
    loadedAt = g?.updated_at || null;
    labelBoxes();
    setBoxes(preset || baseline);
    if (!preset) draft.clear();
    renderWho();
    renderSetButtons();
    renderLock();
    if (focus) boxes[0]?.input.focus();
    const ref = `${team}:${k}`;
    const myTeam = team;
    const who = await lock.acquire(ref);
    if (team !== myTeam || setNo !== k) return;
    locked = who;
    renderLock();
  }

  teamInput.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const t = normTeam(teamInput.value);
    if (!t) {
      msgEl.textContent = 'Type a team number, like 07.';
      msgEl.hidden = false;
      return;
    }
    teamInput.value = t;
    if (await chooseTeam(t)) setInput.focus();
  });
  teamInput.addEventListener('change', () => {
    const t = normTeam(teamInput.value);
    if (t) {
      teamInput.value = t;
      chooseTeam(t);
    }
  });
  teamInput.addEventListener('input', () => {
    const t = normTeam(teamInput.value);
    if (team && t !== team && !dirty()) {
      // Typing a new number: forget the old team until Enter.
      lock.release();
      team = null;
      setNo = null;
      setInput.value = '';
      setBoxes(padAnswers([], s.guts_per_set));
      labelBoxes();
      paint();
      renderWho();
      renderSetButtons();
      renderLock();
    }
  });
  setInput.addEventListener('input', () => {
    const k = Number(setInput.value);
    if (Number.isInteger(k) && k >= 1 && k <= s.guts_sets && String(k) === setInput.value.trim()) chooseSet(k, false);
  });
  setInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const k = Number(setInput.value);
    if (!team) {
      teamInput.focus();
      return;
    }
    if (Number.isInteger(k) && k >= 1 && k <= s.guts_sets) chooseSet(k, true);
    else {
      msgEl.textContent = `Sets are 1 to ${s.guts_sets}.`;
      msgEl.hidden = false;
    }
  });

  async function save() {
    if (saving) return;
    const show = (t) => {
      msgEl.textContent = t;
      msgEl.hidden = false;
    };
    if (!team) {
      teamInput.focus();
      return show('Type the team number first.');
    }
    if (!setNo) {
      setInput.focus();
      return show('Pick the set.');
    }
    if (locked) return show(`${locked} has this set open. Wait for them to finish.`);
    const d = store.data;
    const tm = d.teams.find((t) => t.team === team);
    if (!tm && d.teams.length) return show(`Team ${team} is not on the team list. Check the number.`);
    const vals = answers();
    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    const [t, k] = [team, setNo];
    try {
      await store.saveGuts(t, k, vals);
    } catch (e) {
      show(`Not saved. ${e.message}`);
      return;
    } finally {
      saving = false;
      saveBtn.textContent = 'Save set';
      renderLock();
    }
    flashDone(saveBtn, 'Saved');
    const r = gradeGutsSet(vals, k, store.key().guts, s);
    toast(`Saved team ${t}, set ${k}: ${r.correct} right, ${plural(r.points, 'point')}`);
    draft.clear();
    baseline = vals;
    await finish();
  }

  async function finish() {
    await lock.release();
    team = null;
    setNo = null;
    locked = null;
    teamInput.value = '';
    setInput.value = '';
    baseline = padAnswers([], s.guts_per_set);
    setBoxes(baseline);
    labelBoxes();
    changedEl.hidden = true;
    msgEl.hidden = true;
    paint();
    renderWho();
    renderSetButtons();
    renderLock();
    renderOverview();
    teamInput.focus();
  }

  async function clearForm() {
    const warn = dirty();
    if (warn && !(await confirmBox({ title: 'Clear this set?', body: `${warn} Clear them?`, ok: 'Clear', danger: true }))) return;
    draft.clear();
    baseline = answers();
    await finish();
  }

  async function del() {
    if (!team || !setNo) return;
    if (!(await confirmBox({ title: `Delete team ${team}, set ${setNo}?`, body: 'Its points come off the results.', ok: 'Delete set', danger: true }))) return;
    try {
      await store.deleteGuts(team, setNo);
      toast(`Deleted team ${team}, set ${setNo}.`);
      draft.clear();
      baseline = answers();
      await finish();
    } catch (e) {
      msgEl.textContent = `Not deleted. ${e.message}`;
      msgEl.hidden = false;
    }
  }

  function renderClock() {
    const c = store.data.clocks.guts;
    const now = store.serverNow();
    const sum = clockSummary(c, now);
    const frozen = gutsShouldFreeze(c, s, now);
    if (!clockEl.firstChild) fill(clockEl, h('div', { class: 'big-clock', role: 'timer' }), h('p', { class: 'muted small' }));
    const big = clockEl.firstChild;
    big.className = `big-clock phase-${sum.phase}`;
    rollText(big, sum.text);
    const note = frozen
      ? 'The public board is frozen. Keep entering: the results page stays live.'
      : `The public board freezes ${s.freeze_minutes} minutes before the end.`;
    if (clockEl.lastChild.textContent !== note) clockEl.lastChild.textContent = note;
  }

  function renderOverview() {
    const d = store.data;
    const teams = [...d.teams].sort((a, b) => teamSort(a.team, b.team));
    if (!teams.length) {
      fill(overviewEl, h('p', { class: 'muted' }, 'No team list yet.'));
      return;
    }
    const have = new Set(d.gutsSets.map((g) => `${g.team}:${g.set_no}`));
    const total = teams.length * s.guts_sets;
    fill(overviewEl,
      h('p', { class: 'muted small' }, `${have.size} of ${total} sets. Click a square to open it.`),
      h('div', { class: 'set-matrix' }, teams.map((t) => h('div', { class: `set-row${t.team === team ? ' set-row-on' : ''}` },
        h('span', { class: 'set-row-n' }, t.team),
        Array.from({ length: s.guts_sets }, (_, i) => h('button', {
          type: 'button', class: `sq${have.has(`${t.team}:${i + 1}`) ? ' sq-done' : ''}`,
          title: `Team ${t.team}, set ${i + 1}`, 'aria-label': `Team ${t.team}, set ${i + 1}${have.has(`${t.team}:${i + 1}`) ? ', entered' : ''}`,
          onClick: async () => {
            teamInput.value = t.team;
            if (await chooseTeam(t.team)) chooseSet(i + 1, true);
          },
        }))))));
  }

  function offerDraft() {
    const dr = draft.read();
    if (!dr || !normTeam(dr.team) || !dr.setNo || dr.answers.every((v) => !v)) return;
    const saved = store.data.gutsSets.find((g) => g.team === dr.team && g.set_no === dr.setNo);
    if (saved && sameAnswers(saved.answers, dr.answers, s.guts_per_set)) {
      draft.clear();
      return;
    }
    fill(draftEl,
      `Answers typed for team ${dr.team}, set ${dr.setNo} were never saved. `,
      h('button', { class: 'btn btn-sm', type: 'button', onClick: async () => {
        draftEl.hidden = true;
        teamInput.value = dr.team;
        await chooseTeam(dr.team);
        chooseSet(dr.setNo, true, padAnswers(dr.answers, s.guts_per_set));
      } }, 'Bring them back'),
      ' ',
      h('button', { class: 'btn btn-sm btn-quiet', type: 'button', onClick: () => { draftEl.hidden = true; draft.clear(); } }, 'Throw away'));
    draftEl.hidden = false;
  }

  buildGrid();
  paint();
  renderWho();
  renderSetButtons();
  renderLock();
  renderClock();
  renderOverview();
  offerDraft();

  return {
    el,
    dirty,
    focus: () => teamInput.focus(),
    update(tableName) {
      if (tableName === 'settings' || tableName === '*') {
        const next = store.settings();
        const shapeChanged = next.guts_per_set !== s.guts_per_set || next.guts_sets !== s.guts_sets;
        if (!shapeChanged || !dirty()) {
          s = next;
          if (shapeChanged) {
            baseline = padAnswers(baseline, s.guts_per_set);
            buildGrid();
            renderSetButtons();
          }
        }
      }
      if (['answer_key', 'settings', '*'].includes(tableName)) paint();
      if (['guts_sets', '*'].includes(tableName) && team && setNo) {
        const g = store.data.gutsSets.find((x) => x.team === team && x.set_no === setNo);
        const at = g?.updated_at || null;
        if (at !== loadedAt && !saving) {
          if (!dirty()) {
            baseline = padAnswers(g?.answers, s.guts_per_set);
            setBoxes(baseline);
          } else {
            changedEl.hidden = false;
            changedEl.textContent = g
              ? `${g.entered_by || 'Someone'} just saved this set too. Check the paper: saving yours replaces theirs.`
              : 'Someone just deleted this saved set.';
          }
          loadedAt = at;
        }
      }
      if (['guts_sets', 'teams', '*'].includes(tableName)) {
        renderWho();
        renderSetButtons();
        renderOverview();
      }
      if (['clocks', 'settings', '*'].includes(tableName)) renderClock();
    },
    tick() {
      if (Date.now() - lastTick > 1000) {
        lastTick = Date.now();
        renderClock();
      }
      if (locked && team && setNo && Date.now() - lastRetry > LOCK_RETRY_MS) {
        lastRetry = Date.now();
        const [t, k] = [team, setNo];
        lock.acquire(`${t}:${k}`).then((who) => {
          if (team === t && setNo === k) {
            locked = who;
            renderLock();
          }
        });
      }
    },
    destroy() {
      lock.release();
    },
  };
}
