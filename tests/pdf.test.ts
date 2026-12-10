// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as hb from 'harfbuzzjs';
import 'fake-indexeddb/auto';
import { content, boardRules } from '../src/content';
import { generateReport } from '../src/reports/store';
import { reportToPdf } from '../src/pdf/exportPdf';
import { generateAiReport } from '../src/reports/aiReport';
import { MockProvider } from '../src/ai/providers/mock';
import { renderPdf, type HbApi } from '../src/pdf/renderPdf';
import { addReflection } from '../src/db/repo';
import { buildDemoSession } from '../scripts/demo-session';
import { makeCtx } from './helpers';

const fonts = {
  regular: new Uint8Array(readFileSync('public/fonts/NotoSans-Regular.ttf')),
  bold: new Uint8Array(readFileSync('public/fonts/NotoSans-Bold.ttf')),
  devanagari: new Uint8Array(readFileSync('public/fonts/NotoSansDevanagari-Regular.ttf')),
};
const hbApi = hb as unknown as HbApi;
const deps = { content, rules: boardRules };
const dir = mkdtempSync(path.join(tmpdir(), 'leela-pdf-'));

function pdfText(bytes: Uint8Array, name: string) {
  const f = path.join(dir, name);
  writeFileSync(f, bytes);
  return { file: f, text: execFileSync('pdftotext', ['-layout', f, '-']).toString('utf8') };
}
const pageCount = (file: string) => Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [file]).toString())![1]);

const hasPoppler = (() => { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();

describe.skipIf(!hasPoppler)('PDF export', () => {
  it('renders a full report with Cyrillic, IAST, Devanagari layer and page numbers', async () => {
    const ctx = makeCtx();
    const { sessionId, anna } = await buildDemoSession(ctx);
    const report = await generateReport(ctx, deps, sessionId, anna.id, 'participant');
    const bytes = await reportToPdf(report, { format: 'full', anonymize: false, stale: false }, fonts, hbApi);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const { file, text } = pdfText(bytes, 'full.pdf');
    const pages = pageCount(file);
    expect(pages).toBeGreaterThan(1);
    expect(text).toContain('Отчёт участника');
    expect(text).toContain('Анна (демо)');
    expect(text).toContain('Понять, куда двигаться в профессии');
    expect(text).toContain('Bhaktiloka');
    expect(text).toContain('Vaikuṇṭhaloka');
    expect(text).toContain(`Стр. 1 из ${pages}`);
    expect(text).toContain(`Стр. ${pages} из ${pages}`);
    expect(text).toContain('Детерминированная сводка');
    expect(text).not.toContain('боюсь разочаровать');
    expect(text).not.toContain('долго молчала');
  });

  it('renders an AI report version with labelled hypotheses and the Mock banner', async () => {
    const ctx = makeCtx();
    const { sessionId, anna } = await buildDemoSession(ctx);
    const report = await generateAiReport(ctx, deps, sessionId, anna.id, 'participant', new MockProvider());
    const { text } = pdfText(await reportToPdf(report, { format: 'full', anonymize: false, stale: false }, fonts, hbApi), 'ai.pdf');
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).toContain('Гипотезы ИИ, а не факты');
    expect(flat).toContain('Тестовый ответ Mock-провайдера');
    expect(flat).not.toContain('боюсь разочаровать');
    expect(flat).not.toContain('долго молчала');
  });

  it('anonymizes the participant name on request', async () => {
    const ctx = makeCtx();
    const { sessionId, anna } = await buildDemoSession(ctx);
    const report = await generateReport(ctx, deps, sessionId, anna.id, 'facilitator');
    const { text } = pdfText(await reportToPdf(report, { format: 'short', anonymize: true, stale: false }, fonts, hbApi), 'anon.pdf');
    expect(text).not.toContain('Анна (демо)');
    expect(text).toMatch(/Участник [A-Z0-9]+/);
  });

  it('breaks long reports across pages and drops unsupported characters', async () => {
    const ctx = makeCtx();
    const { sessionId, anna } = await buildDemoSession(ctx);
    const long = 'Очень длинная заметка участника 🎲 с санскритом भक्तिलोक и IAST Ahaṃkāra. '.repeat(120);
    await addReflection(ctx, { sessionId, participantId: anna.id, eventId: null, authorRole: 'player', text: long.slice(0, 9999), visibility: 'group' });
    const report = await generateReport(ctx, deps, sessionId, anna.id, 'participant');
    const { file, text } = pdfText(await reportToPdf(report, { format: 'full', anonymize: false, stale: false }, fonts, hbApi), 'long.pdf');
    expect(pageCount(file)).toBeGreaterThan(3);
    // Text layer: pdftotext may decompose ṃ (U+1E43) into m + dot; compare without combining marks.
    expect(text.normalize('NFD').replace(/[\u0300-\u036f]/g, '')).toContain('Ahamkara');
    expect(text).not.toContain('🎲');
  });

  it('draws Devanagari as shaped outlines (visual check rendered to PNG)', async () => {
    const bytes = await renderPdf([{ t: 'p', text: 'Карточка 54: भक्तिलोक · वैकुण्ठलोक · क्षत्रिय · Bhaktiloka' }], fonts, hbApi,
      { title: 't', footer: 'LEELA AI', pageLabel: (n, total) => `Стр. ${n} из ${total}` });
    const { file, text } = pdfText(bytes, 'deva.pdf');
    expect(text).toContain('Карточка 54');
    execFileSync('pdftoppm', ['-r', '100', '-png', '-singlefile', file, path.join(dir, 'deva')]);
    expect(readFileSync(path.join(dir, 'deva.png')).length).toBeGreaterThan(1000);
  });
});
