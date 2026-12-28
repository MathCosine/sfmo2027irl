// Results: standings for every round, the combined team score, a per-problem
// check that catches a wrong key early, and CSV exports.

import { h, fill, download, fmtNum, plural } from './ui.js?v=2026.12.28.1';
import { flip, slideIndicator } from './motion.js?v=2026.12.28.1';
import {
  individualStandings, gutsStandings, mysteryStandings, combinedStandings, clockElapsed, clockPhase,
  tieNotes, teamRule, parseEstimate, formatOff,
  keyGaps, toCsv, normAnswer, markAnswer, gutsProblemNumber, formatClock, ordinal, table, td,
} from './screens-common.js?v=2026.12.28.1';

const TABS = [
  ['overall', 'Teams overall'],
  ['individual', 'Individual'],
  ['guts', 'Guts'],
  ['mystery', 'Mystery Dive'],
  ['problems', 'Problem check'],
];

function compute(store) {
  const d = store.data;
  const s = store.settings();
  const key = store.key();
  const at = clockElapsed(d.clocks.mystery, store.serverNow());
  const ind = individualStandings({ sheets: d.sheets, students: d.students, teams: d.teams, key, settings: s });
  const guts = gutsStandings({ teams: d.teams, gutsSets: d.gutsSets, key, settings: s });
  const md = mysteryStandings({ teams: d.teams, events: d.events, settings: s, atElapsed: at });
  const overall = combinedStandings({ teams: d.teams, individualRows: ind, gutsRows: guts, mysteryRows: md, settings: s });
  return { d, s, key, ind, guts, md, overall, mdPhase: clockPhase(d.clocks.mystery, store.serverNow()) };
}

const place = (r) => td(r.place ? ordinal(r.place) : 'DQ', 'place');
/** "1240 · off by 10", darker where it decided the place. */
const estimateCell = (r) => {
  if (!r.estimate) return h('span', { class: 'muted' }, 'none');
  if (parseEstimate(r.estimate) === null) return h('span', { class: 'text-danger' }, `${r.estimate} · not a number`);
  return h('span', { class: r.byTiebreaker ? null : 'muted' }, r.estimate, r.off === null ? '' : ` · off by ${formatOff(r.off)}`);
};
const rowCls = (rows) => (i) => (rows[i].dq ? 'dq' : rows[i].place && rows[i].place <= 3 ? 'podium' : null);

