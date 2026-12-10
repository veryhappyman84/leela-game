import { loadServerConfig, type ServerConfig } from '../../server/config';
import { pseudonymize } from '../../src/ai/privacy';
import { buildAiContext } from '../../src/ai/contextBuilder';
import { buildJourneyContext } from '../../src/reports/journeyContext';
import { loadSession, updateParticipant } from '../../src/db/repo';
import { MockProvider } from '../../src/ai/providers/mock';
import { demoContexts, deps } from '../stageD/helpers';

export const SECRET_OPENAI = 'sk-test-OPENAI-SECRET-123';
export const SECRET_ANTHROPIC = 'sk-ant-test-ANTHROPIC-SECRET-456';
export const TOKEN = 'gateway-token-for-tests';

/** Everything enabled with fake keys + prices — only fakes are ever called. */
export function openConfig(extra: Record<string, string> = {}): ServerConfig {
  return loadServerConfig({
    LEELA_GATEWAY_TOKEN: TOKEN, LEELA_EXTERNAL_PROVIDERS_ENABLED: 'true', LEELA_PAID_API_APPROVED: 'true',
    LEELA_OPENAI_ENABLED: 'true', LEELA_OPENAI_MODEL: 'test-openai-model', OPENAI_API_KEY: SECRET_OPENAI,
    LEELA_OPENAI_PRICE_INPUT_PER_MTOK: '1', LEELA_OPENAI_PRICE_OUTPUT_PER_MTOK: '2',
    LEELA_ANTHROPIC_ENABLED: 'true', LEELA_ANTHROPIC_MODEL: 'test-anthropic-model', ANTHROPIC_API_KEY: SECRET_ANTHROPIC,
    LEELA_ANTHROPIC_PRICE_INPUT_PER_MTOK: '1', LEELA_ANTHROPIC_PRICE_OUTPUT_PER_MTOK: '2',
    LEELA_OLLAMA_ENABLED: 'true', LEELA_OLLAMA_MODEL: 'test-local-model',
    ...extra,
  });
}

/** Demo context for Anna, pseudonymised (as the app sends it), participant consent on. */
export async function sentContext(audience: 'participant' | 'facilitator' = 'participant', consent = true) {
  const d = await demoContexts();
  if (consent) await updateParticipant(d.ctx, d.anna.id, { consentAI: true });
  const bundle = (await loadSession(d.ctx, d.sessionId))!;
  const full = buildAiContext(buildJourneyContext(bundle, d.anna.id, audience, deps));
  const borisCtx = pseudonymize(buildAiContext(buildJourneyContext(bundle, d.boris.id, audience, deps)), bundle).context;
  return { ...d, bundle, full, context: pseudonymize(full, bundle).context, borisCtx };
}

/** A valid model answer for a request, produced by the mock from the structured input. */
export async function mockAnswer(structuredInput: unknown, task: string): Promise<string> {
  return (await new MockProvider().generate({ promptId: task, promptVersion: 't', messages: [], outputSchema: 'x', temperature: 0, maxOutputTokens: 1, structuredInput })).text;
}
