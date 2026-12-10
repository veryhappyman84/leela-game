import { formatDateTime, formatDurationMs, t, type MessageKey } from '../i18n';
import type { Report } from '../domain/model';
import { latestEdits, type LocalReportOutput } from './store';
import type { ContextNote, JourneyContext, VisitedCard } from './journeyContext';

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
  const out = report.structuredOutput as LocalReportOutput;
  const ctx = out.context;
  const full = opts.format === 'full';
  const edits = latestEdits(report);
  const cards = new Map(ctx.visitedCards.map((c) => [c.id, c]));
  const name = (id: number | null) => (id === null ? '—' : cards.get(id) ? cellLabel(cards.get(id)!) : String(id));
  const notes = ctx.notes.filter((n) => opts.target === 'screen' || n.pdfAllowed);
  const s = ctx.stats;
  const b: Block[] = [];

  b.push({ t: 'title', text: `LEELA AI — ${t(`report.audience.${report.audience}`)}` });
  b.push({ t: 'subtitle', text: `${participantLabel(ctx, opts.anonymize)} · ${t(full ? 'report.format.full' : 'report.format.short')} · ${t('report.version', { n: report.versionNumber })} (${t(`report.status.${report.status}`)})` });
  b.push({ t: 'p', text: t('report.kind'), tone: 'muted' });
  if (ctx.completeness === 'interim') b.push({ t: 'p', text: t('report.interim'), tone: 'warn' });
  if (opts.stale) b.push({ t: 'p', text: t('report.stale'), tone: 'warn' });

  // Overview
  b.push({ t: 'h', text: t('report.section.overview') });
  b.push({ t: 'kv', rows: [
    ['Сессия', ctx.session.title || '—'],
    ['Режим', ctx.session.mode === 'group' ? `групповая (${ctx.session.participantCount})` : 'индивидуальная'],
    ['Статус сессии', t(`sstatus.${ctx.session.status}`)],
    ['Статус участника', t(`pstatus.${s.participantStatus}`)],
    ['Начало', ctx.session.startedAt ? formatDateTime(ctx.session.startedAt) : '—'],
    ['Окончание', ctx.session.endedAt ? formatDateTime(ctx.session.endedAt) : '—'],
    ['Отчёт создан', formatDateTime(report.createdAt)],
    ['Версии', `контент ${report.contentVersion}, темы ${report.classificationVersion}, правила ${report.rulesVersion}, журнал ред. ${report.sessionRevision}`],
  ] });

  // Intent
  b.push({ t: 'h', text: t('report.section.intent') });
  b.push({ t: 'quote', text: ctx.participant.initialIntent, by: `тема запроса: ${topicName(ctx.participant.intentCategory)}` });

  if (full) {
    b.push({ t: 'h', text: t('report.section.evolution') });
    if (ctx.intents.length === 0) b.push({ t: 'p', text: 'Изменений запроса не записано.', tone: 'muted' });
    for (const i of ctx.intents) {
      const where = `ход ${i.moveNumber}${i.cell ? `, клетка ${name(i.cell)}` : ''}, ${formatDateTime(i.at)}`;
      b.push({ t: 'quote', text: i.next, by: `${i.kind === 'final' ? 'Финальная формулировка' : 'Промежуточное уточнение'} — ${where}` });
      const rows: [string, string][] = [['Прежняя формулировка', i.previous]];
      if (i.reason) rows.push(['Причина (со слов участника)', i.reason]);
      if (i.insight) rows.push(['Осознание участника', i.insight]);
      if (i.facilitatorComment) rows.push(['Комментарий проводника', i.facilitatorComment]);
      b.push({ t: 'kv', rows });
    }
  }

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

  // Final intent
  b.push({ t: 'h', text: t('report.section.finalIntent') });
  b.push(ctx.participant.finalIntent ? { t: 'quote', text: ctx.participant.finalIntent, by: 'финальная формулировка участника' } : { t: 'p', text: t('report.notRecorded'), tone: 'muted' });
  if (full) {
    b.push({ t: 'h', text: t('report.section.intentComparison') });
    b.push({ t: 'table', head: ['Этап', 'Формулировка'], rows: [
      ['Исходный', ctx.participant.initialIntent],
      ...ctx.intents.filter((i) => i.kind === 'intermediate').map((i) => [`Уточнение (ход ${i.moveNumber})`, i.next]),
      ['Финальный', ctx.participant.finalIntent ?? t('report.notRecorded')],
    ] });
    b.push({ t: 'p', text: 'Сравнение показывает записанные формулировки; выводы о причинах изменений приложение не делает.', tone: 'muted' });
  }

  // Insights
  b.push({ t: 'h', text: t('report.section.insights') });
  b.push(ctx.participant.insights.trim() ? { t: 'quote', text: ctx.participant.insights, by: 'слова участника' } : { t: 'p', text: t('report.notRecorded'), tone: 'muted' });

  if (full) {
    b.push({ t: 'h', text: t('report.section.assessment') });
    b.push({ t: 'p', text: t('assessment.disclaimer'), tone: 'muted' });
    b.push({ t: 'table', head: ['Шкала', 'До', 'После', 'Разница'], rows: s.selfAssessment.map((a) => [
      t(`assessment.${a.key}` as MessageKey), a.before?.toString() ?? '—', a.after?.toString() ?? '—',
      a.diff === null ? '—' : (a.diff > 0 ? `+${a.diff}` : String(a.diff)),
    ]) });
    b.push({ t: 'h', text: t('report.section.actions') });
    b.push(ctx.participant.intendedAction.trim() ? { t: 'quote', text: ctx.participant.intendedAction, by: 'определено участником' } : { t: 'p', text: t('report.notRecorded'), tone: 'muted' });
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
  if (full && report.audience === 'participant') {
    b.push({ t: 'h', text: t('report.section.ai') });
    b.push({ t: 'p', text: t('report.ai.unavailable'), tone: 'muted' });
  }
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
