import 'regenerator-runtime/runtime.js'; // required by @pdf-lib/fontkit
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { Block } from '../reports/document';

/**
 * Local PDF renderer (Stage C §7). Runs fully offline.
 *
 * - Cyrillic, Latin and IAST: real text in embedded Noto Sans (subset).
 * - Devanagari: shaped by HarfBuzz (correct conjuncts and vowel reordering) and
 *   drawn as vector outlines, with an invisible text layer so it stays
 *   searchable / copyable. pdf-lib alone cannot shape Indic scripts.
 * - "Page N of M" footer on every page.
 */

export interface PdfFonts {
  regular: Uint8Array;
  bold: Uint8Array;
  devanagari: Uint8Array;
}

/** Minimal HarfBuzz surface we use (harfbuzzjs v1 API). */
export interface HbApi {
  Blob: new (data: ArrayBuffer) => unknown;
  Face: new (blob: unknown) => { upem: number };
  Font: new (face: unknown) => { glyphToPath(gid: number): string };
  Buffer: new () => {
    addText(text: string): void;
    guessSegmentProperties(): void;
    getGlyphInfos(): { codepoint: number }[];
    getGlyphPositions(): { xAdvance: number; xOffset: number; yOffset: number }[];
  };
  shape(font: unknown, buffer: unknown): void;
}

export interface PdfOptions {
  /** Left footer text, e.g. "LEELA AI · Участник A1B2 · версия 3". */
  footer: string;
  pageLabel: (n: number, total: number) => string;
  title: string;
}

const A4: [number, number] = [595.28, 841.89];
const M = { left: 50, right: 50, top: 56, bottom: 60 };
const WIDTH = A4[0] - M.left - M.right;
const BLACK = rgb(0.1, 0.1, 0.15);
const MUTED = rgb(0.38, 0.38, 0.45);
const WARN = rgb(0.55, 0.32, 0);
const ACCENT = rgb(0.23, 0.23, 0.42);
const LINE = rgb(0.82, 0.82, 0.88);

const DEVA = /[\u0900-\u097F\u1CD0-\u1CFF\uA8E0-\uA8FF\u200C\u200D]+/g;
const IS_DEVA = /[\u0900-\u097F\u1CD0-\u1CFF\uA8E0-\uA8FF\u200C\u200D]/;

interface Seg { text: string; deva: boolean }

function segments(text: string): Seg[] {
  const out: Seg[] = [];
  let last = 0;
  for (const m of text.matchAll(DEVA)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index), deva: false });
    out.push({ text: m[0], deva: true });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), deva: false });
  return out;
}

