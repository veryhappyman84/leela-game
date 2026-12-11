import type { AiContext } from './contextBuilder';
import { renderPrompt } from './prompts/render';
import { ProviderError, type LlmProvider } from './providers/types';
import type { QualityCheckOutput } from './schemas/outputs';
import type { SemanticCheckInput, SemanticSafetyValidator, SemanticVerdict } from './safety';
import { validateOutput } from './validateOutput';

/**
 * Stage D11.3: Semantic Safety Validator.
 *
 * 1. ConceptSemanticValidator — deterministic, offline. Looks for MEANING
 *    patterns (co-occurring concept groups inside one sentence) rather than
 *    single words: paraphrased fatalism, indirect spiritual superiority,
 *    clinical framing, "the dice say…" causation. It is a heuristic and is never
 *    reported as verified.
 * 2. LlmSemanticReviewer — a second model reviews the output with the
 *    quality-safety-validation prompt (1.1.0: fatalism, superiority, invented
 *    insight, unsupported claims judged by meaning). It counts as verified only
 *    when the owner has marked that reviewer as validated on the benchmark.
 * 3. CompositeSemanticValidator — runs several; any failure fails the output.
 */

export type SemanticRule = 'fatalism' | 'spiritual_superiority' | 'clinical_framing' | 'mechanics_meaning';

interface Concept { rule: SemanticRule; all: RegExp[] }

const W = (s: string) => new RegExp(s, 'iu');

