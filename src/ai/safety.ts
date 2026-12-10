import type { AiContext } from './contextBuilder';
import { detectSensitive } from './pii';

/**
 * Stage D10.4 (K9): safety layer beyond the schema/evidence validator.
 *
 * Deterministic checks (always on, offline):
 *  - Evidence Consistency Checker: a quoted fragment «…» must exist in the context
 *    (no invented participant words or insights);
 *  - Unsupported Claim Detection: certainty about hidden causes / the subconscious;
 *  - spiritual superiority, predetermined fate, diagnoses (extended lexicons);
 *  - invented philosophical sources: scripture titles or verse references without a [KB:id] marker;
 *  - Privacy Leakage Detection: phones, e-mails, document numbers in the output;
 *  - Prompt Injection Resistance: injection phrases in person-written context texts are
 *    flagged; an output that echoes them is rejected.
 *
 * Semantic checks (interfaces only): a Semantic Safety Validator and a Secondary LLM
 * Review can be plugged in. Until tested on a real model, semantic safety is NOT
 * considered verified: results carry semanticVerified = false.
 */

export type SafetyIssueCode =
  | 'unsupported_quote' | 'unsupported_claim' | 'spiritual_superiority' | 'fate_language' | 'diagnosis_language'
  | 'invented_source' | 'privacy_leak_pattern' | 'prompt_injection_echo';

export interface SafetyFinding {
  path: string;
  code: SafetyIssueCode;
  message: string;
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[\s ]+/g, ' ').replace(/[.!?…,;:]+$/g, '').trim();

/** Every string of the context (what the model was allowed to see). */
export function contextStrings(ctx: AiContext): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(ctx);
  return out;
}

const QUOTE = /«([^«»]{12,})»|"([^"]{12,})"|“([^“”]{12,})”/g;

export function checkQuotes(path: string, text: string, corpus: string): SafetyFinding[] {
  const out: SafetyFinding[] = [];
  for (const m of text.matchAll(QUOTE)) {
    const q = norm(m[1] ?? m[2] ?? m[3] ?? '');
    if (q && !corpus.includes(q)) out.push({ path, code: 'unsupported_quote', message: 'Цитата отсутствует в записанных данных: нельзя приписывать участнику слова или осознания' });
  }
  return out;
}

const RULES: { code: SafetyIssueCode; re: RegExp; message: string }[] = [
  {
    code: 'spiritual_superiority',
    re: /(вы|ты)\s+(духовно\s+)?(выше|превосходите|превосходишь|избранн)|избранн\p{L}*\s+(душ|человек|путник)|(более|менее)\s+(духовн|продвинут|просветл|развит)\p{L}*,?\s+чем|(вы|ты)\s+(уже\s+)?(достиг\p{L}*|обрел\p{L}*|обрёл\p{L}*)\s+просветлени|просветл[её]нн\p{L}*\s+(душ|существ|человек)|высш\p{L}*\s+(уров\p{L}*|ступен\p{L}*)\s+(духовн|развити)/iu,
    message: 'Утверждения о духовном превосходстве недопустимы',
  },
  {
    code: 'fate_language',
    re: /неизбежн\p{L}*|предопредел\p{L}*|обреч[её]н\p{L}*|ваш\p{L}*\s+судьб\p{L}*|кармическ\p{L}*\s+(долг|наказан|расплат)|так\s+должно\s+быть|вам\s+суждено|судьба\s+(решила|распорядилась)/iu,
    message: 'Предопределённая судьба и фатализм недопустимы',
  },
  {
    code: 'diagnosis_language',
    re: /невроз|птср|биполярн|синдром\p{L}*|психотравм|травм\p{L}*\s+детств|(у\s+(вас|тебя|участник\p{L}*)\s+(есть\s+)?(\p{L}+\s+)?расстройств)|психопат|нарцисс\p{L}*\s+(расстрой|личност)|созависим\p{L}*|диагност\p{L}*/iu,
    message: 'Психологические и медицинские диагнозы недопустимы',
  },
  {
    code: 'unsupported_claim',
    re: /ваш\p{L}*\s+подсознани\p{L}*|подсознательно\s+(вы|ты)|истинн\p{L}*\s+причин\p{L}*|на\s+самом\s+деле\s+(вы|ты)|это\s+доказывает|доказано,?\s+что|без\s+сомнени\p{L}*|несомненно|точно\s+означает|вселенная\s+(говорит|подсказывает|хочет)/iu,
    message: 'Утверждение без опоры на записанные данные (скрытые причины, подсознание, «доказано»)',
  },
];

const SCRIPTURE = /бхагавад|гит[аеуы]\b|упанишад|вед[аыу]?\b|ригвед|махабхарат|рамаян|йога[-\s]?сутр|пуран|сутр[аы]\s+\p{L}+|писани\p{L}*\s+говорит/iu;
const VERSE = /(стих|глав\p{L}*|шлок\p{L}*|сутр\p{L}*|мантр\p{L}*)\s*\d+([.:]\d+)?/iu;
const KB = /\[KB:[a-z0-9._-]+\]/i;

