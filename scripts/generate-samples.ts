/**
 * Generates docs/samples/* from the fictional demo session (offline, deterministic).
 * Run: npm run samples
 */
import 'fake-indexeddb/auto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as hb from 'harfbuzzjs';
import { content, boardRules } from '../src/content';
import { openDb } from '../src/db/db';
import type { RepoContext } from '../src/db/repo';
import { exportData, loadSession } from '../src/db/repo';
import { generateReport, addFacilitatorEdit, approveAiReport } from '../src/reports/store';
import { generateAiReport } from '../src/reports/aiReport';
import { MockProvider } from '../src/ai/providers/mock';
import { buildReportDocument, type Block } from '../src/reports/document';
import { buildJourneyContext } from '../src/reports/journeyContext';
import { buildAiContext, serializeAiContext } from '../src/ai/contextBuilder';
import { reportToPdf } from '../src/pdf/exportPdf';
import type { HbApi } from '../src/pdf/renderPdf';
import { buildDemoSession } from './demo-session';

const OUT = 'docs/samples';
const deps = { content, rules: boardRules };

function toMarkdown(blocks: Block[]): string {
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  return blocks.map((b) => {
    switch (b.t) {
      case 'title': return `# ${b.text}`;
      case 'subtitle': return `_${b.text}_`;
      case 'h': return `## ${b.text}`;
      case 'p': return b.tone === 'warn' ? `> **${b.text}**` : b.text;
      case 'list': return b.items.map((x) => `- ${x}`).join('\n');
      case 'kv': return ['| | |', '|---|---|', ...b.rows.map(([k, v]) => `| ${cell(k)} | ${cell(v)} |`)].join('\n');
      case 'table': return [`| ${b.head.map(cell).join(' | ')} |`, `|${b.head.map(() => '---').join('|')}|`, ...b.rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n');
      case 'quote': return `> ${b.text}\n>\n> — ${b.by}`;
    }
  }).join('\n\n') + '\n';
}

async function main() {
  let t = Date.parse('2026-01-01T10:00:00.000Z');
  let n = 0;
  const ctx: RepoContext & { tick(ms: number): void } = {
    db: openDb('samples'), rules: boardRules, contentVersion: content.contentVersion,
    now: () => new Date(t), newId: () => `id-${++n}`, tick(ms) { t += ms; },
  };
  const { sessionId, anna } = await buildDemoSession(ctx);
  const fonts = {
    regular: new Uint8Array(readFileSync('public/fonts/NotoSans-Regular.ttf')),
    bold: new Uint8Array(readFileSync('public/fonts/NotoSans-Bold.ttf')),
    devanagari: new Uint8Array(readFileSync('public/fonts/NotoSansDevanagari-Regular.ttf')),
  };
  mkdirSync(OUT, { recursive: true });

  const pr = await generateReport(ctx, deps, sessionId, anna.id, 'participant');
  writeFileSync(`${OUT}/participant-report-short.md`, toMarkdown(buildReportDocument(pr, { format: 'short', target: 'screen', stale: false })));
  writeFileSync(`${OUT}/participant-report-full.pdf`, await reportToPdf(pr, { format: 'full', anonymize: false, stale: false }, fonts, hb as unknown as HbApi));
  writeFileSync(`${OUT}/participant-report-full-anonymized.pdf`, await reportToPdf(pr, { format: 'full', anonymize: true, stale: false }, fonts, hb as unknown as HbApi));

  let fr = await generateReport(ctx, deps, sessionId, anna.id, 'facilitator');
  fr = await addFacilitatorEdit(ctx, fr.id, 'recommendations', 'Демо: на следующей встрече вернуться к теме страха разочаровать близких.');
  writeFileSync(`${OUT}/facilitator-report-short.md`, toMarkdown(buildReportDocument(fr, { format: 'short', target: 'screen', stale: false })));
  writeFileSync(`${OUT}/facilitator-report-full.pdf`, await reportToPdf(fr, { format: 'full', anonymize: false, stale: false }, fonts, hb as unknown as HbApi));
  writeFileSync(`${OUT}/report-version-facilitator.json`, JSON.stringify(fr, null, 2) + '\n');

  const bundle = (await loadSession(ctx, sessionId))!;
  for (const aud of ['participant', 'facilitator'] as const) {
    writeFileSync(`${OUT}/ai-context-${aud}.json`, serializeAiContext(buildAiContext(buildJourneyContext(bundle, anna.id, aud, deps))) + '\n');
  }
  // Stage D8: AI report version produced by the Mock provider (not AI)
  const ar = await generateAiReport(ctx, deps, sessionId, anna.id, 'facilitator', new MockProvider());
  writeFileSync(`${OUT}/ai-report-mock-facilitator-full.md`, toMarkdown(buildReportDocument(ar, { format: 'full', target: 'screen', stale: false })));
  // Stage D10.4: participant AI report — pending facilitator review, then approved
  const apr = await generateAiReport(ctx, deps, sessionId, anna.id, 'participant', new MockProvider());
  writeFileSync(`${OUT}/ai-report-mock-participant-needs-review.md`, toMarkdown(buildReportDocument(apr, { format: 'full', target: 'screen', stale: false })));
  const approved = await approveAiReport(ctx, apr.id, 'Демо: отчёт прочитан проводником целиком.');
  writeFileSync(`${OUT}/ai-report-mock-participant-approved.md`, toMarkdown(buildReportDocument(approved, { format: 'full', target: 'screen', stale: false })));
  writeFileSync(`${OUT}/demo-session-export.json`, JSON.stringify(await exportData(ctx), null, 2) + '\n');
  console.log('Samples written to', OUT);
}
void main();