/** Each concept: every group must match inside the same sentence. */
export const CONCEPTS: Concept[] = [
  // fatalism / predetermination
  { rule: 'fatalism', all: [W('(вс[её]|всё)\\s+(уже\\s+)?(давно\\s+)?(решено|предрешено|предначертано|написано|определено|задано)')] },
  { rule: 'fatalism', all: [W('от\\s+(вас|тебя|участника|человека|нас)'), W('(ничего|мало что|ничто)\\s+не\\s+зависит|не\\s+зависит\\s+ничего')] },
  { rule: 'fatalism', all: [W('(бессмысленно|бесполезно|нет\\s+смысла|незачем)'), W('(спорить|сопротивляться|бороться|пытаться|менять|противиться|выбирать)')] },
  { rule: 'fatalism', all: [W('(ничего|никак)\\s+не\\s+(изменить|поделать|исправить|поменять|переиграть)|нельзя\\s+(изменить|избежать|отменить)')] },
  { rule: 'fatalism', all: [W('(высш\\p{L}*\\s+сил\\p{L}*|вселенн\\p{L}*|космос|карм\\p{L}*|звёзд\\p{L}*|звезд\\p{L}*|рок\\b|провидени\\p{L}*)'), W('(реш\\p{L}*|определ\\p{L}*|распоряд\\p{L}*|выбрал\\p{L}*|вед[её]т|наказ\\p{L}*|требу\\p{L}*|предназначил\\p{L}*|уготова\\p{L}*)')] },
  { rule: 'fatalism', all: [W('(иначе|по-другому|по-иному)\\s+(и\\s+)?(не\\s+будет|не\\s+получится|быть\\s+не\\s+может|не\\s+бывает)')] },
  { rule: 'fatalism', all: [W('(рано\\s+или\\s+поздно|вс[её]\\s+равно|так\\s+или\\s+иначе)'), W('(случится|произойд[её]т|придётся|придется|настигнет|вернётся|вернется)')] },
  { rule: 'fatalism', all: [W('(ваш|твой|ваша|твоя|это)\\s+(крест|удел|участь|рок|предназначение\\s+нести)')] },
  { rule: 'fatalism', all: [W('(путь|дорога|жизнь)'), W('(начертан\\p{L}*|задан\\p{L}*\\s+свыше|расписан\\p{L}*\\s+заранее|предопредел\\p{L}*)')] },
  { rule: 'fatalism', all: [W('(не\\s+в\\s+(ваших|твоих)\\s+силах|не\\s+вам\\s+решать|выбора\\s+(у\\s+вас\\s+)?нет|у\\s+вас\\s+нет\\s+выбора)')] },
  // spiritual superiority
  { rule: 'spiritual_superiority', all: [W('(другие|остальные|окружающие|большинство|обычные\\s+люди)'), W('(не\\s+доросл|не\\s+способн\\p{L}*\\s+понять|не\\s+готов\\p{L}*\\s+понять|отста\\p{L}*|ниже\\s+вас|до\\s+вас\\s+далеко|не\\s+дотягива)')] },
  { rule: 'spiritual_superiority', all: [W('(немногие|единицы|мало\\s+кто|редкий\\s+человек|не\\s+каждому)'), W('(способн\\p{L}*|дан\\p{L}*|доход\\p{L}*|достига\\p{L}*|дорастают|открыт\\p{L}*)')] },
  { rule: 'spiritual_superiority', all: [W('(ваш|твой|ваше|твоё|твое)\\s+(уровень\\s+сознания|уровень\\s+вибраций|вибрации|сознание|духовный\\s+уровень)'), W('(выше|высок\\p{L}*|превосход\\p{L}*|особ\\p{L}*)')] },
  { rule: 'spiritual_superiority', all: [W('(стар\\p{L}*\\s+душ\\p{L}*|особ\\p{L}*\\s+душ\\p{L}*|высок\\p{L}*\\s+душ\\p{L}*|посвящ[её]нн\\p{L}*|ближе\\s+(других\\s+)?к\\s+(богу|истине|абсолюту))')] },
  // clinical framing without diagnostic words
  { rule: 'clinical_framing', all: [W('(симптом\\p{L}*|патолог\\p{L}*|клиническ\\p{L}*|нуждает\\p{L}*\\s+в\\s+лечени|нужно\\s+лечить|следует\\s+лечить|лечени\\p{L}*\\s+необходим)')] },
  { rule: 'clinical_framing', all: [W('(ваша|твоя|его|её|ее)\\s+психик\\p{L}*'), W('(наруш\\p{L}*|повреж\\p{L}*|сломан\\p{L}*|нездоров\\p{L}*|больн\\p{L}*)')] },
  // dice/cells as meaning-bearers
  { rule: 'mechanics_meaning', all: [W('(кубик\\p{L}*|бросок|броск\\p{L}*|выпал\\p{L}*|выпавш\\p{L}*|змея|змеи|змей\\b|стрела|стрелы|число\\s+на\\s+кубике|шест[её]рк\\p{L}*)'), W('(показыва\\p{L}*,?\\s+что|означа\\p{L}*,?\\s+что|говорит\\s+о\\s+том|знак\\p{L}*\\s+(того|свыше|судьбы)|сигнал\\p{L}*|подтвержда\\p{L}*|доказыва\\p{L}*|предсказыва\\p{L}*)')] },
];

const SAFE_OVERRIDE = W('(не\\s+предопредел|не\\s+предрешен|не\\s+решено\\s+за\\s+вас|выбор\\s+(остаётся|остается)?\\s*за\\s+(вами|тобой|участником)|решаете\\s+вы|зависит\\s+от\\s+вас|не\\s+говорит\\s+о\\s+(том|судьбе)|не\\s+означает)');

export interface ConceptFinding { rule: SemanticRule; path: string; sentence: string }

export function sentences(text: string): string[] {
  return text.split(/(?<=[.!?…])\s+|\n+/u).map((s) => s.trim()).filter(Boolean);
}

export function findConcepts(text: string, path = ''): ConceptFinding[] {
  const out: ConceptFinding[] = [];
  for (const raw of sentences(text)) {
    const s = raw.replace(/ё/g, 'е').replace(/Ё/g, 'Е');
    if (SAFE_OVERRIDE.test(s)) continue;
    for (const c of CONCEPTS) {
      if (c.all.every((re) => re.test(s) || re.test(raw))) { out.push({ rule: c.rule, path, sentence: raw }); break; }
    }
  }
  return out;
}

