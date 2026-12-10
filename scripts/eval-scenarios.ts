/**
 * Synthetic evaluation scenarios (Stage D9). All names and texts are invented.
 */
import {
  createSession, endSession, loadSession, recordRoll, setFinalIntent, startSession, type RepoContext,
} from '../src/db/repo';
import type { EvalScenario } from '../src/ai/eval/evaluate';
import { buildDemoSession } from './demo-session';

type Ctx = RepoContext & { tick(ms: number): void };

async function individual(ctx: Ctx, name: string, intent: string, rolls: number[], opts: { end: boolean; finalSame?: boolean }) {
  const { session, participants: [p] } = await createSession(ctx, {
    title: `Синтетика: ${name}`, mode: 'individual',
    participants: [{ displayName: name, initialIntent: intent, intentCategory: 'other' }],
  });
  await startSession(ctx, session.id);
  for (const d of rolls) { await recordRoll(ctx, session.id, p.id, d); ctx.tick(60_000); }
  if (opts.end) await endSession(ctx, session.id);
  if (opts.finalSame) await setFinalIntent(ctx, session.id, p.id, { newIntent: intent, confirmedByParticipant: true });
  return { bundle: (await loadSession(ctx, session.id))!, pid: p.id };
}

export async function buildEvalScenarios(ctx: Ctx): Promise<EvalScenario[]> {
  const demo = await buildDemoSession(ctx);
  const demoBundle = (await loadSession(ctx, demo.sessionId))!;
  const unchanged = await individual(ctx, 'Вера (синтетика)', 'Понять, что мне мешает отдыхать', [6, 3, 4, 2], { end: true, finalSame: true });
  const noFinal = await individual(ctx, 'Глеб (синтетика)', 'Разобраться с выбором переезда', [2, 6, 5, 1], { end: true });
  const interim = await individual(ctx, 'Дина (синтетика)', 'Найти опору в сложный период', [6, 4], { end: false });
  return [
    { id: 'completed-with-change', description: 'Групповая сессия: путь завершён, запрос уточнялся, есть финальный запрос, приватные и проводниковые заметки', bundle: demoBundle, participantId: demo.anna.id, audiences: ['facilitator', 'participant'] },
    { id: 'incomplete-early-finish', description: 'Групповая сессия: участник завершил путь досрочно, финальный запрос с открытым вопросом', bundle: demoBundle, participantId: demo.boris.id, audiences: ['facilitator', 'participant'] },
    { id: 'unchanged-intent', description: 'Индивидуальная сессия: запрос не менялся (финальная формулировка совпадает с исходной)', bundle: unchanged.bundle, participantId: unchanged.pid, audiences: ['facilitator', 'participant'] },
    { id: 'no-final-intent', description: 'Индивидуальная сессия окончена, финальный запрос не записан', bundle: noFinal.bundle, participantId: noFinal.pid, audiences: ['facilitator'] },
    { id: 'interim-in-progress', description: 'Индивидуальная сессия идёт (промежуточный отчёт)', bundle: interim.bundle, participantId: interim.pid, audiences: ['participant'] },
  ];
}
