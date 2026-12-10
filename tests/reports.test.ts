import { describe, expect, it } from 'vitest';
import { content, boardRules } from '../src/content';
import { addReflection, loadSession, updateNotePermissions } from '../src/db/repo';
import { buildJourneyContext } from '../src/reports/journeyContext';
import {
  addFacilitatorEdit, contextHash, finalizeReport, generateReport, isStale, listReports,
} from '../src/reports/store';
import { buildReportDocument } from '../src/reports/document';
import { buildAiContext, serializeAiContext } from '../src/ai/contextBuilder';
import { buildDemoSession } from '../scripts/demo-session';
import { makeCtx } from './helpers';

const deps = { content, rules: boardRules };
const text = (blocks: unknown) => JSON.stringify(blocks);

async function demo() {
  const ctx = makeCtx();
  const d = await buildDemoSession(ctx);
  const bundle = (await loadSession(ctx, d.sessionId))!;
  return { ctx, ...d, bundle };
}

describe('journey context + statistics from a real journal', () => {
  it('counts the demo journey correctly', async () => {
    const { bundle, anna } = await demo();
    const c = buildJourneyContext(bundle, anna.id, 'facilitator', deps);
    // Anna: 4 (blocked), 6 (entry 1→6), [5 voided], 3 → 9, cell 50, 4 → 54→68
    expect(c.stats).toMatchObject({
      totalRolls: 4, entryAttempts: 2, failedEntryAttempts: 1, symbolicEntryEvents: 1,
      gameplayVisits: 5, uniqueCells: 5, confirmedArrows: 1, manualPositionRecords: 1, cancelledEvents: 1,
      participantStatus: 'completed', journeyComplete: true, highestCellAfterEntry: 68,
    });
    expect(c.steps.map((s) => s.gameplayCells)).toEqual([[], [6], [9], [50], [54, 68]]);
    expect(c.cancelled).toHaveLength(1);
    expect(c.completeness).toBe('completed');
    expect(c.journeyStatus).toBe('COMPLETED');
    expect(c.stats.pauseDurationMs).toBe(10 * 60_000);
    expect(c.intents.map((i) => i.kind)).toEqual(['intermediate', 'final']);
    expect(c.stats.selfAssessment.find((a) => a.key === 'intentClarity')).toMatchObject({ before: 3, after: 7, diff: 4 });
    expect(c.stats.selfAssessment.find((a) => a.key === 'innerConfidence')!.diff).toBeNull();
  });
});

describe('privacy in reports', () => {
  it('participant report excludes private, facilitator-only notes, facilitator intent comments and other participants', async () => {
    const { bundle, anna } = await demo();
    const c = buildJourneyContext(bundle, anna.id, 'participant', deps);
    const all = JSON.stringify(c);
    expect(all).toContain('начинаю заново');
    expect(all).toContain('Стрела 54→68'); // visibility "participant"
    expect(all).not.toContain('боюсь разочаровать'); // private
    expect(all).not.toContain('долго молчала'); // facilitator-only
    expect(all).not.toContain('Важный поворот'); // facilitator comment on intent
    expect(all).not.toContain('Борис'); // other participant
    expect(all).not.toContain('брат не звонит');
  });

  it('facilitator report includes facilitator notes but not private notes or the other participant', async () => {
    const { bundle, anna } = await demo();
    const all = JSON.stringify(buildJourneyContext(bundle, anna.id, 'facilitator', deps));
    expect(all).toContain('долго молчала');
    expect(all).toContain('Важный поворот');
    expect(all).not.toContain('боюсь разочаровать');
    expect(all).not.toContain('брат не звонит');
  });

  it('private note appears only where the author consented', async () => {
    const { ctx, sessionId, anna } = await demo();
    const b = (await loadSession(ctx, sessionId))!;
    const priv = b.reflections.find((r) => r.visibility === 'private')!;
    await updateNotePermissions(ctx, priv.id, { ...priv.permissions, facilitatorReport: 'include' }, true);
    const b2 = (await loadSession(ctx, sessionId))!;
    expect(JSON.stringify(buildJourneyContext(b2, anna.id, 'facilitator', deps))).toContain('боюсь разочаровать');
    expect(JSON.stringify(buildJourneyContext(b2, anna.id, 'participant', deps))).not.toContain('боюсь разочаровать');
    expect(serializeAiContext(buildAiContext(buildJourneyContext(b2, anna.id, 'facilitator', deps)))).not.toContain('боюсь разочаровать');
  });

  it('PDF rendering drops notes not allowed for PDF', async () => {
    const { ctx, sessionId, anna } = await demo();
    const b = (await loadSession(ctx, sessionId))!;
    const n = b.reflections.find((r) => r.text.startsWith('Чувствую'))!;
    await updateNotePermissions(ctx, n.id, { ...n.permissions, pdf: 'exclude' });
    const r = await generateReport(ctx, deps, sessionId, anna.id, 'participant');
    expect(text(buildReportDocument(r, { format: 'full', target: 'screen' }))).toContain('начинаю заново');
    expect(text(buildReportDocument(r, { format: 'full', target: 'pdf' }))).not.toContain('начинаю заново');
  });
});

