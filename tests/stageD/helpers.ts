import { content, boardRules } from '../../src/content';
import { loadSession } from '../../src/db/repo';
import { buildAiContext } from '../../src/ai/contextBuilder';
import { buildJourneyContext } from '../../src/reports/journeyContext';
import { buildDemoSession } from '../../scripts/demo-session';
import { makeCtx } from '../helpers';

export const deps = { content, rules: boardRules };

export async function demoContexts() {
  const ctx = makeCtx();
  const d = await buildDemoSession(ctx);
  const bundle = (await loadSession(ctx, d.sessionId))!;
  const ai = (pid: string, audience: 'participant' | 'facilitator') => buildAiContext(buildJourneyContext(bundle, pid, audience, deps));
  return { ctx, ...d, bundle, ai };
}
