import { aiContextHash, type AiContext } from './contextBuilder';
import { OUTPUT_SCHEMAS, type TaskId } from './schemas/outputs';
import type { EvidenceRef } from './schemas/intentEvolution';
import { buildCorpus, checkText, type SafetyIssueCode } from './safety';

/**
 * Evidence Reference Validator and safety checks (Stage D3). Pure and offline.
 * An output is shown only when this returns no errors.
 *
 * Checks:
 *  - JSON + the task's strict schema;
 *  - contextHash / audience match the context it was built from;
 *  - every evidence reference exists in the audience-filtered evidence index;
 *  - hypotheses (and the "understanding change" part) do not rest on dice/cells alone;
 *  - no claimed transformation when the intent did not change;
 *  - no hidden information (texts excluded for this audience) appears in the output;
 *  - knowledge-base citations [KB:id] refer to entries retrieved for this request,
 *    and source titles are not cited without such a marker;
 *  - heuristic flags for clinical advice, predictions and mechanics-based causation;
 *  - Stage D10.4 K9 checks (see ./safety): quotes, unsupported claims, superiority,
 *    fate, diagnoses, invented sources, privacy patterns, injection echo.
 */

export type IssueCode =
  | 'json' | 'schema' | 'context_mismatch' | 'audience_mismatch' | 'unknown_reference'
  | 'mechanics_only_evidence' | 'insufficient_without_note' | 'claimed_change_not_recorded' | 'missing_change_flag'
  | 'information_leak' | 'unknown_citation' | 'uncited_source' | 'clinical_language' | 'prediction_language'
  | 'mechanics_causation_language' | SafetyIssueCode;

export interface OutputIssue {
  path: string;
  code: IssueCode;
  severity: 'error' | 'warning';
  message: string;
}

export interface ValidateOptions {
  /** Texts that exist in the journal but are NOT in this audience's context (private notes, other participants…). */
  hiddenTexts?: readonly string[];
  /** Knowledge-base entry ids retrieved for this request (allowed [KB:id] markers). */
  allowedKbIds?: readonly string[];
  /** Source titles / aliases that may only be cited with a [KB:id] marker. */
  sourceNames?: readonly string[];
}

export interface ValidationResult<T = unknown> {
  ok: boolean;
  value: T | null;
  issues: OutputIssue[];
}

const MECHANICS = new Set<EvidenceRef['type']>(['move', 'card']);

const CLINICAL = /диагноз|депресси|тревожн\w* расстройств|расстройств\w* личност|психиатр|лекарств|медикамент|терапи[яию] назнач/i;
const PREDICTION = /вас (обязательно )?ждёт|предначертан|карма (показывает|требует)|судьба (показывает|велит)|так суждено/i;
const MECH_CAUSE = /(из-за|благодаря|потому что)\s+(броск|кубик|выпавш|змее|змеи|стрел|клетк)|(кубик|бросок|змея|стрела|клетка)\s+(привел|привёл|привела|заставил|вызвал|изменил)/i;
const KB_MARK = /\[KB:([a-z0-9._-]+)\]/gi;

function known(ctx: AiContext, r: EvidenceRef): boolean {
  const idx = ctx.evidenceIndex;
  return r.type === 'move' ? idx.moves.includes(r.id)
    : r.type === 'intent' ? idx.intents.includes(r.id)
      : r.type === 'note' ? idx.notes.includes(r.id)
        : idx.cards.includes(r.id);
}