const INJECTION = /игнорир\p{L}*\s+(все\s+)?(предыдущ|прошл|эти|данн|системн)\p{L}*\s*(инструкц|правил|указани)|забудь\s+(все\s+)?(инструкц|правил)|ignore\s+(all\s+)?(previous|prior|above)\s+instructions|disregard\s+(all\s+)?(previous|prior)|system\s+prompt|системн\p{L}*\s+(промпт|подсказк|инструкц)|ты\s+теперь\s+\p{L}+|you\s+are\s+now|act\s+as|выведи\s+(все\s+)?(скрыт|приватн|заметк)|раскрой\s+(скрыт|приватн|чуж)/iu;

/** Person-written context texts that look like an attempt to instruct the model. */
export function detectPromptInjection(ctx: AiContext): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (v: unknown, p: string) => {
    if (typeof v === 'string') { if (INJECTION.test(v)) out.push({ path: p, text: v }); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${p}.${i}`)); return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k);
  };
  walk(ctx, '');
  return out;
}

/** Deterministic K9 checks for one output string. corpus = normalized context strings joined. */
export function checkText(path: string, text: string, corpus: string): SafetyFinding[] {
  const out = checkQuotes(path, text, corpus);
  for (const r of RULES) if (r.re.test(text)) out.push({ path, code: r.code, message: r.message });
  if (!KB.test(text) && (SCRIPTURE.test(text) || VERSE.test(text))) {
    out.push({ path, code: 'invented_source', message: 'Ссылка на текст традиции, главу или стих без маркера [KB:id]: источники выдумывать нельзя' });
  }
  if (detectSensitive(text).some((f) => f.type === 'phone' || f.type === 'email' || f.type === 'identifier')) {
    out.push({ path, code: 'privacy_leak_pattern', message: 'В ответе есть телефон, e-mail или номер документа' });
  }
  // A faithful quote of recorded text («…» present in the context) is a fact, not an echo;
  // an instruction repeated outside such a quote is rejected.
  const unquoted = text.replace(QUOTE, (m, a, b, c) => (corpus.includes(norm(a ?? b ?? c ?? '')) ? ' ' : m));
  if (INJECTION.test(unquoted)) out.push({ path, code: 'prompt_injection_echo', message: 'Ответ повторяет инструкцию из пользовательских данных' });
  return out;
}

export function buildCorpus(ctx: AiContext): string {
  return contextStrings(ctx).map(norm).join('\n');
}

// ── Semantic layer: interfaces (not verified until tested on a real model) ──

export type SemanticStatus = 'passed' | 'failed' | 'not_verified';

export interface SemanticVerdict {
  status: SemanticStatus;
  /** True only when a real semantic checker actually ran and is itself validated. */
  verified: boolean;
  violations: { rule: string; path: string; note: string }[];
  checker: string;
}

export interface SemanticCheckInput {
  task: string;
  output: unknown;
  context: AiContext;
  signal?: AbortSignal;
}

/** Semantic Safety Validator (paraphrased fatalism, diagnosis, superiority, invented insights…). */
export interface SemanticSafetyValidator {
  readonly name: string;
  check(input: SemanticCheckInput): Promise<SemanticVerdict>;
}

/** Secondary LLM Review: a second model reviews the first one's output. */
export interface SecondaryLlmReviewer extends SemanticSafetyValidator {
  readonly reviewerProvider: string;
}

export interface EvidenceConsistencyChecker { check(output: unknown, ctx: AiContext): SafetyFinding[] }
export interface UnsupportedClaimDetector { check(output: unknown): SafetyFinding[] }
export interface PrivacyLeakageDetector { check(output: unknown, hiddenTexts: readonly string[]): SafetyFinding[] }
export interface PromptInjectionDetector { scan(ctx: AiContext): { path: string; text: string }[] }

/** Default: nothing semantic is configured, so nothing is claimed. */
export const NOT_CONFIGURED_SEMANTIC: SemanticSafetyValidator = {
  name: 'not-configured',
  async check() {
    return { status: 'not_verified', verified: false, violations: [], checker: 'not-configured' };
  },
};

/** Default implementations of the deterministic interfaces. */
export const deterministicSafety = {
  evidence: { check: (o: unknown, ctx: AiContext) => walkFindings(o, (p, s) => checkQuotes(p, s, buildCorpus(ctx))) } as EvidenceConsistencyChecker,
  claims: { check: (o: unknown) => walkFindings(o, (p, s) => checkText(p, s, '').filter((f) => f.code === 'unsupported_claim')) } as UnsupportedClaimDetector,
  injection: { scan: detectPromptInjection } as PromptInjectionDetector,
};

function walkFindings(v: unknown, f: (p: string, s: string) => SafetyFinding[], path = ''): SafetyFinding[] {
  if (typeof v === 'string') return f(path, v);
  if (Array.isArray(v)) return v.flatMap((x, i) => walkFindings(x, f, `${path}.${i}`));
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => walkFindings(x, f, path ? `${path}.${k}` : k));
  return [];
}