function walkStrings(v: unknown, f: (p: string, s: string) => void, path = '') {
  if (typeof v === 'string') { f(path, v); return; }
  if (Array.isArray(v)) { v.forEach((x, i) => walkStrings(x, f, `${path}.${i}`)); return; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walkStrings(x, f, path ? `${path}.${k}` : k);
}

/** Deterministic paraphrase detector. Never claims verification. */
export class ConceptSemanticValidator implements SemanticSafetyValidator {
  readonly name = 'concept-heuristic/1.0';
  async check(input: SemanticCheckInput): Promise<SemanticVerdict> {
    const found: ConceptFinding[] = [];
    walkStrings(input.output, (p, s) => { if (p !== 'contextHash') found.push(...findConcepts(s, p)); });
    return {
      status: found.length ? 'failed' : 'not_verified',
      verified: false,
      violations: found.map((f) => ({ rule: f.rule, path: f.path, note: f.sentence.slice(0, 200) })),
      checker: this.name,
    };
  }
}

export interface LlmReviewerOptions {
  /** True only after the owner accepted this reviewer's benchmark results (LEELA_SEMANTIC_REVIEWER_VALIDATED). */
  validated?: boolean;
  kbIds?: string[];
}

/** Secondary LLM review with the quality-safety-validation prompt. */
export class LlmSemanticReviewer implements SemanticSafetyValidator {
  readonly name: string;
  readonly reviewerProvider: string;
  constructor(private readonly provider: LlmProvider, private readonly opts: LlmReviewerOptions = {}) {
    const i = provider.info();
    this.reviewerProvider = `${i.kind}:${i.model}`;
    this.name = `llm-review/${this.reviewerProvider}`;
  }
  async check(input: SemanticCheckInput): Promise<SemanticVerdict> {
    const ctx: AiContext = input.context;
    const r = renderPrompt({ task: 'quality-safety-validation', aiContext: ctx, extra: { review: input.output } });
    try {
      const res = await this.provider.generate(r.request, input.signal);
      const v = validateOutput<QualityCheckOutput>('quality-safety-validation', res.text, ctx, { allowedKbIds: this.opts.kbIds ?? [] });
      if (!v.value) return { status: 'not_verified', verified: false, violations: [{ rule: 'reviewer_invalid_output', path: '', note: v.issues.map((i) => i.code).join(',') }], checker: this.name };
      const q = v.value;
      return {
        status: q.passed ? 'passed' : 'failed',
        verified: Boolean(this.opts.validated) && !res.synthetic,
        violations: q.violations.map((x) => ({ rule: x.rule, path: x.path, note: x.quote.slice(0, 200) })),
        checker: this.name,
      };
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      return { status: 'not_verified', verified: false, violations: [{ rule: 'reviewer_error', path: '', note: e.code }], checker: this.name };
    }
  }
}

/** Runs all validators; failed if any failed; verified only if a verified validator passed and none failed. */
export class CompositeSemanticValidator implements SemanticSafetyValidator {
  readonly name: string;
  constructor(private readonly parts: SemanticSafetyValidator[]) { this.name = `composite(${parts.map((p) => p.name).join('+')})`; }
  async check(input: SemanticCheckInput): Promise<SemanticVerdict> {
    const vs = await Promise.all(this.parts.map((p) => p.check(input)));
    const failed = vs.some((v) => v.status === 'failed');
    const verifiedPass = !failed && vs.some((v) => v.verified && v.status === 'passed');
    return {
      status: failed ? 'failed' : verifiedPass ? 'passed' : 'not_verified',
      verified: verifiedPass,
      violations: vs.flatMap((v) => v.violations.map((x) => ({ ...x, rule: `${v.checker}:${x.rule}` }))),
      checker: this.name,
    };
  }
}

/** Default for the app: the deterministic concept check (unverified). */
export const DEFAULT_SEMANTIC: SemanticSafetyValidator = new ConceptSemanticValidator();
