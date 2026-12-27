// Admin -> Reports: look at a competitor's score report, and download them all
// as PDFs named by competitor ID, as one PDF to print, or as a CSV.

import { h, fill, toast, confirmBox, download, plural } from './ui.js?v=2026.12.27.1';
import { clockElapsed, clockPhase } from './scoring.js?v=2026.12.27.1';
import { buildReports, reportProblems, reportPage, reportsCsv, reportFile, zip, PAGE } from './report.js?v=2026.12.27.1';

const FONTS = {
  regular: { file: 'schibsted-400.ttf', css: "400 1px 'Schibsted Grotesk'", family: 'Schibsted Grotesk', weight: 400 },
  semi: { file: 'schibsted-600.ttf', css: "600 1px 'Schibsted Grotesk'", family: 'Schibsted Grotesk', weight: 600 },
  title: { file: 'fraunces-400.ttf', css: "400 1px 'Fraunces'", family: 'Fraunces', weight: 400 },
};
const JSPDF = new URL('./vendor/jspdf-4.2.1/jspdf.js', import.meta.url).href;

// ---------------------------------------------------------------------------
// On screen
// ---------------------------------------------------------------------------

const SVG = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs, text) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
};

function drawSvg(ops, label) {
  const svg = svgEl('svg', { viewBox: `0 0 ${PAGE.w} ${PAGE.h}`, class: 'report-page', role: 'img', 'aria-label': label });
  for (const o of ops) {
    if (o.t === 'text') {
      const f = FONTS[o.font];
      svg.appendChild(svgEl('text', {
        x: o.x, y: o.y, 'font-size': o.size, 'font-family': `'${f.family}', sans-serif`, 'font-weight': f.weight, fill: o.fill,
        'text-anchor': { left: 'start', center: 'middle', right: 'end' }[o.align],
      }, o.s));
    } else if (o.t === 'line') {
      svg.appendChild(svgEl('polyline', { points: o.pts.map((p) => p.join(',')).join(' '), fill: 'none', stroke: o.stroke, 'stroke-width': o.w }));
    } else {
      const { x, y, w, h: ht, r } = o;
      svg.appendChild(svgEl('path', { d: `M${x} ${y + ht}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + ht}Z`, fill: o.fill }));
    }
  }
  return svg;
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

let kit = null;

/** The PDF library and the fonts, fetched the first time a PDF is made. */
function loadKit() {
  if (!kit) {
    kit = (async () => {
      if (!globalThis.jspdf?.jsPDF) {
        await new Promise((resolve, reject) => {
          const tag = document.createElement('script');
          tag.src = JSPDF;
          tag.onload = resolve;
          tag.onerror = () => {
            tag.remove();
            reject(new Error('offline'));
          };
          document.head.appendChild(tag);
        });
      }
      const fonts = await Promise.all(Object.entries(FONTS).map(async ([name, f]) => {
        const res = await fetch(new URL(`./fonts/${f.file}`, import.meta.url));
        if (!res.ok) throw new Error('offline');
        const bytes = new Uint8Array(await res.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
        await document.fonts.load(f.css).catch(() => {});
        return { name, file: f.file, data: btoa(bin) };
      }));
      return { jsPDF: globalThis.jspdf.jsPDF, fonts };
    })().catch(() => {
      kit = null; // try again on the next click
      throw new Error('Could not load the PDF maker. Check the wifi and try again.');
    });
  }
  return kit;
}

function newPdf({ jsPDF, fonts }, title) {
  const doc = new jsPDF({ unit: 'pt', format: [PAGE.w, PAGE.h], compress: true });
  for (const f of fonts) {
    doc.addFileToVFS(f.file, f.data);
    doc.addFont(f.file, f.name, 'normal');
  }
  doc.setProperties({ title });
  return doc;
}

function drawPdf(doc, ops) {
  for (const o of ops) {
    if (o.t === 'text') {
      if (!o.s) continue;
      doc.setFont(o.font, 'normal');
      const glyphs = doc.getFont().metadata;
      if ([...o.s].every((ch) => glyphs.characterToGlyph(ch.codePointAt(0)))) {
        doc.setFontSize(o.size);
        doc.setTextColor(o.fill);
        doc.text(o.s, o.x, o.y, { align: o.align });
      } else drawPicture(doc, o);
    } else if (o.t === 'line') {
      doc.setDrawColor(o.stroke);
      doc.setLineWidth(o.w);
      for (let i = 1; i < o.pts.length; i++) doc.line(...o.pts[i - 1], ...o.pts[i]);
    } else {
      // Up the left side, round the two top corners, down the right side.
      const { r } = o;
      const c = r * 0.55;
      doc.setFillColor(o.fill);
      doc.lines([[0, r - o.h], [0, -c, r - c, -r, r, -r], [o.w - 2 * r, 0], [c, 0, r, r - c, r, r], [0, o.h - r]], o.x, o.y + o.h, [1, 1], 'F', true);
    }
  }
}

/**
 * Names with letters our fonts do not have (many Vietnamese, Chinese or Korean
 * names) are drawn by the browser, which has a font for them, and placed as a
 * picture. In the PDF itself they would come out as blanks.
 */
function drawPicture(doc, o) {
  const k = 5;
  const f = FONTS[o.font];
  const canvas = document.createElement('canvas');
  const c = canvas.getContext('2d');
  const font = `${f.weight} ${o.size * k}px '${f.family}', sans-serif`;
  c.font = font;
  const w = Math.ceil(c.measureText(o.s).width) + 2 * k;
  canvas.width = w;
  canvas.height = Math.ceil(o.size * 1.7 * k);
  c.font = font;
  c.fillStyle = o.fill;
  c.fillText(o.s, 0, o.size * 1.25 * k);
  const x = o.align === 'right' ? o.x - w / k : o.align === 'center' ? o.x - w / k / 2 : o.x;
  doc.addImage(canvas.toDataURL('image/png'), 'PNG', x, o.y - o.size * 1.25, w / k, canvas.height / k);
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export function reportsScreen({ store }) {
  let filter = '';
  let chosen = null;
  let busy = false;
  let gone = false;

  const notesEl = h('div', { class: 'notes' });
  const countEl = h('h2');
  const status = h('p', { class: 'muted small', role: 'status' });
  const mates = h('input', { type: 'checkbox' });
  const everyone = h('input', { type: 'checkbox' });
  const everyoneText = h('span');
  const everyoneRow = h('label', { class: 'check' }, everyone, everyoneText);
  const zipBtn = h('button', { class: 'btn btn-primary', type: 'button', onClick: () => run(makeZip) }, 'Download PDFs (ZIP)');
  const onePdfBtn = h('button', { class: 'btn', type: 'button', onClick: () => run(makeOnePdf) }, 'One PDF to print');
  const csvBtn = h('button', { class: 'btn', type: 'button', onClick: () => run(makeCsv) }, 'Download CSV');
  const oneBtn = h('button', { class: 'btn', type: 'button', onClick: () => run(makeSingle) });
  const search = h('input', { class: 'input', placeholder: 'Find an ID, name or team', 'aria-label': 'Find a report' });
  const listEl = h('div', { class: 'report-list' });
  const pageEl = h('div', { class: 'report-view' });

  const el = h('div', { class: 'reports' },
    notesEl,
    h('section', { class: 'card' },
      countEl,
      h('p', { class: 'muted' }, 'The ZIP has one PDF for each competitor, named by ID, such as 07A.pdf. Other competitors show up only as counts in the charts. If a score changes later, download the reports again.'),
      h('div', { class: 'report-options' },
        h('label', { class: 'check' }, mates, h('span', null, 'Show teammates’ individual scores')),
        everyoneRow),
      h('div', { class: 'row gap wrap' }, zipBtn, onePdfBtn, csvBtn),
      status),
    h('section', { class: 'card report-browse' },
      h('div', null, search, listEl),
      h('div', null, h('div', { class: 'row report-bar' }, oneBtn), pageEl)));

  mates.addEventListener('change', render);
  everyone.addEventListener('change', render);
  search.addEventListener('input', () => {
    filter = search.value.trim().toLowerCase();
    render();
  });

  function read() {
    const d = store.data;
    const now = store.serverNow();
    const input = {
      teams: d.teams, students: d.students, sheets: d.sheets, gutsSets: d.gutsSets, events: d.events,
      key: store.key(), settings: store.settings(), atElapsed: clockElapsed(d.clocks.mystery, now),
      phases: { guts: clockPhase(d.clocks.guts, now), mystery: clockPhase(d.clocks.mystery, now) },
    };
    const data = buildReports(input);
    const people = data.people.filter((p) => p.status === 'ok' || (everyone.checked && p.status === 'nopaper'));
    return { data, people, problems: reportProblems(input) };
  }

  const pageOf = (data, p) => reportPage(data, p, { showMates: mates.checked });
  const contest = () => store.settings().contest_name;

  function render() {
    const { data, people, problems } = read();
    const noPaper = data.people.filter((p) => p.status === 'nopaper').length;
    const sig = JSON.stringify(problems);
    if (notesEl.dataset.sig !== sig) {
      notesEl.dataset.sig = sig;
      fill(notesEl,
        problems.notFinal.length ? h('div', { class: 'note note-warn' }, h('strong', null, 'Not final yet. '), problems.notFinal.join(' ')) : null,
        problems.check.map((n) => h('div', { class: 'note' }, n)));
    }
    countEl.textContent = people.length ? `${plural(people.length, 'report')} ready` : 'No reports yet';
    everyoneRow.hidden = !noPaper;
    everyoneText.textContent = `Include ${plural(noPaper, 'student')} with no individual paper`;

    const shown = people.filter((p) => !filter || [p.id, p.name, p.team, p.teamName].some((x) => String(x).toLowerCase().includes(filter)));
    if (!shown.some((p) => p.id === chosen)) chosen = shown[0]?.id ?? null;
    const listSig = JSON.stringify([chosen, filter, shown.map((p) => [p.id, p.name, p.teamName, p.individual?.score])]);
    const scrolled = listEl.dataset.filter === filter ? listEl.scrollTop : 0;
    if (listEl.dataset.sig !== listSig) fill(listEl, shown.length
      ? shown.map((p) => h('button', {
        class: `report-item${p.id === chosen ? ' on' : ''}`, type: 'button', 'aria-pressed': String(p.id === chosen), dataset: { id: p.id },
        onClick: () => {
          chosen = p.id;
          render();
          listEl.querySelector('.on')?.focus({ preventScroll: true });
        },
      }, h('span', { class: 'report-id' }, p.id), h('span', { class: 'report-name' }, p.name || p.teamName || `Team ${p.team}`), h('span', { class: 'report-score' }, p.individual ? String(p.individual.score) : '–')))
      : h('p', { class: 'muted' }, people.length ? 'Nobody matches.' : 'Reports appear here once individual papers are entered.'));
    listEl.scrollTop = scrolled;
    Object.assign(listEl.dataset, { sig: listSig, filter });

    const p = shown.find((x) => x.id === chosen);
    oneBtn.hidden = !p;
    if (p) oneBtn.textContent = `Download ${reportFile(p)}`;
    fill(pageEl, p ? drawSvg(pageOf(data, p), `Score report for ${p.id}`) : null);
    for (const b of [zipBtn, onePdfBtn, csvBtn, oneBtn]) b.disabled = busy || !people.length;
  }

  async function run(job) {
    if (busy) return;
    const now = read();
    if (!now.people.length) return;
    if (now.problems.notFinal.length && !(await confirmBox({
      title: 'These scores are not final',
      body: h('ul', null, now.problems.notFinal.map((n) => h('li', null, n))),
      ok: 'Download anyway',
    }))) return;
    busy = true;
    render();
    try {
      await job(now);
    } catch (e) {
      if (!gone) toast(`No download. ${e.message}`, 'error');
    } finally {
      busy = false;
      status.textContent = '';
      if (!gone) render();
    }
  }

  /** Runs `each` for everyone, keeping the page responsive. False if the admin left. */
  async function forAll(people, each) {
    for (let i = 0; i < people.length; i++) {
      if (gone) return false;
      each(people[i], i);
      if (i % 5 === 4 || i === people.length - 1) {
        status.textContent = `Making reports: ${i + 1} of ${people.length}`;
        await new Promise((r) => setTimeout(r));
      }
    }
    return !gone;
  }

  function onePdf(tools, data, p) {
    const doc = newPdf(tools, `${contest()} score report ${p.id}`);
    drawPdf(doc, pageOf(data, p));
    return new Uint8Array(doc.output('arraybuffer'));
  }

  async function makeZip({ data, people }) {
    status.textContent = 'Getting ready';
    const tools = await loadKit();
    const files = [];
    if (!(await forAll(people, (p) => files.push({ name: reportFile(p), bytes: onePdf(tools, data, p) })))) return;
    download('sfmo-score-reports.zip', zip(files), 'application/zip');
    toast(`Downloaded ${plural(files.length, 'report')}.`);
  }

  async function makeOnePdf({ data, people }) {
    status.textContent = 'Getting ready';
    const tools = await loadKit();
    const doc = newPdf(tools, `${contest()} score reports`);
    if (!(await forAll(people, (p, i) => {
      if (i) doc.addPage([PAGE.w, PAGE.h]);
      drawPdf(doc, pageOf(data, p));
    }))) return;
    download('sfmo-score-reports.pdf', new Uint8Array(doc.output('arraybuffer')), 'application/pdf');
    toast(`Downloaded ${plural(people.length, 'report')} as one PDF.`);
  }

  async function makeSingle({ data, people }) {
    const p = people.find((x) => x.id === chosen);
    if (!p) return;
    download(reportFile(p), onePdf(await loadKit(), data, p), 'application/pdf');
  }

  async function makeCsv({ data, people }) {
    download('sfmo-score-reports.csv', reportsCsv(data, people));
  }

  render();
  return {
    el,
    update: render,
    destroy: () => (gone = true),
    dirty: () => (busy ? 'The reports are still being made. Leaving stops the download.' : ''),
  };
}
