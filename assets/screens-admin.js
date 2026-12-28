// Admin pages: answer key, teams and students, clocks and boards, settings,
// and accounts.

import { h, fill, toast, confirmBox, showBox, copyText, makePassword, fmtNum, plural, ago } from './ui.js?v=2026.12.28.1';
import {
  keyIsSet, normTeam, parseStudentId, parseRoster, parseTeamList, compactTeamList, teamSort, gutsProblemNumber, clockElapsed, clockSummary,
  formatClock, gutsShouldFreeze, loginFor, parseEstimate, MEMBER_LETTERS,
} from './screens-common.js?v=2026.12.28.1';
import { shake, flashDone, rollText } from './motion.js?v=2026.12.28.1';

const ROLE_LABEL = { admin: 'Admin', grader: 'Grader', volunteer: 'Parent volunteer' };

function boardUrl(page, demoSuffix) {
  return new URL(`${page}${demoSuffix}`, location.href.split('#')[0]).href;
}

// ===========================================================================
// Answer key
// ===========================================================================

export function keyScreen({ store }) {
  const sections = [];
  const el = h('div', { class: 'admin-key' },
    h('p', { class: 'muted' },
      'Type each answer as students would write it. Capitals, spaces, $ signs, a leading + and extra zeros (007, 2.50) are ignored. ',
      'To accept more than one form, separate them with |, for example ', h('code', null, '3/4|0.75'), '. Changing the key regrades every sheet at once.'));
  const body = h('div');
  el.appendChild(body);

  function build() {
    const s = store.settings();
    const defs = [
      { round: 'individual', title: 'Individual', count: s.individual_problems },
      { round: 'tiebreaker', title: 'Tiebreaker', count: 1, single: true },
      { round: 'guts', title: 'Guts', count: s.guts_sets * s.guts_per_set, groups: s.guts_sets, per: s.guts_per_set, points: s.guts_points },
      { round: 'mystery', title: 'Mystery Dive', count: s.md_problems },
    ];
    sections.length = 0;
    fill(body, defs.map((def) => section(def)));
  }

  function section(def) {
    const saved = store.key()[def.round];
    const inputs = Array.from({ length: def.count }, (_, i) => {
      const inp = h('input', { class: 'input key-input', autocomplete: 'off', spellcheck: 'false', maxlength: 200, 'aria-label': def.single ? `${def.title} answer` : `${def.title} problem ${i + 1}` });
      inp.value = saved[i] ?? '';
      inp.dataset.orig = inp.value;
      inp.addEventListener('input', refresh);
      return inp;
    });
    const status = h('span', { class: 'muted' });
    const saveLabel = def.single ? `Save ${def.title.toLowerCase()} answer` : `Save ${def.title} key`;
    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button', disabled: true }, saveLabel);
    const paste = h('textarea', { class: 'input', rows: 6, placeholder: 'One answer per line, problem 1 first' });
    const cell = (i) => h('label', { class: 'key-cell' }, h('span', { class: 'ans-n' }, String(i + 1)), inputs[i]);
    let grid;
    if (def.single) {
      grid = h('div', null,
        h('p', { class: 'muted' }, 'The number students estimate at the end of the Individual sheet. Among equal Individual scores, the closest estimate places higher, whether it is over or under.'),
        h('div', { class: 'key-grid' }, h('div', { class: 'key-cell' }, inputs[0])));
    } else if (def.groups) {
      grid = h('div', { class: 'key-groups' }, Array.from({ length: def.groups }, (_, g) => h('div', { class: 'key-group' },
        h('div', { class: 'key-group-head' }, `Set ${g + 1} · ${plural(def.points[g], 'point')} each`),
        h('div', { class: 'key-grid' }, Array.from({ length: def.per }, (_, j) => cell(gutsProblemNumber(g + 1, j, { guts_per_set: def.per, guts_sets: def.groups }) - 1))))));
    } else {
      grid = h('div', { class: 'key-grid' }, inputs.map((_, i) => cell(i)));
    }
    function refresh() {
      const changed = inputs.filter((x) => x.value.trim() !== x.dataset.orig.trim());
      inputs.forEach((x) => x.classList.toggle('changed', x.value.trim() !== x.dataset.orig.trim()));
      const missing = inputs.filter((x) => !keyIsSet(x.value)).length;
      const notNumber = Boolean(def.single) && !missing && parseEstimate(inputs[0].value) === null;
      status.classList.toggle('text-danger', notNumber);
      if (notNumber) status.textContent = 'This has to be one number';
      else if (def.single) status.textContent = `${missing ? 'Not filled in' : 'Filled in'}${changed.length ? ' · unsaved' : ''}`;
      else status.textContent = `${missing ? `${missing} of ${def.count} not filled in` : `All ${def.count} filled in`}${changed.length ? ` · ${changed.length} unsaved` : ''}`;
      saveBtn.disabled = !changed.length || notNumber;
    }
    saveBtn.addEventListener('click', async () => {
      const rows = inputs.map((x, i) => ({ x, i })).filter(({ x }) => x.value.trim() !== x.dataset.orig.trim())
        .map(({ x, i }) => ({ round: def.round, problem: i + 1, answer: x.value.trim() || null }));
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving…';
      try {
        await store.saveKey(rows);
        inputs.forEach((x) => (x.dataset.orig = x.value.trim()));
        toast(def.single ? 'Saved the tiebreaker answer.' : `Saved ${plural(rows.length, 'answer')} in the ${def.title} key.`);
      } catch (e) {
        toast(`Not saved. ${e.message}`, 'error');
      } finally {
        saveBtn.textContent = saveLabel;
        refresh();
      }
    });
    const fillFromPaste = () => {
      const lines = paste.value.split(/\r?\n/).map((l) => l.replace(/^\s*\d+[.)]\s+/, '').trim());
      while (lines.length && !lines[lines.length - 1]) lines.pop();
      lines.slice(0, def.count).forEach((l, i) => (inputs[i].value = l));
      refresh();
      toast(`Filled ${Math.min(lines.length, def.count)} boxes. Check them, then save.`, 'info');
    };
    refresh();
    const api = {
      round: def.round,
      dirty: () => inputs.some((x) => x.value.trim() !== x.dataset.orig.trim()),
      sync() {
        const now = store.key()[def.round];
        inputs.forEach((x, i) => {
          const v = now[i] ?? '';
          if (x.value.trim() === x.dataset.orig.trim()) x.value = v;
          x.dataset.orig = v;
        });
        refresh();
      },
    };
    sections.push(api);
    return h('section', { class: 'card' },
      h('div', { class: 'row between wrap' }, h('h2', null, def.title), status),
      grid,
      def.single ? null : h('details', { class: 'paste' }, h('summary', null, 'Paste a list instead'), paste,
        h('button', { class: 'btn', type: 'button', onClick: fillFromPaste }, 'Fill the boxes')),
      h('div', { class: 'row gap' }, saveBtn));
  }

  let shape = '';
  const shapeOf = () => {
    const s = store.settings();
    return [s.individual_problems, s.guts_sets, s.guts_per_set, s.md_problems, s.guts_points.join(',')].join('/');
  };
  shape = shapeOf();
  build();

  return {
    el,
    dirty: () => (sections.some((x) => x.dirty()) ? 'Some answer key changes are not saved.' : null),
    update(table) {
      if ((table === 'settings' || table === '*') && shapeOf() !== shape && !sections.some((x) => x.dirty())) {
        shape = shapeOf();
        build();
        return;
      }
      if (table === 'answer_key' || table === '*') sections.forEach((x) => x.sync());
    },
  };
}

