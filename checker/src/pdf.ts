/**
 * The one-page check report PDF, drawn in the browser with pdf-lib (loaded only when the user asks for it).
 * It is a report of what the checks found in one file, not an attestation and not signed (D17): the footer says so,
 * and the brand watermark marks where it came from when it is shared.
 */
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { SOURCE_NAME } from './load.ts';
import type { Fix } from './fixes.ts';
import { CHECKER_VERSION, RULES_VERSION, TITLES, fmtS, type CallReport, type CheckId, type Options, type Result } from './run.ts';
import { AGENT_TIP, BRAND, DISCLAIMER, FOOTER_NOTE, NOT_COVERED, PDF_ABOUT, PDF_UPGRADE, score, verdict } from './words.ts';

export interface ReportInput {
  fileName: string;
  sha256: string;
  bytes: number;
  checkedAt: string;
  reports: CallReport[];
  fixes: Fix[];
  options: Options;
  /** the speaker the user said is the AI, for transcripts that use names */
  agentLabel?: string;
}

const LABEL: Record<Result, string> = { pass: 'PASSED', fail: 'PROBLEM', warn: 'IMPROVE', not_needed: 'NOT NEEDED', not_checked: 'NOT CHECKED', stated: 'STATED' };
type C = [number, number, number];
const COLOR: Record<Result, C> = {
  pass: [0.1, 0.55, 0.33], fail: [0.8, 0.2, 0.16], warn: [0.78, 0.53, 0.02], not_needed: [0.6, 0.63, 0.68], not_checked: [0.6, 0.63, 0.68], stated: [0.2, 0.4, 0.75],
};
const NAVY: C = [0.067, 0.12, 0.22];
const INK: C = [0.1, 0.13, 0.2];
const GREY: C = [0.42, 0.45, 0.52];
const LINE: C = [0.88, 0.9, 0.93];
const TEAL: C = [0.16, 0.62, 0.56];
const TONE: Record<'bad' | 'warn' | 'good', C> = { bad: COLOR.fail, warn: COLOR.warn, good: COLOR.pass };