export function resultsScreen({ store }) {
  let tab = sessionStorage.getItem('sfmo-grading-results-tab') || 'overall';
  let filter = '';
  let lastTick = 0;
  let current = null;

  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const toolsEl = h('div', { class: 'row gap wrap results-tools' });
  const notesEl = h('div', { class: 'notes' });
  const bodyEl = h('div', { class: 'results-body' });
  const filterInput = h('input', { class: 'input input-sm', placeholder: 'Find a team, ID or name', 'aria-label': 'Filter' });
  filterInput.addEventListener('input', () => {
    filter = filterInput.value.trim().toLowerCase();
    render(true);
  });

  const tabBtns = TABS.map(([k, label]) => h('button', {
    type: 'button', role: 'tab', dataset: { tab: k },
    onClick: () => {
      if (tab === k) return;
      tab = k;
      sessionStorage.setItem('sfmo-grading-results-tab', k);
      render();
    },
  }, label));
  fill(tabsEl, tabBtns);
  const el = h('div', { class: 'results' }, tabsEl, notesEl, toolsEl, bodyEl);

  const matches = (...fields) => !filter || fields.some((f) => String(f ?? '').toLowerCase().includes(filter));

  // bodyOnly: leave the tabs and tools alone, so the filter box keeps focus,
  // and let rows glide to their new places.
  function render(bodyOnly = false) {
    const c = compute(store);
    const views = { overall, individual, guts, mystery, problems };
    const v = views[tab](c);
    renderNotes(c);
    if (bodyOnly) flip(bodyEl, () => fill(bodyEl, v.el));
    else fill(bodyEl, v.el);
    current = v;
    if (bodyOnly) return;
    tabBtns.forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    slideIndicator(tabsEl, '.on');
    fill(toolsEl, tab === 'problems' ? null : filterInput, h('span', { class: 'grow' }),
      v.csv ? h('button', { class: 'btn', type: 'button', onClick: () => download(current.csv.name, current.csv.text()) }, 'Download CSV') : null,
      h('button', { class: 'btn btn-quiet', type: 'button', onClick: () => window.print() }, 'Print'));
    bodyEl.querySelectorAll('tbody tr').forEach((tr, i) => i < 14 && tr.animate?.([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: i * 22, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' }));
  }

  function renderNotes(c) {
    const { s, key, d } = c;
    const notes = [];
    const gap = (label, list) => list.length && notes.push(`No key yet for ${label} ${list.join(', ')}. Those count as not right.`);
    if (['overall', 'individual', 'problems'].includes(tab)) gap('individual problems', keyGaps(key.individual, s.individual_problems));
    if (['overall', 'guts', 'problems'].includes(tab)) gap('guts problems', keyGaps(key.guts, s.guts_sets * s.guts_per_set));
    if (['overall', 'individual'].includes(tab)) {
      const have = new Set(d.sheets.map((x) => x.id));
      const missing = d.students.filter((x) => !x.dq && !have.has(x.id)).length;
      if (missing) notes.push(`${plural(missing, 'student')} on the list have no sheet entered.`);
      const ghosts = d.sheets.filter((x) => !d.students.some((st) => st.id === x.id)).length;
      if (ghosts && d.students.length) notes.push(`${plural(ghosts, 'sheet')} are under IDs not on the student list.`);
    }
    if (tab === 'individual') notes.push(...tieNotes(c.ind, key.tiebreaker[0]));
    if (['overall', 'guts'].includes(tab)) {
      const missing = d.teams.filter((t) => !t.dq).length * s.guts_sets - d.gutsSets.length;
      if (missing > 0) notes.push(`${plural(missing, 'guts set')} not entered (a team that skipped a set has none).`);
    }
    if (['overall', 'mystery'].includes(tab) && c.mdPhase !== 'over') {
      notes.push(c.mdPhase === 'idle' ? 'Mystery Dive has not started: every team shows its starting score.' : 'Mystery Dive is not over: its scores keep changing until the clock ends.');
    }
    const sig = notes.join('|');
    if (notesEl.dataset.sig === sig) return;
    notesEl.dataset.sig = sig;
    fill(notesEl, notes.map((n) => h('div', { class: 'note note-warn' }, n)));
  }

  function overall(c) {
    const { s } = c;
    const rows = c.overall.filter((r) => matches(r.team, r.name));
    return {
      el: h('div', null,
        h('p', { class: 'muted' }, `Total = ${teamRule(s)}. The weights are in Admin → Settings.`),
        table(['Place', 'Team', 'Name', { label: s.best_of < 4 ? `Individual (best ${s.best_of})` : 'Individual sum', class: 'num' }, { label: 'Guts', class: 'num' }, { label: 'Mystery Dive', class: 'num' }, { label: 'Total', class: 'num' }],
          rows.map((r) => [place(r), r.team, r.name, td(`${fmtNum(r.individual)}`, 'num'), td(fmtNum(r.guts), 'num'), td(fmtNum(r.mystery), 'num'), td(h('strong', null, fmtNum(r.score)), 'num')]),
          { empty: 'No teams yet.', rowClass: rowCls(rows), rowKey: (i) => rows[i].team })),
      csv: {
        name: 'sfmo-teams-overall.csv',
        text: () => toCsv(['place', 'team', 'name', 'individual_sum', 'counted_ids', 'guts', 'mystery', 'total', 'dq'],
          c.overall.map((r) => [r.place ?? '', r.team, r.name, r.individual, r.counted.join(' '), r.guts, r.mystery, r.score, r.dq ? 'yes' : ''])),
      },
    };
  }

  function individual(c) {
    const rows = c.ind.filter((r) => matches(r.id, r.name, r.team, r.teamName));
    const n = c.s.individual_problems;
    return {
      el: table(['Place', 'ID', 'Name', 'Team', { label: 'Score', class: 'num' }, 'Tiebreaker', 'Entered by'],
        rows.map((r) => [place(r), r.id, r.name || (r.onRoster ? '' : h('span', { class: 'text-danger' }, 'not on list')), r.teamName ? `${r.team} · ${r.teamName}` : r.team, td(`${r.score} / ${n}`, 'num'), estimateCell(r), h('span', { class: 'muted' }, r.entered_by)]),
        { empty: 'No sheets entered yet.', rowClass: rowCls(rows), rowKey: (i) => rows[i].id }),
      csv: {
        name: 'sfmo-individual.csv',
        text: () => toCsv(['place', 'id', 'name', 'team', 'team_name', 'score', 'tiebreaker', 'tiebreaker_off_by', 'tied_with', ...Array.from({ length: n }, (_, i) => `p${i + 1}`), 'entered_by', 'dq'],
          c.ind.map((r) => [r.place ?? '', r.id, r.name, r.team, r.teamName, r.score, r.estimate, formatOff(r.off), r.dq ? '' : r.tiedWith, ...r.marks.map((m) => (m === 'right' ? 1 : 0)), r.entered_by, r.dq ? 'yes' : ''])),
      },
    };
  }

  function guts(c) {
    const rows = c.guts.filter((r) => matches(r.team, r.name));
    return {
      el: table(['Place', 'Team', 'Name', 'Sets entered', { label: 'Right', class: 'num' }, { label: 'Points', class: 'num' }],
        rows.map((r) => [place(r), r.team, r.name, h('span', { class: 'sets-dots' }, r.sets.map((x) => (x ? '●' : '○')).join(' ')), td(String(r.solved), 'num'), td(h('strong', null, fmtNum(r.score)), 'num')]),
        { empty: 'No teams yet.', rowClass: rowCls(rows), rowKey: (i) => rows[i].team }),
      csv: {
        name: 'sfmo-guts.csv',
        text: () => toCsv(['place', 'team', 'name', 'sets_entered', 'right', 'points', 'dq'],
          c.guts.map((r) => [r.place ?? '', r.team, r.name, r.sets.filter(Boolean).length, r.solved, r.score, r.dq ? 'yes' : ''])),
      },
    };
  }

  function mystery(c) {
    const rows = c.md.filter((r) => matches(r.team, r.name));
    return {
      el: table(['Place', 'Team', 'Name', { label: 'Score', class: 'num' }, 'Status', { label: 'Rescues', class: 'num' }, { label: 'Sabotages made', class: 'num' }, { label: 'Sabotaged', class: 'num' }],
        rows.map((r) => [place(r), r.team, r.name, td(h('strong', null, r.score.toFixed(2)), 'num'),
          r.sunk ? h('span', { class: 'text-danger' }, `Rock Bottom at ${formatClock(r.sunkAt ?? 0)}`) : 'Afloat', td(String(r.rescues), 'num'), td(String(r.sabotagesMade), 'num'), td(String(r.sabotagesTaken), 'num')]),
        { empty: 'No teams yet.', rowClass: rowCls(rows), rowKey: (i) => rows[i].team }),
      csv: {
        name: 'sfmo-mystery-dive.csv',
        text: () => toCsv(['place', 'team', 'name', 'score', 'rock_bottom', 'rock_bottom_at_s', 'problems_used', 'rescues', 'sabotages_made', 'sabotaged', 'dq'],
          c.md.map((r) => [r.place ?? '', r.team, r.name, r.score, r.sunk ? 'yes' : '', r.sunk ? Math.round(r.sunkAt ?? 0) : '', r.solved, r.rescues, r.sabotagesMade, r.sabotagesTaken, r.dq ? 'yes' : ''])),
      },
    };
  }

  // How each problem went. A problem nobody got, with one popular answer,
  // usually means the key is wrong.
  function problems(c) {
    const { d, s, key } = c;
    const stat = (answersAt, keyCell, total) => {
      const counts = new Map();
      let right = 0;
      let answered = 0;
      for (const raw of answersAt) {
        const nrm = normAnswer(raw);
        if (!nrm) continue;
        answered++;
        if (markAnswer(raw, keyCell) === 'right') right++;
        else counts.set(nrm, (counts.get(nrm) || 0) + 1);
      }
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
      const suspicious = keyCell && answered >= 5 && right === 0 && top[0] && top[0][1] >= answered / 2;
      return [
        keyCell ?? h('span', { class: 'text-danger' }, 'none'),
        td(`${right} / ${total}`, 'num'),
        td(total ? `${Math.round((100 * right) / total)}%` : '', 'num'),
        top.length ? top.map(([a, k]) => `${a} (${k})`).join(', ') : h('span', { class: 'muted' }, '—'),
        suspicious ? h('span', { class: 'tag tag-warn' }, 'check the key') : '',
      ];
    };
    const indRows = Array.from({ length: s.individual_problems }, (_, i) => [String(i + 1), ...stat(d.sheets.map((x) => x.answers?.[i]), key.individual[i], d.sheets.length)]);
    const gutsRows = [];
    for (let set = 1; set <= s.guts_sets; set++) {
      const sets = d.gutsSets.filter((g) => g.set_no === set);
      for (let i = 0; i < s.guts_per_set; i++) {
        const p = gutsProblemNumber(set, i, s);
        gutsRows.push([`${p} (set ${set})`, ...stat(sets.map((g) => g.answers?.[i]), key.guts[p - 1], sets.length)]);
      }
    }
    const head = ['Problem', 'Key', { label: 'Right', class: 'num' }, { label: '%', class: 'num' }, 'Most common other answers', ''];
    return {
      el: h('div', null,
        h('p', { class: 'muted' }, 'A problem almost nobody got, where most wrong answers agree, usually means a typo in the key. Fix the key and every score updates.'),
        h('h2', null, 'Individual'), table(head, indRows),
        h('h2', null, 'Guts'), table(head, gutsRows)),
    };
  }

  render();
  return {
    el,
    mounted: () => slideIndicator(tabsEl, '.on'),
    update: () => render(true),
    tick() {
      // Mystery Dive scores move with the clock.
      if ((tab === 'mystery' || tab === 'overall') && clockPhase(store.data.clocks.mystery, store.serverNow()) === 'running' && Date.now() - lastTick > 5000) {
        lastTick = Date.now();
        render(true);
      }
    },
  };
}