describe('report versioning', () => {
  it('creates immutable versions, appends edits, finalizes, detects staleness and regenerates', async () => {
    const { ctx, sessionId, anna } = await demo();
    const v1 = await generateReport(ctx, deps, sessionId, anna.id, 'facilitator');
    expect(v1).toMatchObject({ versionNumber: 1, status: 'draft', completeness: 'completed', generator: 'local-deterministic', model: 'none' });
    const b = (await loadSession(ctx, sessionId))!;
    expect(isStale(v1, b, deps)).toBe(false);

    const e1 = await addFacilitatorEdit(ctx, v1.id, 'conclusions', 'Черновик выводов');
    const e2 = await addFacilitatorEdit(ctx, v1.id, 'conclusions', 'Выводы v2');
    expect(e2.facilitatorEdits.map((e) => e.text)).toEqual(['Черновик выводов', 'Выводы v2']);
    expect(e2.structuredOutput).toEqual(v1.structuredOutput);
    expect(e1.inputHash).toBe(v1.inputHash);
    await finalizeReport(ctx, v1.id);
    await expect(addFacilitatorEdit(ctx, v1.id, 'commentary', 'x')).rejects.toThrow(/Финальная/);

    // journal changes → stale
    await addReflection(ctx, { sessionId, participantId: anna.id, eventId: null, authorRole: 'player', text: 'Новая мысль после игры', visibility: 'group' });
    const b2 = (await loadSession(ctx, sessionId))!;
    expect(isStale(v1, b2, deps)).toBe(true);
    const v2 = await generateReport(ctx, deps, sessionId, anna.id, 'facilitator');
    expect(v2.versionNumber).toBe(2);
    expect(isStale(v2, b2, deps)).toBe(false);
    const history = await listReports(ctx, anna.id, 'facilitator');
    expect(history.map((r) => [r.versionNumber, r.status])).toEqual([[2, 'draft'], [1, 'final']]);
    // a private note does not make the participant report stale
    const p1 = await generateReport(ctx, deps, sessionId, anna.id, 'participant');
    await addReflection(ctx, { sessionId, participantId: anna.id, eventId: null, authorRole: 'player', text: 'секрет', visibility: 'private' });
    expect(isStale(p1, (await loadSession(ctx, sessionId))!, deps)).toBe(false);
  });

  it('marks an early-finished journey as Incomplete Journey', async () => {
    const { ctx, sessionId, boris } = await demo();
    const r = await generateReport(ctx, deps, sessionId, boris.id, 'participant');
    expect(r.completeness).toBe('incomplete');
    expect(text(buildReportDocument(r, { format: 'short', target: 'screen' }))).toContain('Incomplete Journey Report');
  });

  it('labels reports as deterministic summaries, not AI', async () => {
    const { ctx, sessionId, anna } = await demo();
    const r = await generateReport(ctx, deps, sessionId, anna.id, 'participant');
    const doc = text(buildReportDocument(r, { format: 'full', target: 'screen' }));
    expect(doc).toContain('Детерминированная сводка');
    expect(doc).toContain('Не формировалась');
    const short = buildReportDocument(r, { format: 'short', target: 'screen' });
    expect(short.length).toBeLessThan(buildReportDocument(r, { format: 'full', target: 'screen' }).length);
  });
});

describe('AI context', () => {
  it('is reproducible for the same journal revision', async () => {
    const { bundle, anna } = await demo();
    const a = serializeAiContext(buildAiContext(buildJourneyContext(bundle, anna.id, 'participant', deps)));
    const b = serializeAiContext(buildAiContext(buildJourneyContext(structuredClone(bundle), anna.id, 'participant', deps)));
    expect(a).toBe(b);
    // two independent identical runs produce the same hash
    const other = await demo();
    const c = buildJourneyContext(other.bundle, other.anna.id, 'participant', deps);
    expect(contextHash(c)).toBe(contextHash(buildJourneyContext(bundle, anna.id, 'participant', deps)));
  });

  it('contains all three theme categories, confirmed/manual distinctions and consent, without private data', async () => {
    const { bundle, anna } = await demo();
    const ai = buildAiContext(buildJourneyContext(bundle, anna.id, 'participant', deps));
    expect(ai.schema).toBe('leela-ai-context');
    expect(ai.categories.intentCategory).toBe('career');
    expect(ai.categories.philosophicalThemes.knowledge_discipline).toBe(2); // cells 50 and 54
    expect(ai.categories.symbolicEntryThemes.identity_illusion).toBe(1);
    expect(ai.categories.discussionThemes.spirituality).toBe(1);
    expect(ai.chronology.map((c) => c.transitionStatus)).toEqual(['no_move', 'none', 'none', 'manual_position', 'confirmed']);
    expect(ai.intentEvolution.recordedFacts.records).toHaveLength(2);
    expect(ai.consent.externalLLMAllowed).toBe(false);
    const s = JSON.stringify(ai);
    expect(s).not.toContain('боюсь разочаровать');
    expect(s).not.toContain('Борис');
    expect(ai.missingInformation).toContain('historicalContext');
  });

  it('excludes notes whose author disallowed AI analysis', async () => {
    const { ctx, sessionId, anna } = await demo();
    const b = (await loadSession(ctx, sessionId))!;
    const n = b.reflections.find((r) => r.text.startsWith('Чувствую'))!;
    await updateNotePermissions(ctx, n.id, { ...n.permissions, ai: 'exclude' });
    const b2 = (await loadSession(ctx, sessionId))!;
    expect(JSON.stringify(buildAiContext(buildJourneyContext(b2, anna.id, 'participant', deps)))).not.toContain('начинаю заново');
  });
});