/** Standard PDF fonts only cover Latin-1; map typography to ASCII and replace anything else. */
export const pdfText = (s: string): string =>
  s.replace(/[\u2018\u2019\u201b]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...')
    .replace(/[\u2022\u00b7]/g, '-').replace(/\u00a0/g, ' ').replace(/[^\x20-\x7e\xa1-\xff]/g, '?');

/** Wrap to at most `max` lines; the last line ends in "..." when text was cut. Linear in the text length. */
export function clampLines(s: string, f: PDFFont, size: number, width: number, max: number): string[] {
  const words = pdfText(s.slice(0, 4000).replace(/\s+/g, ' ').trim()).split(' ');
  const out: string[] = [];
  let line = '';
  let i = 0;
  for (; i < words.length && out.length < max; i++) {
    let word = words[i]!;
    if (word.length > 120) word = `${word.slice(0, 117)}...`;
    const next = line ? `${line} ${word}` : word;
    if (f.widthOfTextAtSize(next, size) <= width) line = next;
    else {
      if (line) out.push(line);
      line = word;
      while (f.widthOfTextAtSize(line, size) > width && line.length > 4) line = `${line.slice(0, -4)}...`;
    }
  }
  const cut = i < words.length || (line !== '' && out.length >= max);
  if (line && out.length < max) out.push(line);
  const result = out.slice(0, max);
  if ((cut || out.length > max) && result.length) {
    let last = result[result.length - 1]!;
    while (last.length > 3 && f.widthOfTextAtSize(`${last}...`, size) > width) last = last.slice(0, -1);
    result[result.length - 1] = `${last.replace(/[\s.,;:]+$/, '')}...`;
  }
  return result;
}

const LOGO_TILE = 'M14 0h36a14 14 0 0 1 14 14v36a14 14 0 0 1-14 14H14A14 14 0 0 1 0 50V14A14 14 0 0 1 14 0z';
const LOGO_DOC = 'M21 11h16l12 12v26a4 4 0 0 1-4 4H21a4 4 0 0 1-4-4V15a4 4 0 0 1 4-4z';
const LOGO_FOLD = 'M37 11l12 12h-9a3 3 0 0 1-3-3z';
const LOGO_TICK = 'M24 35l5.5 5.5L41 29';

/** One row per check. For a file with several calls, one row per check across all calls. */
interface Line {
  id: CheckId;
  result: Result;
  title: string;
  detail: string;
  rule: string | null;
}

function checkLines(reports: CallReport[]): Line[] {
  if (reports.length === 1) return reports[0]!.rows.map((r) => ({ id: r.id, result: r.result, title: r.title, detail: r.detail, rule: r.rule }));
  const ids = [...new Set(reports.flatMap((r) => r.rows.map((x) => x.id)))];
  return ids.map((id) => {
    const rows = reports.map((r) => ({ n: r.index + 1, row: r.rows.find((x) => x.id === id) })).filter((x) => x.row);
    const failed = rows.filter((x) => x.row!.result === 'fail');
    const warned = rows.filter((x) => x.row!.result === 'warn');
    const passed = rows.filter((x) => x.row!.result === 'pass');
    const list = (xs: typeof rows) => xs.slice(0, 12).map((x) => x.n).join(', ') + (xs.length > 12 ? ', ...' : '');
    let result: Result;
    let detail: string;
    if (failed.length) {
      result = 'fail';
      detail = `${failed.length} of ${rows.length} calls (call ${list(failed)}). ${failed[0]!.row!.detail}`;
    } else if (warned.length) {
      result = 'warn';
      detail = `Could be better in ${warned.length} of ${rows.length} calls (call ${list(warned)}).`;
    } else if (passed.length) {
      result = 'pass';
      detail = `Passed in ${passed.length} of ${rows.length} calls${passed.length < rows.length ? '; not needed in the rest' : ''}.`;
    } else {
      result = rows[0]!.row!.result;
      detail = rows[0]!.row!.detail;
    }
    return { id, result, title: TITLES[id], detail, rule: (failed[0] ?? rows[0])!.row!.rule };
  });
}

const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/** Same file, same day: same ID. Lets people refer to a report without quoting the whole fingerprint. */
export const reportId = (checkedAt: string, sha256: string): string => `CHK-${checkedAt.slice(0, 10).replace(/-/g, '')}-${sha256.slice(0, 6).toUpperCase()}`;

const APPLIED: Result[] = ['fail', 'warn', 'pass', 'stated'];
const CALL_TYPE = { sales: 'Sales or marketing', service: 'Not a sales call' } as const;

export async function makePdf(r: ReportInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const id = reportId(r.checkedAt, r.sha256);
  doc.setTitle(`${BRAND} AI call check report ${id} - ${pdfText(r.fileName)}`);
  doc.setProducer(`${BRAND} free checker ${CHECKER_VERSION}`);
  doc.setCreator(`${BRAND} free checker ${CHECKER_VERSION}`);
  doc.setCreationDate(new Date(r.checkedAt));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const page: PDFPage = doc.addPage([612, 792]);
  const M = 40;
  const W = 612 - 2 * M;
  const text = (s: string, x: number, y: number, size: number, f: PDFFont = font, color: C = INK) =>
    page.drawText(pdfText(s), { x, y, size, font: f, color: rgb(...color) });
  const one = (s: string, f: PDFFont, size: number, width: number) => clampLines(s, f, size, width, 1)[0] ?? '';
  const right = (s: string, y: number, size: number, f: PDFFont, color: C) => text(s, 612 - M - f.widthOfTextAtSize(pdfText(s), size), y, size, f, color);
  const label = (s: string, x: number, y: number) => text(s, x, y, 7, bold, GREY);

  // ---------- watermark: marks where the report came from when it is shared ----------
  const wm = `${BRAND.toUpperCase()}  -  FREE CHECK`;
  const wmSize = 40;
  const wmW = bold.widthOfTextAtSize(wm, wmSize);
  const a = (33 * Math.PI) / 180;
  page.drawText(pdfText(wm), { x: 306 - (wmW / 2) * Math.cos(a), y: 380 - (wmW / 2) * Math.sin(a), size: wmSize, font: bold, color: rgb(...NAVY), opacity: 0.06, rotate: degrees(33) });

  // ---------- header: brand on the left, report identity on the right ----------
  page.drawRectangle({ x: 0, y: 730, width: 612, height: 62, color: rgb(...NAVY) });
  const s = 0.5; // the 64-unit logo drawn at 32 pt
  page.drawSvgPath(LOGO_TILE, { x: M, y: 777, scale: s, color: rgb(1, 1, 1), opacity: 0.12 });
  page.drawSvgPath(LOGO_DOC, { x: M, y: 777, scale: s, color: rgb(1, 1, 1) });
  page.drawSvgPath(LOGO_FOLD, { x: M, y: 777, scale: s, color: rgb(0.73, 0.78, 0.85) });
  page.drawSvgPath(LOGO_TICK, { x: M, y: 777, scale: s, borderColor: rgb(...TEAL), borderWidth: 5 });
  text(BRAND, M + 42, 762, 16, bold, [1, 1, 1]);
  const pill = 'FREE BROWSER CHECK';
  const px = M + 42 + bold.widthOfTextAtSize(BRAND, 16) + 9;
  const pw = bold.widthOfTextAtSize(pill, 6.3) + 12;
  page.drawRectangle({ x: px, y: 761, width: pw, height: 12, borderColor: rgb(...TEAL), borderWidth: 0.8, color: rgb(...NAVY) });
  text(pill, px + 6, 764.3, 6.3, bold, [0.55, 0.85, 0.8]);
  text('AI call check report', M + 42, 748, 9, font, [0.75, 0.8, 0.88]);
  right(`Report ${id}`, 764, 9.5, bold, [1, 1, 1]);
  right(`Checked ${utc(r.checkedAt)}`, 752, 7.8, font, [0.75, 0.8, 0.88]);
  right(`Checker ${CHECKER_VERSION} - rules dated ${RULES_VERSION}`, 741, 7.2, font, [0.62, 0.68, 0.77]);

  // ---------- call summary card ----------
  const first = r.reports[0]!;
  const single = r.reports.length === 1;
  const src = first?.call.source;
  const entered = ' (entered by you)';
  const facts: [string, string][] = [
    ['File', r.fileName],
    ['Platform', src ? SOURCE_NAME[src] : 'Not known'],
    ['Call type', CALL_TYPE[r.options.callType]],
    single
      ? ['Number called', first.to ? `${first.to}${first.toEntered ? entered : ''}` : 'Not in the file']
      : ['Calls in the file', String(r.reports.length)],
    single ? ['Call time', first.startedAt ? `${utc(first.startedAt)}${first.startedEntered ? entered : ''}` : 'Not in the file'] : ['Call times', 'Shown per call on the web page'],
    single ? ['Local time', first.local ? `${first.local}${first.state ? ` in ${first.state}` : ''} (from the area code)` : 'Not known'] : ['Business', first.business ?? 'Not named'],
  ];
  let y = 718;
  const cardH = 50;
  page.drawRectangle({ x: M, y: y - cardH, width: W, height: cardH, color: rgb(0.965, 0.973, 0.984), borderColor: rgb(...LINE), borderWidth: 0.6 });
  const colW = W / 2;
  facts.forEach(([k, v], i) => {
    const cx = M + 12 + (i % 2) * colW;
    const cy = y - 15 - Math.floor(i / 2) * 13.5;
    text(k.toUpperCase(), cx, cy, 6.3, bold, GREY);
    text(one(v, font, 8.2, colW - 92), cx + 72, cy, 8.2, font, INK);
  });
  y -= cardH + 10;

  // ---------- verdict with the score (only checks that applied count) ----------
  const v = verdict(r.reports);
  const sc = score(r.reports);
  const tone = TONE[v.tone];
  const vh = 48;
  page.drawRectangle({ x: M, y: y - vh, width: W, height: vh, color: rgb(...tone), opacity: 0.07 });
  page.drawRectangle({ x: M, y: y - vh, width: 4, height: vh, color: rgb(...tone) });
  const scoreTxt = `${sc.passed}/${sc.total}`;
  const lab = (single ? 'checks passed (of those that applied)' : sc.label).toUpperCase();
  text(scoreTxt, M + 16, y - 28, 22, bold, tone);
  const lines = clampLines(lab, bold, 5.6, 96, 2);
  lines.forEach((l, i) => text(l, M + 16, y - 38 - i * 6.5, 5.6, bold, GREY));
  const vx = M + 16 + Math.max(bold.widthOfTextAtSize(scoreTxt, 22), 96) + 14;
  text(one(v.headline, bold, 12.5, M + W - vx - 10), vx, y - 20, 12.5, bold, INK);
  clampLines(v.sub, font, 8, M + W - vx - 10, 2).forEach((l, i) => text(l, vx, y - 32 - i * 9.5, 8, font, GREY));
  y -= vh + 16;

  // ---------- 1. checks that applied: result, rule, what was found, and the quote ----------
  const all = checkLines(r.reports);
  const applied = all.filter((x) => APPLIED.includes(x.result)).sort((p, q) => APPLIED.indexOf(p.result) - APPLIED.indexOf(q.result));
  const notNeeded = all.filter((x) => x.result === 'not_needed');
  const notChecked = all.filter((x) => x.result === 'not_checked');
  const quoteOf = (id: CheckId) => {
    if (!single) return null;
    const qs = first.rows.find((x) => x.id === id)?.quotes ?? [];
    const qt = qs.find((x) => x.who === 'customer' && id === 'stop_honoured') ?? qs[0];
    return qt ? `${fmtS(qt.at_s)} ${qt.who === 'agent' ? 'Agent' : 'Customer'}: "${qt.text}"` : null;
  };
  label(`CHECKS THAT APPLIED (${applied.length})`, M, y);
  y -= 5;
  const leftW = 150;
  const dx = M + 62 + leftW + 8;
  for (const row of applied) {
    const quote = quoteOf(row.id);
    const detailLines = !single ? clampLines(row.detail, font, 7.8, M + W - dx, 2) : [one(row.detail, font, 7.8, M + W - dx)];
    const h = quote || row.rule || detailLines.length > 1 ? 25 : 17;
    page.drawLine({ start: { x: M, y }, end: { x: M + W, y }, thickness: 0.5, color: rgb(...LINE) });
    const c = COLOR[row.result];
    const lb = LABEL[row.result];
    page.drawRectangle({ x: M, y: y - 14, width: 54, height: 10.5, color: rgb(...c) });
    text(lb, M + 27 - bold.widthOfTextAtSize(lb, 6) / 2, y - 11.6, 6, bold, [1, 1, 1]);
    text(one(row.title, bold, 8.5, leftW), M + 62, y - 11.5, 8.5, bold, INK);
    if (row.rule) text(one(row.rule, font, 5.9, leftW), M + 62, y - 20, 5.9, font, GREY);
    text(detailLines[0] ?? '', dx, y - 11.5, 7.8, font, INK);
    if (quote) text(one(quote, italic, 7, M + W - dx), dx, y - 20.5, 7, italic, [0.3, 0.34, 0.42]);
    else if (detailLines[1]) text(detailLines[1], dx, y - 20.5, 7.8, font, INK);
    y -= h;
  }
  page.drawLine({ start: { x: M, y }, end: { x: M + W, y }, thickness: 0.5, color: rgb(...LINE) });

  // ---------- 2. conditional checks that didn't apply ----------
  if (notNeeded.length) {
    y -= 14;
    label(single ? 'NOT NEEDED IN THIS CALL' : 'NOT NEEDED IN THESE CALLS', M, y);
    const body = notNeeded.map((x) => `${x.title}: ${x.detail.replace(/\.$/, '')}`).join('.  ');
    clampLines(body, font, 7.3, W - 118, 2).forEach((l, i) => text(l, M + 118, y - i * 9, 7.3, font, GREY));
    y -= notNeeded.length > 1 ? 10 : 2;
  }

  // ---------- 3. what this report can't check ----------
  y -= 13;
  label('NOT CHECKED BY THIS REPORT', M, y);
  const nc = [...notChecked.filter((x) => x.id !== 'consent').map((x) => `${x.title.toLowerCase()} (${x.detail.replace(/^Not checked: /, '').replace(/\.$/, '')})`), ...NOT_COVERED];
  nc[0] = nc[0] ? nc[0].charAt(0).toUpperCase() + nc[0].slice(1) : '';
  const ncLines = clampLines(nc.join('; '), font, 7.3, W - 118, 2);
  ncLines.forEach((l, i) => text(l, M + 118, y - i * 9, 7.3, font, GREY));
  y -= (ncLines.length - 1) * 9;

  // ---------- fixes: as many as fit above the fixed bottom block ----------
  const FLOOR = 178;
  y -= 16;
  const fixes = r.fixes.slice(0, 3);
  const box = (h: number) => page.drawRectangle({ x: M, y: y - h, width: W, height: h, color: rgb(0.955, 0.972, 0.975), borderColor: rgb(...LINE), borderWidth: 0.5 });
  if (fixes.length) {
    const shown: { f: (typeof fixes)[number]; body: string[]; paste: boolean; h: number }[] = [];
    let yy = y - 6;
    for (const f of fixes) {
      const paste = !!f.paste;
      const body = clampLines(f.paste ?? f.how, paste ? mono : font, paste ? 7.2 : 7.8, W - 36, paste ? 3 : 2);
      const h = 17 + body.length * 9 + 5;
      if (yy - h < FLOOR) break;
      shown.push({ f, body, paste, h });
      yy -= h + 5;
    }
    label(shown.length < r.fixes.length ? `HOW TO FIX YOUR AGENT (${shown.length} OF ${r.fixes.length}; ALL ON THE WEB PAGE)` : 'HOW TO FIX YOUR AGENT (COPY INTO YOUR AGENT’S PROMPT)', M, y);
    y -= 6;
    for (const [i, { f, body, paste, h }] of shown.entries()) {
      box(h);
      page.drawCircle({ x: M + 13, y: y - 10.5, size: 6.5, color: rgb(...TEAL) });
      const n = String(i + 1);
      text(n, M + 13 - bold.widthOfTextAtSize(n, 7.5) / 2, y - 13.2, 7.5, bold, [1, 1, 1]);
      text(one(f.title, bold, 8.8, W - 40), M + 27, y - 13.5, 8.8, bold, INK);
      body.forEach((l, j) => text(l, M + 27, y - 24.5 - j * 9, paste ? 7.2 : 7.8, paste ? mono : font, INK));
      y -= h + 5;
    }
  } else if (y - 40 >= FLOOR) {
    label('AGENT TIP', M, y);
    y -= 6;
    const body = clampLines(AGENT_TIP, font, 7.8, W - 24, 2);
    const h = 10 + body.length * 9.5;
    box(h);
    body.forEach((l, j) => text(l, M + 12, y - 13 - j * 9.5, 7.8, font, INK));
  }

  // ---------- fixed bottom block: upgrade, fingerprint, about, footer ----------
  const up = 122;
  page.drawRectangle({ x: M, y: up, width: W, height: 46, color: rgb(...NAVY), opacity: 0.05, borderColor: rgb(...NAVY), borderWidth: 0.6 });
  const siteW = bold.widthOfTextAtSize(PDF_UPGRADE.site, 10);
  text(PDF_UPGRADE.title, M + 12, up + 32, 9, bold, NAVY);
  clampLines(PDF_UPGRADE.body, font, 7.2, W - siteW - 44, 2).forEach((l, i) => text(l, M + 12, up + 20 - i * 9, 7.2, font, INK));
  text(PDF_UPGRADE.site, M + W - siteW - 12, up + 19, 10, bold, TEAL);

  const fp = 94;
  page.drawRectangle({ x: M, y: fp, width: W, height: 21, color: rgb(0.97, 0.975, 0.98), borderColor: rgb(...LINE), borderWidth: 0.5 });
  text('FILE FINGERPRINT (SHA-256): IDENTIFIES THIS FILE, NOT A SEAL', M + 10, fp + 12.5, 5.8, bold, GREY);
  text(r.sha256, M + 10, fp + 4.5, 7, mono, INK);
  text(`${(r.bytes / 1024).toFixed(1)} KB`, M + W - 10 - font.widthOfTextAtSize(`${(r.bytes / 1024).toFixed(1)} KB`, 6.5), fp + 4.5, 6.5, font, GREY);

  let ay = 84;
  for (const l of clampLines(PDF_ABOUT(RULES_VERSION, CHECKER_VERSION), font, 6.4, W, 4)) {
    text(l, M, ay, 6.4, font, GREY);
    ay -= 7.8;
  }

  page.drawLine({ start: { x: M, y: 46 }, end: { x: M + W, y: 46 }, thickness: 0.5, color: rgb(...LINE) });
  text(one(FOOTER_NOTE, bold, 7, W), M, 35, 7, bold, GREY);
  text(DISCLAIMER, M, 25, 7, font, GREY);
  const made = `Made with the free ${BRAND} checker - ${PDF_UPGRADE.site}`;
  text(made, 612 - M - font.widthOfTextAtSize(made, 7), 25, 7, font, GREY);
  return doc.save();
}

/** For tests: page count of a PDF, and a standard font to measure with. */
export async function pageCount(bytes: Uint8Array): Promise<number> {
  return (await PDFDocument.load(bytes)).getPageCount();
}
export async function helvetica(): Promise<PDFFont> {
  return (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
}