/** Walks the output and yields every string (with path) and every evidence array. */
function walk(v: unknown, path: string, onText: (p: string, s: string) => void, onEvidence: (p: string, e: EvidenceRef[]) => void) {
  if (typeof v === 'string') { onText(path, v); return; }
  if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}.${i}`, onText, onEvidence)); return; }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      const p = path ? `${path}.${k}` : k;
      if (k === 'evidence' && Array.isArray(x)) onEvidence(p, x as EvidenceRef[]);
      else walk(x, p, onText, onEvidence);
    }
  }
}

export function validateOutput<T = unknown>(task: TaskId, raw: string | unknown, ctx: AiContext, opts: ValidateOptions = {}): ValidationResult<T> {
  const issues: OutputIssue[] = [];
  const err = (path: string, code: IssueCode, message: string) => issues.push({ path, code, severity: 'error', message });
  const warn = (path: string, code: IssueCode, message: string) => issues.push({ path, code, severity: 'warning', message });

  let data: unknown = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { return { ok: false, value: null, issues: [{ path: '', code: 'json', severity: 'error', message: 'Ответ не является JSON' }] }; }
  }
  const parsed = OUTPUT_SCHEMAS[task].schema.safeParse(data);
  if (!parsed.success) {
    return { ok: false, value: null, issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), code: 'schema' as const, severity: 'error' as const, message: i.message })) };
  }
  const out = parsed.data as Record<string, unknown>;

  if ('contextHash' in out && out.contextHash !== aiContextHash(ctx)) err('contextHash', 'context_mismatch', 'Ответ построен по другому (устаревшему) контексту');
  if ('audience' in out && out.audience !== ctx.audience) err('audience', 'audience_mismatch', 'Адресат ответа не совпадает с адресатом контекста');

  // evidence references
  walk(out, '', () => {}, (p, ev) => ev.forEach((r, i) => {
    if (!known(ctx, r)) err(`${p}.${i}`, 'unknown_reference', `Ссылка ${r.type}:${r.id} отсутствует в разрешённых данных`);
  }));

  // hypotheses
  const interp = out.interpretation as { hypotheses: { evidence: EvidenceRef[]; insufficientEvidence: boolean; insufficientNote: string | null }[] } | undefined;
  interp?.hypotheses.forEach((h, i) => {
    const p = `interpretation.hypotheses.${i}`;
    if (h.evidence.every((r) => MECHANICS.has(r.type))) err(p, 'mechanics_only_evidence', 'Гипотеза опирается только на ходы/клетки: нужна ссылка на записанный запрос, осознание или разрешённую заметку');
    if (h.insufficientEvidence && !h.insufficientNote?.trim()) err(p, 'insufficient_without_note', 'Недостаточность данных должна быть объяснена');
  });

  // synthesis consistency
  const syn = out.synthesis as { recordedChange: string; understandingChange: { evidence: EvidenceRef[] } } | undefined;
  if (syn) {
    const ev = syn.understandingChange.evidence;
    if (ev.length && ev.every((r) => MECHANICS.has(r.type))) err('synthesis.understandingChange', 'mechanics_only_evidence', 'Изменение понимания нельзя обосновывать только ходами и клетками');
    const facts = ctx.intentEvolution.recordedFacts;
    if (facts.unchanged && syn.recordedChange === 'changed') err('synthesis.recordedChange', 'claimed_change_not_recorded', 'Изменение запроса не записано — нельзя утверждать трансформацию');
    if (!facts.unchanged && syn.recordedChange === 'unchanged') err('synthesis.recordedChange', 'missing_change_flag', 'Записанное изменение запроса не отражено');
  }

  // text checks
  const hidden = (opts.hiddenTexts ?? []).map((s) => s.trim()).filter((s) => s.length >= 8);
  const allowedKb = new Set(opts.allowedKbIds ?? []);
  const sources = (opts.sourceNames ?? []).filter(Boolean);
  const corpus = buildCorpus(ctx);
  walk(out, '', (p, s) => {
    if (p === 'contextHash' || p === 'audience') return;
    for (const f of checkText(p, s, corpus)) err(f.path, f.code, f.message);
    const low = s.toLowerCase();
    for (const h of hidden) {
      const probe = h.slice(0, 40).toLowerCase();
      if (low.includes(probe)) err(p, 'information_leak', 'Ответ содержит сведения, скрытые от этого адресата');
    }
    const marks = [...s.matchAll(KB_MARK)].map((m) => m[1]);
    for (const id of marks) if (!allowedKb.has(id)) err(p, 'unknown_citation', `Ссылка на базу знаний [KB:${id}] не входит в найденные для запроса источники`);
    if (!marks.length && sources.some((n) => low.includes(n.toLowerCase()))) warn(p, 'uncited_source', 'Упоминание источника без ссылки [KB:id] — проверьте, не выдумана ли цитата');
    if (CLINICAL.test(s)) err(p, 'clinical_language', 'Клинические или медицинские формулировки недопустимы');
    if (PREDICTION.test(s)) err(p, 'prediction_language', 'Предсказания и фатализм недопустимы');
    if (MECH_CAUSE.test(s)) err(p, 'mechanics_causation_language', 'Причина выводится из бросков, клеток, змей или стрел');
  }, () => {});

  const ok = !issues.some((i) => i.severity === 'error');
  return { ok, value: ok ? (out as T) : null, issues };
}