export async function renderPdf(blocks: Block[], fonts: PdfFonts, hb: HbApi, opts: PdfOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(opts.title);
  doc.setCreator('LEELA AI (local)');
  doc.setProducer('LEELA AI (pdf-lib, HarfBuzz)');
  // Fixed dates keep the file reproducible for the same report version.
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  const regular = await doc.embedFont(fonts.regular, { subset: true });
  const bold = await doc.embedFont(fonts.bold, { subset: true });
  const devaText = await doc.embedFont(fonts.devanagari, { subset: false });
  const supported = new Set([...regular.getCharacterSet(), ...bold.getCharacterSet()]);

  const devaBytes = fonts.devanagari.slice().buffer;
  const hbFace = new hb.Face(new hb.Blob(devaBytes));
  const hbFont = new hb.Font(hbFace);
  const upem = hbFace.upem;
  const shapeCache = new Map<string, { gid: number; xa: number; xo: number; yo: number }[]>();
  const shape = (text: string) => {
    let g = shapeCache.get(text);
    if (!g) {
      const buf = new hb.Buffer();
      buf.addText(text);
      buf.guessSegmentProperties();
      hb.shape(hbFont, buf);
      const pos = buf.getGlyphPositions();
      g = buf.getGlyphInfos().map((info, i) => ({ gid: info.codepoint, xa: pos[i].xAdvance, xo: pos[i].xOffset, yo: pos[i].yOffset }));
      shapeCache.set(text, g);
    }
    return g;
  };
  const pathCache = new Map<number, string>();
  const glyphPath = (gid: number) => {
    let p = pathCache.get(gid);
    if (p === undefined) {
      // Font units are y-up, SVG paths are y-down: mirror y.
      p = hbFont.glyphToPath(gid).replace(/([MLQCZ])([^MLQCZ]*)/g, (_, c: string, args: string) =>
        c + args.trim().split(/[ ,]+/).filter(Boolean).map((n, i) => (i % 2 ? -Number(n) : Number(n))).join(' '));
      pathCache.set(gid, p);
    }
    return p;
  };

  /** Drops characters no embedded font can draw (e.g. emoji), keeps Devanagari for HarfBuzz. */
  const clean = (s: string) => [...s.replace(/\t/g, ' ')].map((ch) => {
    const cp = ch.codePointAt(0)!;
    return cp === 10 || IS_DEVA.test(ch) || supported.has(cp) ? ch : '';
  }).join('');

  const widthOf = (text: string, font: PDFFont, size: number) => segments(text).reduce((w, s) =>
    w + (s.deva ? shape(s.text).reduce((a, g) => a + g.xa, 0) * size / upem : font.widthOfTextAtSize(s.text, size)), 0);

  // ---- page management ----
  let page!: PDFPage;
  let y = 0;
  const pages: PDFPage[] = [];
  const newPage = () => {
    page = doc.addPage(A4);
    pages.push(page);
    y = A4[1] - M.top;
  };
  newPage();
  const ensure = (h: number) => { if (y - h < M.bottom) newPage(); };

  const drawLine = (text: string, x: number, baseline: number, font: PDFFont, size: number, color: RGB) => {
    let cx = x;
    for (const s of segments(text)) {
      if (!s.deva) {
        page.drawText(s.text, { x: cx, y: baseline, size, font, color });
        cx += font.widthOfTextAtSize(s.text, size);
      } else {
        const scale = size / upem;
        // invisible, extractable text layer
        page.drawText(s.text, { x: cx, y: baseline, size, font: devaText, opacity: 0 });
        for (const g of shape(s.text)) {
          const path = glyphPath(g.gid);
          if (path) page.drawSvgPath(path, { x: cx + g.xo * scale, y: baseline + g.yo * scale, scale, color, borderWidth: 0 });
          cx += g.xa * scale;
        }
      }
    }
  };

  /** Greedy word wrap; very long words are broken by characters. */
  const wrap = (text: string, font: PDFFont, size: number, width: number): string[] => {
    const lines: string[] = [];
    for (const para of clean(text).split('\n')) {
      let line = '';
      for (const word of para.split(/(?<=\s)/)) {
        const candidate = line + word;
        if (widthOf(candidate.trimEnd(), font, size) <= width) { line = candidate; continue; }
        if (line) lines.push(line.trimEnd());
        line = '';
        let w = word;
        while (widthOf(w.trimEnd(), font, size) > width) {
          let cut = w.length - 1;
          while (cut > 1 && widthOf(w.slice(0, cut), font, size) > width) cut--;
          lines.push(w.slice(0, cut));
          w = w.slice(cut);
        }
        line = w;
      }
      lines.push(line.trimEnd());
    }
    return lines;
  };

  const paragraph = (text: string, opt: { font?: PDFFont; size?: number; color?: RGB; indent?: number; gapAfter?: number } = {}) => {
    const font = opt.font ?? regular;
    const size = opt.size ?? 10;
    const lh = size * 1.45;
    const x = M.left + (opt.indent ?? 0);
    for (const l of wrap(text, font, size, WIDTH - (opt.indent ?? 0))) {
      ensure(lh);
      y -= lh;
      drawLine(l, x, y + size * 0.3, font, size, opt.color ?? BLACK);
    }
    y -= opt.gapAfter ?? 4;
  };

  const table = (head: string[] | null, rows: string[][], colFrac?: number[]) => {
    const n = (head ?? rows[0] ?? []).length;
    if (!n) return;
    const size = 8.5;
    const lh = size * 1.4;
    const pad = 3;
    let widths: number[];
    if (colFrac) widths = colFrac.map((f) => f * WIDTH);
    else {
      // Each column gets at least its widest word (headers in bold); the rest is shared by content length.
      const cols = Array.from({ length: n }, (_, i) => [head?.[i] ?? '', ...rows.map((r) => r[i] ?? '')]);
      const minW = cols.map((c, i) => pad * 2 + Math.max(...c.flatMap((cell, j) =>
        clean(cell).split(/\s+/).map((w) => widthOf(w, j === 0 && head ? bold : regular, size))), 8) + (i === 0 ? 0 : 0));
      const want = cols.map((c) => Math.min(60, Math.max(...c.map((x) => x.length))));
      const free = Math.max(0, WIDTH - minW.reduce((a, b) => a + b, 0));
      const totalWant = want.reduce((a, b) => a + b, 0) || 1;
      widths = minW.map((m, i) => m + (free * want[i]) / totalWant);
      const sum = widths.reduce((a, b) => a + b, 0);
      if (sum > WIDTH) widths = widths.map((w) => (w * WIDTH) / sum);
    }
    const drawRow = (cells: string[], font: PDFFont, fill?: RGB) => {
      const wrapped = cells.map((c, i) => wrap(c ?? '', font, size, widths[i] - pad * 2));
      const h = Math.max(...wrapped.map((w) => w.length)) * lh + pad * 2;
      if (y - h < M.bottom) {
        newPage();
        if (head && font !== bold) drawRow(head, bold, rgb(0.93, 0.93, 0.97));
      }
      if (fill) page.drawRectangle({ x: M.left, y: y - h, width: WIDTH, height: h, color: fill });
      let x = M.left;
      wrapped.forEach((ls, i) => {
        ls.forEach((l, j) => drawLine(l, x + pad, y - pad - (j + 1) * lh + size * 0.35, font, size, BLACK));
        x += widths[i];
      });
      page.drawLine({ start: { x: M.left, y: y - h }, end: { x: M.left + WIDTH, y: y - h }, thickness: 0.5, color: LINE });
      y -= h;
    };
    if (head) drawRow(head, bold, rgb(0.93, 0.93, 0.97));
    for (const r of rows) drawRow(r, regular);
    y -= 6;
  };

  for (const b of blocks) {
    switch (b.t) {
      case 'title':
        paragraph(b.text, { font: bold, size: 17, color: ACCENT, gapAfter: 2 });
        break;
      case 'subtitle':
        paragraph(b.text, { size: 11, color: MUTED, gapAfter: 6 });
        break;
      case 'h': {
        // keep heading with at least ~3 lines of what follows
        ensure(13 * 1.45 + 40);
        y -= 8;
        paragraph(b.text, { font: bold, size: 13, color: ACCENT, gapAfter: 2 });
        page.drawLine({ start: { x: M.left, y: y + 1 }, end: { x: M.left + WIDTH, y: y + 1 }, thickness: 0.6, color: LINE });
        y -= 4;
        break;
      }
      case 'p':
        paragraph(b.text, { color: b.tone === 'muted' ? MUTED : b.tone === 'warn' ? WARN : BLACK, size: b.tone === 'muted' ? 9 : 10 });
        break;
      case 'list':
        for (const it of b.items) paragraph(`•  ${it}`, { indent: 6, gapAfter: 1 });
        y -= 3;
        break;
      case 'kv':
        table(null, b.rows.map(([k, v]) => [k, v]), [0.32, 0.68]);
        break;
      case 'table':
        table(b.head, b.rows);
        break;
      case 'quote': {
        const top = y;
        const startPage = page;
        paragraph(`«${b.text}»`, { indent: 12, gapAfter: 0 });
        paragraph(`— ${b.by}`, { indent: 12, size: 8.5, color: MUTED, gapAfter: 6 });
        if (page === startPage) {
          page.drawLine({ start: { x: M.left + 3, y: top - 2 }, end: { x: M.left + 3, y: y + 6 }, thickness: 2, color: LINE });
        }
        break;
      }
    }
  }

  const total = pages.length;
  pages.forEach((p, i) => {
    page = p;
    const label = opts.pageLabel(i + 1, total);
    const size = 8;
    drawLine(clean(opts.footer), M.left, 30, regular, size, MUTED);
    drawLine(label, A4[0] - M.right - widthOf(label, regular, size), 30, regular, size, MUTED);
  });

  return doc.save({ useObjectStreams: false });
}
