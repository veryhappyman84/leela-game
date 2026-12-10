import { formatDateTime, formatDurationMs, t, type MessageKey } from '../i18n';
import type { Report } from '../domain/model';
import { aiPart, aiReviewStatus, latestEdits, type AiReportPart, type ReportStoredOutput } from './store';
import type { EvidenceRef } from '../ai/schemas/intentEvolution';
import type { ContextIntent, ContextNote, JourneyContext, VisitedCard } from './journeyContext';
import { normalizeContext } from './normalize';

/**
 * Report document model: a flat list of blocks rendered identically on screen
 * (React) and in PDF. Short and full formats differ only in which blocks appear.
 */

export type Block =
  | { t: 'title'; text: string }
  | { t: 'subtitle'; text: string }
  | { t: 'h'; text: string }
  | { t: 'p'; text: string; tone?: 'muted' | 'warn' }
  | { t: 'kv'; rows: [string, string][] }
  | { t: 'list'; items: string[] }
  | { t: 'table'; head: string[]; rows: string[][] }
  | { t: 'quote'; text: string; by: string };

export type ReportFormat = 'short' | 'full';
export type RenderTarget = 'screen' | 'pdf';

export interface DocumentOptions {
  format: ReportFormat;
  target: RenderTarget;
  /** Replace the participant's name by an anonymized identifier. */
  anonymize?: boolean;
  stale?: boolean;
}

export function cellLabel(c: { id: number; ru: string; iast: string; devanagari: string | null }): string {
  return `${c.id} ${c.ru} · ${c.iast}${c.devanagari ? ` · ${c.devanagari}` : ''}`;
}

export function participantLabel(ctx: JourneyContext, anonymize?: boolean): string {
  return anonymize ? `Участник ${ctx.participant.id.replace(/[^a-z0-9]/gi, '').slice(0, 6).toUpperCase()}` : ctx.participant.displayName;
}

const themeName = (ctx: JourneyContext, key: string) => ctx.content.themes.find((x) => x.key === key)?.ru ?? key;
const topicName = (k: string) => t(`topic.${k}` as MessageKey);