// ===========================================================================
// Teams and students
// ===========================================================================

export function teamsScreen({ store }) {
  let filter = '';
  let preview = null;

  const pasteBox = h('textarea', { class: 'input', rows: 6, placeholder: 'Paste the Staff CSV export from the registration site, or lines like\n07, Kelp Forest\n07A, Jane Doe' });
  const fileInput = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv,text/plain' });
  const previewEl = h('div', { class: 'import-preview' });
  const countsEl = h('p', { class: 'muted' });
  const listEl = h('div', { class: 'team-list' });
  const filterInput = h('input', { class: 'input list-filter', placeholder: 'Find a team or student', 'aria-label': 'Filter teams' });

  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    pasteBox.value = await f.text();
    makePreview();
  });

  function makePreview() {
    const r = parseRoster(pasteBox.value);
    preview = r;
    if (!r.teams.length && !r.students.length) {
      fill(previewEl, h('p', { class: 'form-error' }, 'Nothing to import found. Paste the CSV with its header row, or lines like "07A, Jane Doe".'));
      return;
    }
    const d = store.data;
    const newTeams = r.teams.filter((t) => !d.teams.some((x) => x.team === t.team)).length;
    const newStudents = r.students.filter((s) => !d.students.some((x) => x.id === s.id)).length;
    fill(previewEl,
      h('div', { class: 'note' },
        h('strong', null, `${plural(r.teams.length, 'team')} and ${plural(r.students.length, 'student')} found. `),
        `${newTeams} new teams, ${newStudents} new students; the rest update names only.`,
        r.left.online || r.left.cancelled ? h('div', null, `Left out: ${plural(r.left.online, 'online row')}, ${plural(r.left.cancelled, 'cancelled row')}.`) : null,
        r.skipped.length ? h('div', { class: 'text-danger' }, `Skipped ${plural(r.skipped.length, 'line')}: `,
          r.skipped.slice(0, 8).map((x) => `line ${x.line} (${x.reason})`).join('; '), r.skipped.length > 8 ? '…' : '') : null),
      h('button', { class: 'btn btn-primary', type: 'button', onClick: doImport }, 'Add to the list'));
  }

  async function doImport() {
    if (!preview) return;
    const d = store.data;
    // An import never blanks a name that is already there.
    const teams = preview.teams.map((t) => ({ team: t.team, name: t.name || d.teams.find((x) => x.team === t.team)?.name || '' }));
    const students = preview.students.map((s) => ({ id: s.id, team: s.team, name: s.name || d.students.find((x) => x.id === s.id)?.name || '' }));
    const missingTeams = [...new Set(students.map((s) => s.team))].filter((t) => !teams.some((x) => x.team === t) && !d.teams.some((x) => x.team === t))
      .map((t) => ({ team: t, name: '' }));
    try {
      await store.upsertTeams([...teams, ...missingTeams]);
      for (let i = 0; i < students.length; i += 500) await store.upsertStudents(students.slice(i, i + 500));
      toast(`Imported ${plural(teams.length + missingTeams.length, 'team')} and ${plural(students.length, 'student')}.`);
      pasteBox.value = '';
      fileInput.value = '';
      preview = null;
      fill(previewEl);
    } catch (e) {
      toast(`Import stopped. ${e.message}`, 'error');
    }
  }

  // ---- team numbers -------------------------------------------------------------
  // The in-person team numbers skip around (online teams share the numbering),
  // so the admin types the actual numbers: "2, 7, 11, 15-18".
  const numsInput = h('textarea', {
    class: 'input team-nums', rows: 2, spellcheck: 'false', autocomplete: 'off',
    placeholder: '2, 7, 11, 15-18, 23', 'aria-label': 'Team numbers',
  });
  const numsNote = h('p', { class: 'nums-note small' });
  const numsBtn = h('button', { class: 'btn btn-primary', type: 'button', onClick: () => saveNumbers() }, 'Save list');
  let numsEdited = false;
  numsInput.addEventListener('input', () => {
    numsEdited = true;
    previewNumbers();
  });
  numsInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      saveNumbers();
    }
  });

  const hasWork = (d, t) => d.sheets.some((x) => x.team === t) || d.gutsSets.some((x) => x.team === t) ||
    d.events.some((x) => !x.undone && (x.team === t || x.target === t));

  function planNumbers() {
    const d = store.data;
    const { teams, bad } = parseTeamList(numsInput.value);
    const want = new Set(teams);
    const have = new Set(d.teams.map((t) => t.team));
    const add = teams.filter((t) => !have.has(t));
    const extra = d.teams.map((t) => t.team).filter((t) => !want.has(t)).sort(teamSort);
    const drop = extra.filter((t) => !hasWork(d, t));
    const keep = extra.filter((t) => hasWork(d, t));
    return { teams, bad, add, drop, keep };
  }

  function previewNumbers() {
    const p = planNumbers();
    const changes = p.add.length + p.drop.length;
    numsBtn.disabled = !changes || p.bad.length > 0 || !p.teams.length;
    const bits = [];
    if (p.bad.length) {
      bits.push(h('span', { class: 'text-danger' },
        `Not team numbers: ${p.bad.slice(0, 6).join(', ')}${p.bad.length > 6 ? '…' : ''}. `));
    }
    if (!p.teams.length) {
      bits.push(store.data.teams.length
        ? 'Type at least one number. To empty the list, use "Start the list over" at the bottom.'
        : 'Separate the numbers with commas or spaces. Use a dash for a run of numbers, like 15-18.');
    } else if (!changes) {
      bits.push(`The list has these ${plural(store.data.teams.length, 'team')}.`);
    } else {
      bits.push(h('strong', null, plural(p.teams.length + p.keep.length, 'team')),
        p.add.length ? ` · ${p.add.length} to add` : '',
        p.drop.length ? ` · ${p.drop.length} to take off (${compactTeamList(p.drop)})` : '',
        p.keep.length ? ` · keeps ${compactTeamList(p.keep)}, which ${p.keep.length === 1 ? 'has' : 'have'} papers entered` : '');
    }
    fill(numsNote, ...bits);
  }

  function renderNumbers() {
    if (!numsEdited && document.activeElement !== numsInput) {
      numsInput.value = compactTeamList(store.data.teams.map((t) => t.team));
    }
    previewNumbers();
  }

  async function saveNumbers() {
    const p = planNumbers();
    if (p.bad.length) {
      shake(numsInput);
      return toast(`Fix these first: ${p.bad.slice(0, 6).join(', ')}. Team numbers are 1 to 999.`, 'error');
    }
    if (!p.teams.length) return;
    if (!p.add.length && !p.drop.length) return toast('The list already has these teams.', 'info');
    const d = store.data;
    const dropStudents = d.students.filter((x) => p.drop.includes(x.team)).length;
    const lines = [
      p.add.length ? `Adds ${plural(p.add.length, 'team')}: ${compactTeamList(p.add)}.` : null,
      p.drop.length ? `Takes off ${plural(p.drop.length, 'team')} that ${p.drop.length === 1 ? 'is' : 'are'} not in the box and ${p.drop.length === 1 ? 'has' : 'have'} nothing entered: ${compactTeamList(p.drop)}${dropStudents ? `, with ${plural(dropStudents, 'student name')} under them` : ''}.` : null,
      p.keep.length ? `Keeps ${compactTeamList(p.keep)}, which ${p.keep.length === 1 ? 'has' : 'have'} papers entered.` : null,
      'Team names already typed in stay.',
    ].filter(Boolean);
    const ok = await confirmBox({
      title: `Save the list of ${plural(p.teams.length + p.keep.length, 'team')}?`,
      body: lines.join(' '), ok: 'Save list', danger: p.drop.length > 0,
    });
    if (!ok) return;
    numsBtn.disabled = true;
    try {
      if (p.add.length) await store.upsertTeams(p.add.map((team) => ({ team, name: '' })));
      for (const t of p.drop) await store.deleteTeam(t);
      numsEdited = false;
      flashDone(numsBtn, 'Saved');
      toast(`The list has ${plural(store.data.teams.length, 'team')}.`);
    } catch (e) {
      toast(`Stopped part way. ${e.message}`, 'error');
    } finally {
      renderNumbers();
    }
  }

  const addTeamNum = h('input', { class: 'input input-sm', placeholder: '07', maxlength: 3, inputmode: 'numeric', 'aria-label': 'New team number' });
  const addTeamName = h('input', { class: 'input', placeholder: 'Team name', 'aria-label': 'New team name' });
  const addStuId = h('input', { class: 'input input-sm', placeholder: '07A', maxlength: 4, 'aria-label': 'New student ID' });
  const addStuName = h('input', { class: 'input', placeholder: 'Student name', 'aria-label': 'New student name' });

  async function addTeam() {
    const t = normTeam(addTeamNum.value);
    if (!t) return toast('Team numbers are 1 to 3 digits.', 'error');
    try {
      await store.upsertTeams([{ team: t, name: addTeamName.value.trim() }]);
      toast(`Saved team ${t}.`);
      addTeamNum.value = '';
      addTeamName.value = '';
      addTeamNum.focus();
    } catch (e) {
      toast(e.message, 'error');
    }
  }
  async function addStudent() {
    const p = parseStudentId(addStuId.value);
    if (!p) return toast('Student IDs are a team number and A to D, like 07A.', 'error');
    try {
      if (!store.data.teams.some((t) => t.team === p.team)) await store.upsertTeams([{ team: p.team, name: '' }]);
      await store.upsertStudents([{ id: p.id, team: p.team, name: addStuName.value.trim() }]);
      toast(`Saved ${p.id}.`);
      addStuId.value = '';
      addStuName.value = '';
      addStuId.focus();
    } catch (e) {
      toast(e.message, 'error');
    }
  }
  for (const [inp, fn] of [[addTeamName, addTeam], [addTeamNum, addTeam], [addStuName, addStudent], [addStuId, addStudent]]) {
    inp.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), fn()));
  }

  filterInput.addEventListener('input', () => {
    filter = filterInput.value.trim().toLowerCase();
    renderList();
  });

  // Edits save when you leave the box.
  const saveOnChange = (inp, fn) => inp.addEventListener('change', async () => {
    try {
      await fn();
      inp.classList.add('saved-flash');
      setTimeout(() => inp.classList.remove('saved-flash'), 900);
    } catch (e) {
      toast(`Not saved. ${e.message}`, 'error');
    }
  });

  function teamRow(t, members) {
    const name = h('input', { class: 'input', value: t.name, 'aria-label': `Team ${t.team} name` });
    saveOnChange(name, () => store.upsertTeams([{ team: t.team, name: name.value.trim() }]));
    const dq = h('input', { type: 'checkbox', checked: t.dq, 'aria-label': `Disqualify team ${t.team}` });
    const reason = h('input', { class: 'input input-sm', value: t.dq_reason || '', placeholder: 'Reason', hidden: !t.dq, 'aria-label': 'Reason' });
    dq.addEventListener('change', async () => {
      try {
        await store.upsertTeams([{ team: t.team, dq: dq.checked, dq_reason: dq.checked ? reason.value.trim() : '' }]);
        toast(dq.checked ? `Team ${t.team} is disqualified. It is listed last in the results and left off the boards.` : `Team ${t.team} is back in.`);
      } catch (e) {
        dq.checked = !dq.checked;
        toast(e.message, 'error');
      }
    });
    saveOnChange(reason, () => store.upsertTeams([{ team: t.team, dq_reason: reason.value.trim() }]));
    const del = async () => {
      const d = store.data;
      const work = d.sheets.filter((x) => x.team === t.team).length + d.gutsSets.filter((x) => x.team === t.team).length;
      const ok = await confirmBox({
        title: `Remove team ${t.team}?`,
        body: `Removes the team and its ${plural(members.length, 'student')} from the list.${work ? ` Its ${plural(work, 'entered paper')} stay saved and show up again if the team is added back.` : ''}`,
        ok: 'Remove', danger: true,
      });
      if (!ok) return;
      try {
        await store.deleteTeam(t.team);
        toast(`Removed team ${t.team}.`);
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    const memberEls = MEMBER_LETTERS.map((L) => {
      const st = members.find((m) => m.id === t.team + L);
      if (!st) {
        const inp = h('input', { class: 'input', placeholder: `${t.team}${L} name`, 'aria-label': `Add ${t.team}${L}` });
        saveOnChange(inp, async () => {
          if (inp.value.trim()) await store.upsertStudents([{ id: t.team + L, team: t.team, name: inp.value.trim() }]);
        });
        return h('div', { class: 'member member-empty' }, h('span', { class: 'member-id' }, t.team + L), inp);
      }
      const inp = h('input', { class: 'input', value: st.name, 'aria-label': `${st.id} name` });
      saveOnChange(inp, () => store.upsertStudents([{ id: st.id, team: st.team, name: inp.value.trim() }]));
      const sdq = h('input', { type: 'checkbox', checked: st.dq, title: 'Disqualified', 'aria-label': `Disqualify ${st.id}` });
      sdq.addEventListener('change', async () => {
        try {
          await store.upsertStudents([{ id: st.id, team: st.team, dq: sdq.checked }]);
        } catch (e) {
          sdq.checked = !sdq.checked;
          toast(e.message, 'error');
        }
      });
      const x = h('button', { class: 'btn btn-sm btn-quiet', type: 'button', title: `Remove ${st.id}`, 'aria-label': `Remove ${st.id}`, onClick: async () => {
        if (!(await confirmBox({ title: `Remove ${st.id}?`, body: `${st.name || st.id} comes off the student list. A sheet already entered stays saved.`, ok: 'Remove', danger: true }))) return;
        try {
          await store.deleteStudent(st.id);
        } catch (e) {
          toast(e.message, 'error');
        }
      } }, '×');
      return h('div', { class: `member${st.dq ? ' member-dq' : ''}` }, h('span', { class: 'member-id' }, st.id), inp, h('label', { class: 'check small' }, sdq, ' DQ'), x);
    });
    return h('div', { class: `team-row${t.dq ? ' team-dq' : ''}` },
      h('div', { class: 'team-row-head' },
        h('span', { class: 'team-num' }, t.team), name,
        h('label', { class: 'check' }, dq, ' Disqualified'), reason,
        h('button', { class: 'btn btn-sm btn-quiet text-danger', type: 'button', onClick: del }, 'Remove team')),
      h('div', { class: 'members' }, memberEls));
  }

  function renderList() {
    const d = store.data;
    fill(countsEl, `${plural(d.teams.length, 'team')} · ${plural(d.students.length, 'student')}`);
    const byTeam = new Map();
    for (const s of d.students) {
      if (!byTeam.has(s.team)) byTeam.set(s.team, []);
      byTeam.get(s.team).push(s);
    }
    const teams = [...d.teams].sort((a, b) => teamSort(a.team, b.team)).filter((t) => !filter ||
      t.team.includes(filter) || t.name.toLowerCase().includes(filter) ||
      (byTeam.get(t.team) || []).some((s) => s.id.toLowerCase().includes(filter) || s.name.toLowerCase().includes(filter)));
    const orphans = d.students.filter((s) => !d.teams.some((t) => t.team === s.team));
    fill(listEl,
      teams.length ? teams.map((t) => teamRow(t, byTeam.get(t.team) || [])) : h('p', { class: 'muted' }, d.teams.length ? 'No match.' : 'No teams yet. Type the team numbers above, or import the roster.'),
      orphans.length ? h('div', { class: 'note note-warn' }, `Students whose team is not on the list: ${orphans.map((s) => s.id).join(', ')}. Add the team to see them.`) : null);
  }

  const clearRoster = async () => {
    const d = store.data;
    const ok = await confirmBox({
      title: 'Remove every team and student?',
      body: `Takes all ${plural(d.teams.length, 'team')} and ${plural(d.students.length, 'student')} off the list, to import a fresh roster. Entered papers stay saved.`,
      ok: 'Remove all', danger: true, typed: 'REMOVE',
    });
    if (!ok) return;
    try {
      await store.clearRoster();
      toast('The team and student lists are empty.');
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  const el = h('div', { class: 'admin-teams' },
    h('section', { class: 'card team-numbers' },
      h('h2', null, 'Team numbers'),
      h('p', { class: 'muted' }, 'Type the in-person team numbers. Only these teams show on the boards and in the results, and graders can only enter papers for them.'),
      numsInput,
      h('div', { class: 'nums-foot' }, numsNote, numsBtn)),
    h('section', { class: 'card' },
      h('h2', null, 'Import names'),
      h('p', { class: 'muted' }, 'Use the Staff CSV export from the registration site. Online teams and cancelled teams are left out automatically. Importing again updates names and adds new people; it never removes anyone.'),
      pasteBox,
      h('div', { class: 'row gap wrap' }, fileInput, h('button', { class: 'btn', type: 'button', onClick: makePreview }, 'Preview')),
      previewEl),
    h('section', { class: 'card' },
      h('h2', null, 'Add a team or student'),
      h('div', { class: 'add-row' }, addTeamNum, addTeamName, h('button', { class: 'btn', type: 'button', onClick: addTeam }, 'Add team')),
      h('div', { class: 'add-row' }, addStuId, addStuName, h('button', { class: 'btn', type: 'button', onClick: addStudent }, 'Add student'))),
    h('section', { class: 'card' },
      h('div', { class: 'row between wrap' }, h('h2', null, 'All teams'), filterInput),
      countsEl,
      h('p', { class: 'muted small' }, 'Changes save when you leave a box.'),
      listEl,
      h('details', { class: 'danger-zone' }, h('summary', null, 'Start the list over'),
        h('button', { class: 'btn btn-danger', type: 'button', onClick: clearRoster }, 'Remove every team and student'))));

  renderList();
  renderNumbers();
  return {
    el,
    dirty: () => (preview ? 'The import preview has not been added to the list.' : null),
    update(table) {
      if (['teams', 'sheets', 'guts_sets', 'mystery_events', '*'].includes(table)) renderNumbers();
      if (['teams', 'students', '*'].includes(table)) {
        // Do not redraw under someone's cursor.
        if (listEl.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type !== 'checkbox') {
          document.activeElement.addEventListener('blur', () => setTimeout(renderList, 0), { once: true });
        } else renderList();
      }
    },
  };
}

// ===========================================================================
// Clocks and boards
// ===========================================================================

export function clocksScreen({ store, demoSuffix }) {
  const cards = {};
  const freezeEl = h('div');
  const el = h('div', { class: 'admin-clocks' },
    h('p', { class: 'muted' }, 'The clocks run on the server, so every laptop and both boards show the same time. "+1 minute" makes the round longer; it never winds time back.'),
    h('div', { class: 'two-col' }, clockCard('guts', 'Guts'), clockCard('mystery', 'Mystery Dive')),
    h('section', { class: 'card' }, h('h2', null, 'Guts board freeze'), freezeEl),
    h('section', { class: 'card' },
      h('h2', null, 'Board links'),
      h('p', { class: 'muted' }, 'Open on the projector laptop and press F11 for full screen. No sign-in needed; they show only team numbers, names and scores.'),
      boardLink('Guts board', 'guts.html'),
      boardLink('Mystery Dive board', 'mystery.html')));

  function boardLink(label, page) {
    const url = boardUrl(page, demoSuffix);
    return h('div', { class: 'board-link' },
      h('strong', null, label),
      h('code', null, url),
      h('button', { class: 'btn btn-sm', type: 'button', onClick: async () => toast((await copyText(url)) ? 'Link copied.' : 'Could not copy. Select the link and copy it.', 'info') }, 'Copy'),
      h('a', { class: 'btn btn-sm', href: url, target: '_blank', rel: 'noopener' }, 'Open'));
  }

  function clockCard(round, title) {
    const big = h('div', { class: 'big-clock' });
    const info = h('p', { class: 'muted small' });
    const btns = h('div', { class: 'row gap wrap' });
    const len = h('input', { class: 'input input-sm', type: 'number', min: 1, max: 600, step: 1, 'aria-label': `${title} length in minutes` });
    const run = (action, value, done) => async () => {
      try {
        await store.clock(round, action, value);
        if (done) toast(done);
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    const setLen = async () => {
      const m = Number(len.value);
      if (!Number.isFinite(m) || m < 1) return toast('Type the length in minutes.', 'error');
      await run('length', Math.round(m * 60), `${title} is now ${fmtNum(m)} minutes long.`)();
    };
    len.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), setLen()));
    const reset = async () => {
      const ok = await confirmBox({
        title: `Reset the ${title} clock?`,
        body: round === 'mystery'
          ? 'Puts the clock back to the start. Mystery Dive actions keep the times they were recorded at, so only do this before the round or after clearing a rehearsal.'
          : 'Puts the clock back to the start and unfreezes the board. Entered sets are kept.',
        ok: 'Reset', danger: true,
      });
      if (ok) await run('reset', 0, `${title} clock reset.`)();
    };
    cards[round] = () => {
      const c = store.data.clocks[round];
      const now = store.serverNow();
      const sum = clockSummary(c, now);
      big.className = `big-clock phase-${sum.phase}`;
      rollText(big, sum.text);
      info.textContent = c ? `Length ${formatClock(c.duration_s)} · ${formatClock(clockElapsed(c, now))} gone` : '';
      if (document.activeElement !== len) len.value = c ? String(Math.round(c.duration_s / 6) / 10) : '';
      const phase = sum.phase;
      if (btns.dataset.phase !== phase) {
        btns.dataset.phase = phase;
        fill(btns,
          phase === 'running'
            ? h('button', { class: 'btn', type: 'button', onClick: run('pause', 0) }, 'Pause')
            : h('button', { class: 'btn btn-primary', type: 'button', disabled: phase === 'over', onClick: run('start', 0) }, phase === 'idle' ? 'Start' : 'Resume'),
          h('button', { class: 'btn', type: 'button', onClick: run('add', 60) }, '+1 minute'),
          h('button', { class: 'btn', type: 'button', onClick: run('add', -60) }, '−1 minute'),
          h('button', { class: 'btn btn-quiet text-danger', type: 'button', onClick: reset }, 'Reset'));
      }
    };
    return h('section', { class: 'card' },
      h('h2', null, title),
      big, info, btns,
      h('div', { class: 'row gap' }, h('label', { class: 'field-inline' }, 'Length ', len, ' minutes'), h('button', { class: 'btn btn-sm', type: 'button', onClick: setLen }, 'Set')));
  }

  function renderFreeze() {
    const s = store.settings();
    const frozen = gutsShouldFreeze(store.data.clocks.guts, s, store.serverNow());
    const mode = async (m, msg) => {
      try {
        await store.saveSettings({ freeze_mode: m });
        toast(msg);
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    const opt = (m, label, help) => h('label', { class: `radio-card${s.freeze_mode === m ? ' on' : ''}` },
      h('input', { type: 'radio', name: 'freeze', checked: s.freeze_mode === m, onChange: () => mode(m, `Guts board: ${label.toLowerCase()}.`) }),
      h('span', null, h('strong', null, label), h('span', { class: 'muted small' }, help)));
    fill(freezeEl,
      h('p', null, 'The board right now: ', frozen ? h('strong', null, 'frozen') : h('strong', null, 'live')),
      h('div', { class: 'radio-cards' },
        opt('auto', 'Automatic', `Freezes for the last ${s.freeze_minutes} minutes of the round.`),
        opt('frozen', 'Frozen now', 'Holds what the board shows now until you choose otherwise.'),
        opt('live', 'Revealed', 'Shows the true standings, for the awards.')),
      s.freeze_mode !== 'live'
        ? h('button', { class: 'btn btn-primary', type: 'button', onClick: async () => {
          if (await confirmBox({ title: 'Reveal the Guts standings?', body: 'The board switches to the true, final standings.', ok: 'Reveal' })) mode('live', 'Revealed.');
        } }, 'Reveal the final standings')
        : null);
  }

  const renderAll = () => {
    cards.guts();
    cards.mystery();
    renderFreeze();
  };
  renderAll();
  let lastFreeze = 0;
  return {
    el,
    update(table) {
      if (['clocks', 'settings', '*'].includes(table)) renderAll();
    },
    tick() {
      cards.guts();
      cards.mystery();
      if (Date.now() - lastFreeze > 5000) {
        lastFreeze = Date.now();
        renderFreeze();
      }
    },
  };
}

// ===========================================================================
// Settings
// ===========================================================================

const NUM_FIELDS = [
  { group: 'Individual', fields: [
    ['individual_problems', 'Problems on a sheet', { int: true, min: 1, max: 100 }],
    ['best_of', 'Members whose scores count for a team (4 is everyone)', { int: true, min: 1, max: 4 }],
  ] },
  { group: 'Guts', fields: [
    ['guts_sets', 'Sets', { int: true, min: 1, max: 20 }],
    ['guts_per_set', 'Problems in a set', { int: true, min: 1, max: 10 }],
    ['freeze_minutes', 'Freeze the board for the last … minutes', { int: true, min: 0, max: 120 }],
  ] },
  { group: 'Mystery Dive', fields: [
    ['md_problems', 'Problems', { int: true, min: 1, max: 200 }],
    ['md_start', 'Starting score', { min: 1, max: 100000 }],
    ['md_decay', 'Points lost each second', { min: 0, max: 100 }],
    ['md_rescue', 'Rescue adds', { min: 0, max: 100000 }],
    ['md_sabotage', 'Sabotage takes', { min: 0, max: 100000 }],
    ['md_nuke', 'NUKE takes', { min: 0, max: 100000 }],
    ['md_salvage', 'Salvage sets the score to', { min: 0, max: 100000 }],
  ] },
  { group: 'Team total', fields: [
    ['w_individual', 'Weight on individual', { min: 0, max: 1000 }],
    ['w_guts', 'Weight on Guts', { min: 0, max: 1000 }],
    ['w_mystery', 'Weight on Mystery Dive', { min: 0, max: 1000 }],
  ] },
];

export function settingsScreen({ store, cfg }) {
  const inputs = {};
  const pointsEl = h('div', { class: 'row gap wrap' });
  let pointInputs = [];
  const msg = h('p', { class: 'form-error', hidden: true, role: 'alert' });
  const nameInput = h('input', { class: 'input', maxlength: 80, 'aria-label': 'Contest name' });
  const saveBtn = h('button', { class: 'btn btn-primary btn-lg', type: 'button' }, 'Save settings');
  const decayHint = h('span', { class: 'muted small' });

  const form = h('div', { class: 'settings-form' },
    h('section', { class: 'card' }, h('h2', null, 'Contest'), h('label', { class: 'field' }, h('span', null, 'Name on the boards'), nameInput)),
    NUM_FIELDS.map((g) => h('section', { class: 'card' },
      h('h2', null, g.group),
      h('div', { class: 'field-grid' }, g.fields.map(([k, label, o]) => {
        const inp = h('input', { class: 'input input-sm', type: 'number', step: o.int ? 1 : 'any', min: o.min, max: o.max, 'aria-label': label });
        inputs[k] = { inp, o, label };
        inp.addEventListener('input', changed);
        return h('label', { class: 'field' }, h('span', null, label), inp, k === 'md_decay' ? decayHint : null);
      })),
      g.group === 'Guts' ? h('div', { class: 'field' }, h('span', null, 'Points for each right answer, set by set'), pointsEl) : null)),
    msg,
    h('div', { class: 'row gap' }, saveBtn));
  nameInput.addEventListener('input', changed);

  function load() {
    const s = store.settings();
    nameInput.value = s.contest_name;
    for (const [k, { inp }] of Object.entries(inputs)) inp.value = String(s[k]);
    buildPoints(s.guts_sets, s.guts_points);
    changed(true);
  }

  function buildPoints(n, pts) {
    const old = pointInputs.map((x) => x.value);
    pointInputs = Array.from({ length: n }, (_, i) => {
      const inp = h('input', { class: 'input input-xs', type: 'number', step: 'any', min: 0, 'aria-label': `Set ${i + 1} points` });
      inp.value = String(pts?.[i] ?? old[i] ?? i + 1);
      inp.addEventListener('input', changed);
      return inp;
    });
    fill(pointsEl, pointInputs.map((inp, i) => h('label', { class: 'field-inline' }, `Set ${i + 1} `, inp)));
  }

  inputs.guts_sets.inp.addEventListener('change', () => {
    const n = Number(inputs.guts_sets.inp.value);
    if (Number.isInteger(n) && n >= 1 && n <= 20) buildPoints(n, pointInputs.map((x) => Number(x.value)));
  });

  let isDirty = false;
  function changed(reset) {
    isDirty = reset !== true;
    saveBtn.disabled = !isDirty;
    const d = Number(inputs.md_decay.inp.value);
    const st = Number(inputs.md_start.inp.value);
    decayHint.textContent = d > 0 ? `${fmtNum(d * 60)} a minute; a sub left alone reaches 0 after ${formatClock(st / d)}` : 'Subs do not sink';
  }

  saveBtn.addEventListener('click', async () => {
    msg.hidden = true;
    const patch = { contest_name: nameInput.value.trim() || cfg.CONTEST_NAME };
    for (const [k, { inp, o, label }] of Object.entries(inputs)) {
      const v = Number(inp.value);
      if (inp.value.trim() === '' || !Number.isFinite(v) || v < o.min || v > o.max || (o.int && !Number.isInteger(v))) {
        msg.textContent = `${label}: use ${o.int ? 'a whole number' : 'a number'} from ${o.min} to ${o.max}.`;
        msg.hidden = false;
        inp.focus();
        return;
      }
      patch[k] = v;
    }
    const pts = pointInputs.map((x) => Number(x.value));
    if (pts.length !== patch.guts_sets || pts.some((p) => !Number.isFinite(p) || p < 0)) {
      msg.textContent = 'Give every guts set a point value.';
      msg.hidden = false;
      return;
    }
    patch.guts_points = pts;
    const before = store.settings();
    const shape = ['individual_problems', 'guts_sets', 'guts_per_set', 'md_problems'].filter((k) => before[k] !== patch[k]);
    if (shape.length && (store.data.sheets.length || store.data.gutsSets.length || store.data.events.length) &&
        !(await confirmBox({ title: 'Change the shape of a round?', body: 'Results are already entered. Changing problem or set counts now changes how they are scored.', ok: 'Save anyway', danger: true }))) return;
    saveBtn.disabled = true;
    try {
      await store.saveSettings(patch);
      toast('Settings saved. Every score uses them now.');
      load();
    } catch (e) {
      msg.textContent = `Not saved. ${e.message}`;
      msg.hidden = false;
      saveBtn.disabled = false;
    }
  });

  const practice = store.mode === 'demo'
    ? h('section', { class: 'card' },
      h('h2', null, 'Practice data'),
      h('p', { class: 'muted' }, 'Only in practice mode. Fills this browser with made-up teams, a key and some entered papers to try things on.'),
      h('div', { class: 'row gap wrap' },
        h('button', { class: 'btn', type: 'button', onClick: async () => {
          if (await confirmBox({ title: 'Load the sample contest?', body: 'Replaces the practice data in this browser.', ok: 'Load' })) {
            await store.loadDemoData();
            toast('Sample contest loaded.');
          }
        } }, 'Load a sample contest'),
        h('button', { class: 'btn', type: 'button', onClick: async () => {
          if (await confirmBox({ title: 'Empty the practice data?', body: 'Removes the practice teams, key and results from this browser.', ok: 'Empty', danger: true })) {
            await store.resetDemo();
            toast('Practice data emptied.');
          }
        } }, 'Empty it')))
    : null;

  const clear = h('section', { class: 'card danger-zone' },
    h('h2', null, 'Clear results'),
    h('p', { class: 'muted' }, 'Clear results deletes every entered sheet, guts set and Mystery Dive action, and resets both clocks. The answer key, settings, teams, students and accounts stay. Download the CSVs from Results first if you want a copy.'),
    h('button', { class: 'btn btn-danger', type: 'button', onClick: async () => {
      const d = store.data;
      const ok = await confirmBox({
        title: 'Clear all results?',
        body: `Deletes ${plural(d.sheets.length, 'sheet')}, ${plural(d.gutsSets.length, 'guts set')} and ${plural(d.events.length, 'Mystery Dive action')}. This cannot be undone.`,
        ok: 'Clear results', danger: true, typed: 'CLEAR',
      });
      if (!ok) return;
      try {
        await store.clearResults();
        toast('All results cleared.');
      } catch (e) {
        toast(e.message, 'error');
      }
    } }, 'Clear all results'));

  const el = h('div', { class: 'admin-settings' },
    h('p', { class: 'muted' }, 'Scores everywhere use these straight away, including the boards.'),
    form, practice, clear);
  load();
  return {
    el,
    dirty: () => (isDirty ? 'Settings changes are not saved.' : null),
    update(table) {
      if ((table === 'settings' || table === '*') && !isDirty) load();
    },
  };
}

// ===========================================================================
// Accounts
// ===========================================================================

export function accountsScreen({ store, me }) {
  let presence = new Map();
  const listEl = h('div');
  const nameInput = h('input', { class: 'input', placeholder: 'Full name, as they will type it', autocomplete: 'off', 'aria-label': 'Name' });
  const roleSel = roleSelect('volunteer');
  const bulk = h('textarea', { class: 'input', rows: 6, placeholder: 'One name per line' });
  const bulkRole = roleSelect('volunteer');

  function roleSelect(value, disabled = false) {
    const sel = h('select', { class: 'input input-sm', disabled, 'aria-label': 'Role' },
      ['volunteer', 'grader', 'admin'].map((r) => h('option', { value: r, selected: r === value }, ROLE_LABEL[r])));
    return sel;
  }

  const signInHelp = (name, pw) => h('div', { class: 'credential' },
    h('div', null, h('span', { class: 'muted' }, 'Name: '), h('strong', null, name)),
    h('div', null, h('span', { class: 'muted' }, 'Password: '), h('code', { class: 'pw' }, pw)),
    h('div', { class: 'muted small' }, `Sign in at ${location.href.split('#')[0]}`));

  async function addOne() {
    const name = nameInput.value.trim().replace(/\s+/g, ' ');
    if (!name) return toast('Type their name.', 'error');
    if (!loginFor(name)) return toast('Use letters or digits in the name.', 'error');
    const pw = makePassword();
    try {
      await store.staffCreate(name, roleSel.value, pw);
    } catch (e) {
      return toast(e.message, 'error');
    }
    nameInput.value = '';
    await showBox({
      title: `Account made for ${name}`,
      body: h('div', null, h('p', null, 'Give them these. The password is shown only now; you can make a new one later.'), signInHelp(name, pw)),
      copy: `${name}\t${pw}`,
    });
    nameInput.focus();
  }
  nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), addOne()));

  async function addMany() {
    const names = [...new Set(bulk.value.split(/\r?\n/).map((n) => n.trim().replace(/\s+/g, ' ')).filter(Boolean))];
    if (!names.length) return toast('Type one name per line.', 'error');
    const made = [];
    const failed = [];
    for (const name of names) {
      const pw = makePassword();
      try {
        await store.staffCreate(name, bulkRole.value, pw);
        made.push([name, pw]);
      } catch (e) {
        failed.push(`${name}: ${e.message}`);
      }
    }
    bulk.value = failed.length ? failed.map((f) => f.split(':')[0]).join('\n') : '';
    const text = made.map(([n, p]) => `${n}\t${p}`).join('\n');
    await showBox({
      title: `${plural(made.length, 'account')} made`,
      body: h('div', null,
        made.length ? h('p', null, 'Passwords are shown only now. Copy or print this list and hand each person their line.') : null,
        made.length ? h('table', { class: 'table print-me' }, h('tbody', null, made.map(([n, p]) => h('tr', null, h('td', null, n), h('td', null, h('code', null, p)))))) : null,
        failed.length ? h('p', { class: 'text-danger' }, `Not made: ${failed.join('; ')}`) : null,
        h('p', { class: 'muted small' }, `Sign in at ${location.href.split('#')[0]}`),
        made.length ? h('button', { class: 'btn btn-sm', type: 'button', onClick: () => window.print() }, 'Print') : null),
      copy: text || null,
    });
  }

  async function refreshPresence() {
    try {
      const rows = await store.presence();
      presence = new Map(rows.map((r) => [r.id, r.last_seen]));
      render();
    } catch {
      /* the list still works without it */
    }
  }

  function counts() {
    const d = store.data;
    const c = new Map();
    const bump = (n) => n && c.set(n, (c.get(n) || 0) + 1);
    d.sheets.forEach((x) => bump(x.entered_by));
    d.gutsSets.forEach((x) => bump(x.entered_by));
    d.events.forEach((x) => !x.undone && bump(x.entered_by));
    return c;
  }

  function row(p, entered) {
    const self = p.id === me.id;
    const name = h('input', { class: 'input', value: p.name, 'aria-label': 'Name' });
    const role = roleSelect(p.role, self);
    const active = h('input', { type: 'checkbox', checked: p.active, disabled: self, 'aria-label': 'Account on' });
    const save = h('button', { class: 'btn btn-sm btn-primary', type: 'button', hidden: true }, 'Save');
    const changed = () => (save.hidden = name.value.trim() === p.name && role.value === p.role && active.checked === p.active);
    name.addEventListener('input', changed);
    role.addEventListener('change', changed);
    active.addEventListener('change', changed);
    save.addEventListener('click', async () => {
      const nm = name.value.trim().replace(/\s+/g, ' ');
      if (!nm) return toast('A name is needed.', 'error');
      if (!active.checked && p.active && !(await confirmBox({ title: `Turn off ${p.name}'s account?`, body: 'They are signed out everywhere and cannot sign in until it is turned back on. Their entered work stays.', ok: 'Turn off', danger: true }))) return;
      try {
        await store.staffUpdate(p.id, { name: nm, role: role.value, active: active.checked });
        toast(`Saved ${nm}.${nm !== p.name ? ` They now sign in as "${nm}".` : ''}`);
      } catch (e) {
        toast(e.message, 'error');
      }
    });
    const reset = async () => {
      if (!(await confirmBox({ title: `New password for ${p.name}?`, body: self ? 'Your old password stops working.' : 'Their old password stops working and they are signed out of other laptops.', ok: 'Make a new password' }))) return;
      const pw = makePassword();
      try {
        await store.staffSetPassword(p.id, pw);
      } catch (e) {
        return toast(e.message, 'error');
      }
      await showBox({ title: `New password for ${p.name}`, body: h('div', null, h('p', null, 'Shown only now.'), signInHelp(p.name, pw)), copy: `${p.name}\t${pw}` });
    };
    const remove = async () => {
      if (!(await confirmBox({ title: `Remove ${p.name}?`, body: 'Deletes the account. Work they entered stays, under their name. To stop someone for now, turn the account off instead.', ok: 'Remove', danger: true }))) return;
      try {
        await store.staffDelete(p.id);
        toast(`Removed ${p.name}.`);
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    const seen = presence.get(p.id);
    const online = seen && store.serverNow() - Date.parse(seen) < 150000;
    return h('tr', { class: p.active ? null : 'dq' },
      h('td', null, name, h('div', { class: 'muted small' }, self ? 'You' : `signs in as "${p.name}"`)),
      h('td', null, role),
      h('td', null, h('label', { class: 'check' }, active, p.active ? ' On' : ' Off')),
      h('td', null, online ? h('span', { class: 'pill pill-running' }, 'Signed in') : h('span', { class: 'muted small' }, seen ? ago(seen, store.serverNow()) : 'never')),
      h('td', { class: 'num' }, String(entered.get(p.name) || 0)),
      h('td', { class: 'actions' }, save,
        h('button', { class: 'btn btn-sm', type: 'button', onClick: reset }, 'New password'),
        self ? null : h('button', { class: 'btn btn-sm btn-quiet text-danger', type: 'button', onClick: remove }, 'Remove')));
  }

  function render() {
    const staff = [...store.data.staff].sort((a, b) => a.name.localeCompare(b.name));
    const entered = counts();
    const group = (role, title, empty) => {
      const people = staff.filter((p) => p.role === role);
      return h('section', { class: 'card' },
        h('h2', null, `${title} (${people.length})`),
        people.length
          ? h('div', { class: 'table-wrap' }, h('table', { class: 'table accounts' },
            h('thead', null, h('tr', null, ['Name', 'Role', 'Account', 'Last seen', 'Entered', ''].map((x) => h('th', x === 'Entered' ? { class: 'num' } : null, x)))),
            h('tbody', null, people.map((p) => row(p, entered)))))
          : h('p', { class: 'muted' }, empty));
    };
    fill(listEl,
      group('admin', 'Admins', 'No admins.'),
      group('grader', 'Graders', 'No graders yet.'),
      group('volunteer', 'Parent volunteers', 'None yet. Add them above.'));
  }

  const el = h('div', { class: 'admin-accounts' },
    h('p', { class: 'muted' }, 'Everyone signs in with their own name and password, and everything they enter is saved under their name. Graders and parent volunteers can enter papers and Mystery Dive answers. Only admins see these Admin pages.'),
    h('div', { class: 'two-col' },
      h('section', { class: 'card' },
        h('h2', null, 'Add a person'),
        h('div', { class: 'row gap wrap' }, nameInput, roleSel, h('button', { class: 'btn btn-primary', type: 'button', onClick: addOne }, 'Add')),
        h('p', { class: 'muted small' }, 'A password is made up for them and shown once.')),
      h('section', { class: 'card' },
        h('h2', null, 'Add several'),
        bulk,
        h('div', { class: 'row gap wrap' }, bulkRole, h('button', { class: 'btn', type: 'button', onClick: addMany }, 'Make accounts')))),
    listEl);

  render();
  refreshPresence();
  let last = Date.now();
  return {
    el,
    update(table) {
      if (['staff', 'sheets', 'guts_sets', 'mystery_events', '*'].includes(table)) {
        if (listEl.contains(document.activeElement) && ['INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
        render();
      }
    },
    tick() {
      if (Date.now() - last > 30000) {
        last = Date.now();
        refreshPresence();
      }
    },
  };
}