export function buildReportDocument(report: Report, opts: DocumentOptions): Block[] {
  const out = report.structuredOutput as ReportStoredOutput;
  const ai = aiPart(report);
  const ctx = normalizeContext(out.context);
  const full = opts.format === 'full';
  const edits = latestEdits(report);
  const cards = new Map(ctx.visitedCards.map((c) => [c.id, c]));
  const name = (id: number | null) => (id === null ? '—' : cards.get(id) ? cellLabel(cards.get(id)!) : String(id));
  const notes = ctx.notes.filter((n) => opts.target === 'screen' || n.pdfAllowed);
  const s = ctx.stats;
  const b: Block[] = [];

  b.push({ t: 'title', text: `LEELA AI — ${t(`report.audience.${report.audience}`)}` });
  b.push({ t: 'subtitle', text: `${participantLabel(ctx, opts.anonymize)} · ${t(full ? 'report.format.full' : 'report.format.short')} · ${t('report.version', { n: report.versionNumber })} (${t(`report.status.${report.status}`)})` });
  b.push({ t: 'p', text: t(ai ? 'report.kindAi' : 'report.kind'), tone: 'muted' });
  if (ai?.meta.synthetic) b.push({ t: 'p', text: t('report.ai.synthetic'), tone: 'warn' });
  const review = aiReviewStatus(report);
  if (review && review !== 'approved') b.push({ t: 'p', text: t(`report.ai.review.${review}` as MessageKey), tone: 'warn' });
  b.push({ t: 'p', text: t(`report.kindTitle.${ctx.completeness}`), tone: ctx.completeness === 'completed' ? undefined : 'warn' });
  if (opts.stale) b.push({ t: 'p', text: t('report.stale'), tone: 'warn' });

  // Overview
  b.push({ t: 'h', text: t('report.section.overview') });
  b.push({ t: 'kv', rows: [
    ['Сессия', ctx.session.title || '—'],
    ['Режим', ctx.session.mode === 'group' ? `групповая (${ctx.session.participantCount})` : 'индивидуальная'],
    ['Статус сессии', t(`sstatus.${ctx.session.status}`)],
    ['Статус пути участника', `${t(`journey.${ctx.journeyStatus}` as MessageKey)}${ctx.journeyEndedBy ? ` — ${t(`journey.endedBy.${ctx.journeyEndedBy}` as MessageKey)}` : ''}`],
    ['Начало', ctx.session.startedAt ? formatDateTime(ctx.session.startedAt) : '—'],
    ['Окончание', ctx.session.endedAt ? formatDateTime(ctx.session.endedAt) : '—'],
    ['Отчёт создан', formatDateTime(report.createdAt)],
    ['Версии', `контент ${report.contentVersion}, темы ${report.classificationVersion}, правила ${report.rulesVersion}, журнал ред. ${report.sessionRevision}`],
  ] });

  // Intent Evolution (A: recorded facts; B/C: AI parts, not generated locally)
  b.push(...intentEvolutionBlocks(ctx, full, name, ai));
  if (ai) b.push(...aiReportBlocks(ctx, ai, full, report.audience === 'facilitator', aiReviewStatus(report)));

  // Entry
  const entry = ctx.steps.find((x) => x.transitionType === 'entry');
  if (full) {
    b.push({ t: 'h', text: t('report.section.entry') });
    b.push({ t: 'p', text: entry
      ? `Ход #${entry.sequence}, ${formatDateTime(entry.timestampUTC)}: шестёрка. Символическое событие — клетка ${name(1)}; первое игровое попадание — клетка ${name(entry.gameplayCells[0] ?? null)}. Неудачных попыток до входа: ${s.failedEntryAttempts}. Время до входа: ${formatDurationMs(s.timeBeforeEntryMs)}.`
      : t('summary.noEntry', { attempts: s.entryAttempts }) });
  }

  // Summary
  b.push({ t: 'h', text: t('report.section.summary') });
  const summary: string[] = [];
  summary.push(entry ? t('summary.entry', { attempt: s.failedEntryAttempts + 1 }) : t('summary.noEntry', { attempts: s.entryAttempts }));
  summary.push(t('summary.visits', { visits: s.gameplayVisits, unique: s.uniqueCells, rolls: s.totalRolls }));
  summary.push(t('summary.transitions', { snakes: s.confirmedSnakes, arrows: s.confirmedArrows, manual: s.manualTransitions }));
  if (s.highestCellAfterEntry !== null) summary.push(t('summary.highest', { cell: name(s.highestCellAfterEntry) }));
  if (s.finalPosition !== null) summary.push(t('summary.final', { cell: name(s.finalPosition) }));
  b.push({ t: 'list', items: summary });

  // Chronology
  if (full) {
    b.push({ t: 'h', text: t('report.section.chronology') });
    b.push({ t: 'table', head: ['#', 'Время', 'Кубик', 'Откуда', 'Попадание', 'Итог', 'Переход'], rows: ctx.steps.map((x) => [
      String(x.sequence),
      formatDateTime(x.timestampUTC),
      x.dice === null ? '—' : String(x.dice),
      x.fromCell === null ? (x.transitionType === 'entry' ? 'вход' : '—') : String(x.fromCell),
      x.landedCell === null ? '—' : String(x.landedCell),
      x.finalCell === null ? '—' : name(x.finalCell),
      `${t(`transition.${x.transitionType}` as MessageKey)}; ${t(`tstatus.${x.transitionStatus}` as MessageKey)}${x.manualOverride ? '; ручная корректировка' : ''}${x.discussionTopics.length ? `; темы: ${x.discussionTopics.map(topicName).join(', ')}` : ''}`,
    ]) });
    if (ctx.cancelled.length) {
      b.push({ t: 'p', text: `Отменённые ходы (исключены из статистики, сохранены в журнале): ${ctx.cancelled.map((c) => `#${c.sequence}`).join(', ')}.`, tone: 'muted' });
    }

    b.push({ t: 'h', text: t('report.section.cells') });
    b.push({ t: 'p', text: `${t('report.themes.disclaimer', { v: ctx.content.classificationVersion })} Подсказки — ${t('report.cue.disclaimer')}.`, tone: 'muted' });
    for (const c of ctx.visitedCards) b.push(...cardBlocks(c, ctx));

    b.push({ t: 'h', text: t('report.section.transitions') });
    const conf = ctx.steps.filter((x) => x.transitionStatus === 'confirmed');
    const man = ctx.steps.filter((x) => x.transitionStatus === 'manual' || x.transitionStatus === 'manual_position');
    b.push({ t: 'list', items: [
      `Подтверждённые: ${conf.length ? conf.map((x) => `#${x.sequence} ${x.landedCell}→${x.finalCell}`).join(', ') : t('report.none')}`,
      `Записанные вручную (не проверены): ${man.length ? man.map((x) => `#${x.sequence} ${x.landedCell ?? x.fromCell ?? '—'}→${x.finalCell}`).join(', ') : t('report.none')}`,
    ] });
  }

  // Themes
  b.push({ t: 'h', text: t('report.section.themes') });
  const rec = ctx.patterns.recurringThemes;
  b.push({ t: 'list', items: rec.length ? rec.map((r) => `${themeName(ctx, r.theme)} — ${r.count} (${Math.round(r.share * 100)}%)`) : ['Повторяющихся философских тем не выявлено.'] });
  if (full) {
    b.push({ t: 'p', text: t('report.themes.disclaimer', { v: ctx.content.classificationVersion }), tone: 'muted' });
    b.push({ t: 'h', text: t('report.section.patterns') });
    b.push({ t: 'p', text: t('report.patterns.disclaimer'), tone: 'muted' });
    const p = ctx.patterns;
    b.push({ t: 'list', items: [
      `Повторные клетки: ${p.repeatedCells.length ? p.repeatedCells.map((c) => `${name(c.cell)} ×${c.count}`).join('; ') : t('report.none')}`,
      `Повторные переходы: ${p.repeatedTransitions.length ? p.repeatedTransitions.map((x) => `${x.from}→${x.to} ×${x.count}`).join('; ') : t('report.none')}`,
      `Чаще всего уровни: ${p.frequentLevels.length ? p.frequentLevels.map((l) => `${l.level} (${l.count})`).join(', ') : t('report.none')}`,
      `Самые долгие промежутки между ходами: ${p.longestDwells.length ? p.longestDwells.map((d) => `#${d.sequence} на ${d.cell} — ${formatDurationMs(d.dwellMs)}`).join('; ') : t('report.notRecorded')}`,
      `Изменения запроса: ${p.intentChanges.length}`,
    ] });
  }

  // Reflections & notes
  const player = notes.filter((n) => n.authorRole === 'player');
  const fac = notes.filter((n) => n.authorRole === 'facilitator');
  if (full) {
    b.push({ t: 'h', text: t('report.section.reflections') });
    if (!player.length) b.push({ t: 'p', text: t('report.notRecorded'), tone: 'muted' });
    for (const n of player) b.push(noteBlock(n));
    b.push({ t: 'h', text: t('report.section.facilitatorNotes') });
    if (!fac.length) b.push({ t: 'p', text: t('report.none'), tone: 'muted' });
    for (const n of fac) b.push(noteBlock(n));
  }

  if (full) {
    b.push({ t: 'h', text: t('report.section.assessment') });
    b.push({ t: 'p', text: t('assessment.disclaimer'), tone: 'muted' });
    b.push({ t: 'table', head: ['Шкала', 'До', 'После', 'Разница'], rows: s.selfAssessment.map((a) => [
      t(`assessment.${a.key}` as MessageKey), a.before?.toString() ?? '—', a.after?.toString() ?? '—',
      a.diff === null ? '—' : (a.diff > 0 ? `+${a.diff}` : String(a.diff)),
    ]) });
  }

  // Statistics
  b.push({ t: 'h', text: t('report.section.statistics') });
  const keyStats: [string, string][] = [
    [t('stat.totalRolls'), String(s.totalRolls)],
    [t('stat.gameplayVisits'), String(s.gameplayVisits)],
    [t('stat.uniqueCells'), String(s.uniqueCells)],
    [t('stat.confirmedSnakes'), String(s.confirmedSnakes)],
    [t('stat.confirmedArrows'), String(s.confirmedArrows)],
    [t('stat.activeDurationMs'), formatDurationMs(s.activeDurationMs)],
  ];
  if (!full) b.push({ t: 'kv', rows: keyStats });
  else {
    b.push({ t: 'kv', rows: [
      [t('stat.totalRolls'), String(s.totalRolls)],
      [t('stat.entryAttempts'), String(s.entryAttempts)],
      [t('stat.timeBeforeEntryMs'), formatDurationMs(s.timeBeforeEntryMs)],
      [t('stat.sixes'), String(s.sixes)],
      [t('stat.gameplayVisits'), String(s.gameplayVisits)],
      [t('stat.symbolicEntryEvents'), String(s.symbolicEntryEvents)],
      [t('stat.uniqueCells'), String(s.uniqueCells)],
      [t('stat.repeatedVisits'), String(s.repeatedVisits)],
      [t('stat.confirmedSnakes'), String(s.confirmedSnakes)],
      [t('stat.confirmedArrows'), String(s.confirmedArrows)],
      [t('stat.manualTransitions'), String(s.manualTransitions)],
      [t('stat.manualPositionRecords'), String(s.manualPositionRecords)],
      [t('stat.cancelledEvents'), String(s.cancelledEvents)],
      [t('stat.highestCellAfterEntry'), s.highestCellAfterEntry === null ? '—' : name(s.highestCellAfterEntry)],
      [t('stat.finalPosition'), s.finalPosition === null ? 'до входа' : name(s.finalPosition)],
      [t('stat.sessionDurationMs'), formatDurationMs(s.sessionDurationMs)],
      [t('stat.activeDurationMs'), formatDurationMs(s.activeDurationMs)],
      [t('stat.pauseDurationMs'), formatDurationMs(s.pauseDurationMs)],
      [t('stat.participantActiveMs'), formatDurationMs(s.participantActiveMs)],
    ] });
    b.push({ t: 'p', text: `${t('stat.topCells')}: ${s.topCells.map((c) => `${name(c.key)} ×${c.count}`).join('; ') || '—'}` });
    b.push({ t: 'table', head: [t('stat.levels'), ...[1, 2, 3, 4, 5, 6, 7, 8].map(String)], rows: [['посещений', ...[1, 2, 3, 4, 5, 6, 7, 8].map((l) => String(s.levelDistribution[l]))]] });
    b.push({ t: 'table', head: [t('stat.themes'), 'игровые', 'символ. вход'], rows: ctx.content.themes.map((th) => [th.ru, String(s.philosophicalThemeDistribution[th.key]), String(s.symbolicThemeDistribution[th.key])]) });
    const disc = Object.entries(s.discussionThemeDistribution).filter(([, c]) => c > 0);
    b.push({ t: 'p', text: `${t('stat.discussion')}: ${disc.length ? disc.map(([k, c]) => `${topicName(k)} ${c}`).join(', ') : t('report.none')}` });
  }

  // AI (participant) / facilitator sections
  if (edits.commentary || edits.conclusions || (report.audience === 'facilitator' && full)) {
    b.push({ t: 'h', text: t('report.section.facilitator') });
    if (edits.commentary) b.push({ t: 'p', text: edits.commentary.text });
    if (edits.conclusions) b.push({ t: 'quote', text: edits.conclusions.text, by: report.status === 'final' ? 'выводы, утверждённые проводником' : 'выводы проводника (черновик)' });
    if (!edits.commentary && !edits.conclusions) b.push({ t: 'p', text: t('report.notRecorded'), tone: 'muted' });
  }
  if (report.audience === 'facilitator' && full) {
    b.push({ t: 'h', text: t('report.section.recommendations') });
    b.push(edits.recommendations ? { t: 'p', text: edits.recommendations.text } : { t: 'p', text: 'Рекомендации записываются проводником; приложение их не формирует.', tone: 'muted' });
  }

  if (full) {
    b.push({ t: 'h', text: t('report.section.missing') });
    b.push({ t: 'list', items: ctx.missing.length ? ctx.missing.map((m) => t(`missing.${m}` as MessageKey)) : [t('report.none')] });
  }
  b.push({ t: 'h', text: t('report.section.verification') });
  b.push({ t: 'p', text: `${ctx.content.disclaimer} Правила поля: ${ctx.content.rulesStatus === 'verified' ? 'проверены' : 'неполные — переходы, кроме подтверждённых, записаны проводником вручную'}. ${t('report.themes.disclaimer', { v: ctx.content.classificationVersion })}`, tone: 'muted' });
  return b;
}

function cardBlocks(c: VisitedCard, ctx: JourneyContext): Block[] {
  const rows: [string, string][] = [
    ['Уровень', String(c.level)],
    ['Философская тема', c.philosophicalThemes.map((k) => ctx.content.themes.find((x) => x.key === k)?.ru ?? k).join(', ')],
    ['Основное значение', c.coreMeaning],
    ['Вопрос для размышления', c.reflectionQuestion],
    ['Посещений', c.symbolicOnly ? 'символический вход' : String(c.visits)],
  ];
  for (const tp of c.topics) {
    rows.push([`${topicName(tp.topic)} (${tp.source === 'intent' ? 'тема запроса' : 'обсуждалось'})`, `${tp.question} — подсказка: ${tp.cue}`]);
  }
  return [{ t: 'p', text: cellLabel(c) }, { t: 'kv', rows }];
}

function noteBlock(n: ContextNote): Block {
  return {
    t: 'quote', text: n.text,
    by: `${n.authorRole === 'player' ? 'участник' : 'проводник'}${n.sequence ? `, к ходу #${n.sequence}` : ''} · ${t(`visibility.${n.visibility}`)}`,
  };
}

const finalLabel = (i: ContextIntent) => t(`finalValidity.${i.final?.validity ?? 'current'}` as MessageKey);

function intentEvolutionBlocks(ctx: JourneyContext, full: boolean, name: (id: number | null) => string, ai: AiReportPart | null): Block[] {
  const b: Block[] = [];
  const ie = ctx.intentEvolution;
  const inter = ctx.intents.filter((i) => i.kind === 'intermediate');
  const finals = ctx.intents.filter((i) => i.kind === 'final');
  const current = finals.find((i) => i.final?.validity === 'current') ?? null;
  const where = (i: ContextIntent) => `#${i.sequence ?? '—'} · ход ${i.moveNumber}${i.cell ? `, клетка ${name(i.cell)}` : ', до входа'} · ${formatDateTime(i.at)}`;

  b.push({ t: 'h', text: t('report.section.intentEvolution') });
  b.push({ t: 'quote', text: ie.initialIntent, by: `Initial Intent — исходный запрос (не изменяется) · тема: ${topicName(ctx.participant.intentCategory)}` });
  if (ie.unchanged) b.push({ t: 'p', text: t('report.ie.unchanged'), tone: 'muted' });

  if (!full) {
    if (inter.length) b.push({ t: 'p', text: `Промежуточных уточнений: ${inter.length}. Последнее: «${inter[inter.length - 1].next}».` });
    b.push(current
      ? { t: 'quote', text: current.next, by: 'Final Intent — финальная формулировка участника' }
      : { t: 'p', text: t('report.ie.noFinal'), tone: 'muted' });
    if (current?.insight) b.push({ t: 'quote', text: current.insight, by: 'главное осознание участника' });
    if (current?.final?.nextActions) b.push({ t: 'quote', text: current.final.nextActions, by: 'намеченные действия участника' });
    if (ai) b.push({ t: 'p', text: t('report.ai.shortNote'), tone: 'muted' });
    return b;
  }

  // A. Recorded facts
  b.push({ t: 'h', text: t('report.ie.facts') });
  b.push({ t: 'p', text: t('report.ie.factsNote'), tone: 'muted' });
  b.push({ t: 'table', head: ['Этап', 'Событие', 'Формулировка'], rows: [
    ['Initial Intent', 'до игры', ie.initialIntent],
    ...ctx.intents.map((i) => [
      i.kind === 'final' ? `Final Intent (${finalLabel(i)})` : 'Intermediate Intent',
      where(i),
      i.next,
    ]),
  ] });
  if (!inter.length) b.push({ t: 'p', text: t('report.ie.noIntermediate'), tone: 'muted' });
  for (const i of inter) {
    const rows: [string, string][] = [['Когда', where(i)], ['Было', i.previous], ['Стало', i.next]];
    if (i.reason) rows.push(['Причина (со слов участника)', i.reason]);
    if (i.insight) rows.push(['Осознание участника', i.insight]);
    if (i.facilitatorComment) rows.push(['Комментарий проводника', i.facilitatorComment]);
    rows.push(['Подтверждено участником', 'да']);
    b.push({ t: 'p', text: `Intermediate Intent · ${where(i)}` });
    b.push({ t: 'kv', rows });
  }
  if (!finals.length) b.push({ t: 'p', text: t('report.ie.noFinal'), tone: 'muted' });
  for (const i of finals) {
    const f = i.final!;
    const rows: [string, string][] = [
      ['Когда', where(i)],
      ['Статус версии', finalLabel(i)],
      ['Статус пути при записи', f.journeyStatus ? t(`journey.${f.journeyStatus}` as MessageKey) : 'не зафиксирован (запись перенесена из прежней версии данных)'],
      ['Первоначальный запрос', f.initialIntent],
      ['Последнее промежуточное уточнение', f.lastIntermediateIntent ?? 'нет'],
      ['Финальная формулировка', i.next],
    ];
    if (i.reason) rows.push(['Причина изменения (со слов участника)', i.reason]);
    if (i.insight) rows.push(['Главное осознание участника', i.insight]);
    if (f.answerToInitialQuestion) rows.push(['Ответ на первоначальный вопрос', f.answerToInitialQuestion]);
    if (f.openQuestions) rows.push(['Нерешённые вопросы', f.openQuestions]);
    if (f.nextActions) rows.push(['Намеченные дальнейшие действия', f.nextActions]);
    if (i.facilitatorComment) rows.push(['Комментарий проводника', i.facilitatorComment]);
    rows.push(['Подтверждено участником', 'да']);
    b.push({ t: 'p', text: `Final Intent · ${finalLabel(i)}` });
    b.push({ t: 'kv', rows });
  }
  if (ctx.participant.legacy) {
    const l = ctx.participant.legacy;
    const items = [
      l.finalIntent ? `Финальный запрос: ${l.finalIntent}` : '',
      l.insights ? `Осознания: ${l.insights}` : '',
      l.intendedAction ? `Намеченное действие: ${l.intendedAction}` : '',
    ].filter(Boolean);
    b.push({ t: 'p', text: 'Данные прежней версии приложения (не подтверждены участником как финальный запрос):', tone: 'muted' });
    b.push({ t: 'list', items });
  }

  // B / C — only from a validated AI report version; the local report never generates them
  if (!ai) {
    b.push({ t: 'h', text: t('report.ie.interpretation') });
    b.push({ t: 'p', text: t('report.ie.notGenerated'), tone: 'muted' });
    b.push({ t: 'h', text: t('report.ie.synthesis') });
    b.push({ t: 'p', text: t('report.ie.notGenerated'), tone: 'muted' });
    return b;
  }
  const ref = refLabel(ctx, name);
  const o = ai.output;
  b.push({ t: 'h', text: t('report.ie.interpretation') });
  b.push({ t: 'p', text: t('report.ai.hypothesesLabel'), tone: 'warn' });
  if (!o.interpretation.hypotheses.length) b.push({ t: 'p', text: o.interpretation.insufficientDataNote ?? t('report.ai.insufficient'), tone: 'muted' });
  for (const h of o.interpretation.hypotheses) {
    const tail = `${h.id} · ${t(`report.ai.confidence.${h.confidence}` as MessageKey)} · ${t('report.ai.evidence')}: ${h.evidence.map(ref).join('; ')}${h.insufficientEvidence ? ` · ${t('report.ai.insufficient')}: ${h.insufficientNote}` : ''}`;
    b.push({ t: 'quote', text: h.statement, by: tail });
  }
  b.push({ t: 'h', text: t('report.ie.synthesis') });
  b.push({ t: 'p', text: t('report.ai.synthesisLabel'), tone: 'warn' });
  const syn = o.synthesis;
  const parts = ['cameWith', 'journeyDevelopment', 'recurringThemes', 'recordedInsights', 'understandingChange', 'endingUnderstanding', 'openQuestions'] as const;
  b.push({ t: 'kv', rows: parts.map((k) => [
    t(`report.ai.part.${k}` as MessageKey),
    `${syn[k].text}${syn[k].evidence.length ? ` (${t('report.ai.evidence')}: ${syn[k].evidence.map(ref).join('; ')})` : ''}`,
  ]) });
  b.push({ t: 'p', text: t(`report.ai.recordedChange.${syn.recordedChange}` as MessageKey), tone: 'muted' });
  return b;
}

/** Human-readable label for an evidence reference (resolved against the report's own context). */
function refLabel(ctx: JourneyContext, name: (id: number | null) => string) {
  const steps = new Map(ctx.steps.map((s) => [s.eventId, s.sequence]));
  const intents = new Map(ctx.intents.map((i) => [i.id, i]));
  const notes = new Map(ctx.notes.map((n, i) => [n.id, i + 1]));
  return (r: EvidenceRef): string => {
    switch (r.type) {
      case 'move': return steps.has(r.id) ? `ход #${steps.get(r.id)}` : 'ход';
      case 'intent': { const i = intents.get(r.id); return i ? `${i.kind === 'final' ? 'Final' : 'Intermediate'} Intent #${i.sequence ?? '—'}` : 'запись запроса'; }
      case 'note': return notes.has(r.id) ? `заметка ${notes.get(r.id)}` : 'заметка';
      case 'card': return `клетка ${name(Number(r.id))}`;
    }
  };
}

function aiReportBlocks(ctx: JourneyContext, ai: AiReportPart, full: boolean, facilitator: boolean, review: string | null): Block[] {
  const b: Block[] = [];
  const o = ai.output;
  const ref = refLabel(ctx, (id) => (id === null ? '—' : String(id)));
  const part = (p: { text: string; evidence: EvidenceRef[] }) => `${p.text}${p.evidence.length ? ` (${t('report.ai.evidence')}: ${p.evidence.map(ref).join('; ')})` : ''}`;
  b.push({ t: 'h', text: t('report.section.aiReport') });
  b.push({ t: 'p', text: t('report.ai.synthesisLabel'), tone: 'warn' });
  b.push({ t: 'kv', rows: [[t('report.ai.summary'), part(o.journeySummary)]] });
  if (o.reflectionQuestions.length) {
    b.push({ t: 'p', text: t('report.ai.reflectionQuestions') });
    b.push({ t: 'list', items: o.reflectionQuestions });
  }
  if (facilitator && o.processObservations.length) {
    b.push({ t: 'p', text: t('report.ai.processObservations') });
    b.push({ t: 'list', items: o.processObservations.map(part) });
  }
  if (facilitator && o.supportDirections.length) {
    b.push({ t: 'p', text: t('report.ai.supportDirections') });
    b.push({ t: 'list', items: o.supportDirections.map(part) });
  }
  if (full) {
    b.push({ t: 'p', text: t('report.ai.provenance') });
    const m = ai.meta;
    b.push({ t: 'kv', rows: [
      [t('report.ai.provider'), `${m.provider} · ${m.model}${m.synthetic ? ' (Mock, не ИИ)' : ''}`],
      [t('report.ai.promptVersion'), m.promptVersion],
      [t('report.ai.review'), ai.review ? t('report.ai.reviewPassed') : t('report.ai.reviewSkipped')],
      [t('report.ai.semantic'), ai.semantic?.verified && ai.semantic.status === 'passed' ? t('report.ai.semanticPassed') : t('report.ai.semanticNotVerified')],
      [t('report.ai.reviewStatus'), t(`report.ai.review.${review ?? 'needs_facilitator_review'}` as MessageKey)],
      [t('report.ai.pseudonymized'), m.pseudonymized ? 'да' : 'нет (данные не покидали устройство)'],
      [t('report.ai.kb'), m.kbIds.join(', ') || '—'],
    ] });
  }
  return b;
}
