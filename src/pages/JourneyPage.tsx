import { useCallback, useEffect, useMemo, useState } from 'react';
import { boardRules, content, getCard } from '../content';
import { loadSession, updateNotePermissions, type SessionBundle } from '../db/repo';
import { visibleTo, type Reader } from '../domain/access';
import { finalIntentValidity, journeyCompletion } from '../domain/journeyStatus';
import type { Report, ReportAudience } from '../domain/model';
import { buildJourneyContext } from '../reports/journeyContext';
import {
  addFacilitatorEdit, aiReviewStatus, approveAiReport, deliveryBlockReason, finalizeReport, generateReport, isStale, latestEdits, listReports,
  rejectAiReport,
} from '../reports/store';
import { buildReportDocument, type ReportFormat } from '../reports/document';
import { buildAiContext, serializeAiContext } from '../ai/contextBuilder';
import { fetchGatewayStatus, loadAiSettings, localProvider, localReportBlock, policyFrom } from '../ai/settings';
import { formatDurationMs, t, type MessageKey } from '../i18n';
import { repoCtx } from '../ui/appContext';
import { PermissionEditor } from '../ui/forms';
import { ReportView } from '../ui/ReportView';
import { ExternalPreviewPanel } from '../ui/ExternalPreviewPanel';
import { STATUS_RU, TRANSITION_RU, VISIBILITY_RU, fmtTime } from '../ui/labels';
import { downloadJson } from './SessionsPage';

const deps = { content, rules: boardRules };
type Tab = 'timeline' | 'stats' | 'reports';

export function JourneyPage({ sessionId, participantId }: { sessionId: string; participantId: string }) {
  const [bundle, setBundle] = useState<SessionBundle | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>('timeline');
  const reload = useCallback(() => loadSession(repoCtx, sessionId).then(setBundle), [sessionId]);
  useEffect(() => { void reload(); }, [reload]);

  if (bundle === undefined) return <p>Загрузка…</p>;
  const participant = bundle?.participants.find((p) => p.id === participantId);
  if (!bundle || !participant) return <p>Участник не найден. <a href="#/sessions">К сессиям</a></p>;

  return (
    <section>
      <nav className="pager"><a href={`#/sessions/${sessionId}`}>← Сессия «{bundle.session.title || 'без названия'}»</a></nav>
      <h1>{participant.displayName}: путь участника</h1>
      <p className="muted">Сессия: {STATUS_RU[bundle.session.status]} · журнал ред. {bundle.session.revision}</p>
      <JourneyStatusLine bundle={bundle} participantId={participantId} />
      <div role="tablist" className="tabs" aria-label="Разделы">
        {([['timeline', 'Хронология'], ['stats', 'Статистика'], ['reports', 'Отчёты']] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === 'timeline' && <Timeline bundle={bundle} participantId={participantId} onChange={reload} />}
      {tab === 'stats' && <Stats bundle={bundle} participantId={participantId} />}
      {tab === 'reports' && <Reports bundle={bundle} participantId={participantId} onChange={reload} />}
    </section>
  );
}

function JourneyStatusLine({ bundle, participantId }: { bundle: SessionBundle; participantId: string }) {
  const j = journeyCompletion(bundle.events, participantId, boardRules);
  return (
    <p>Путь участника: <strong data-testid="journey-status">{t(`journey.${j.status}` as MessageKey)}</strong>
      {j.endedBy && <span className="muted small"> ({t(`journey.endedBy.${j.endedBy}` as MessageKey)})</span>}</p>
  );
}

// ---------------------------------------------------------------------------

function CellLink({ id }: { id: number | null }) {
  if (id === null) return <>—</>;
  const c = getCard(id)!;
  return <a href={`#/cards/${id}`}>{id} {c.names.ru} · <span lang="sa">{c.names.devanagari ?? c.names.iast}</span></a>;
}

function Timeline({ bundle, participantId, onChange }: { bundle: SessionBundle; participantId: string; onChange: () => Promise<unknown> }) {
  const [viewer, setViewer] = useState<string>('facilitator');
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reader: Reader = viewer === 'facilitator' ? { role: 'facilitator' } : { role: 'participant', participantId: viewer };
  const ids = bundle.session.participantIds;
  const ctx = useMemo(() => buildJourneyContext(bundle, participantId, 'facilitator', deps), [bundle, participantId]);
  const stepById = new Map(ctx.steps.map((s) => [s.eventId, s]));
  const voidedBy = new Map(bundle.events.filter((e) => e.type === 'void').map((v) => [v.supersedesEventId, v]));
  const intentByEvent = new Map(bundle.intents.map((i) => [i.eventId, i]));
  const validity = useMemo(() => finalIntentValidity(bundle.intents, bundle.events, participantId, boardRules), [bundle, participantId]);
  const notes = bundle.reflections.filter((r) => r.participantId === participantId && visibleTo(r, reader, ids));
  const items = bundle.events.filter((e) => e.participantId === participantId || e.participantId === null);

  return (
    <div>
      <label className="inline">
        Показать глазами:{' '}
        <select value={viewer} onChange={(e) => setViewer(e.target.value)} aria-label="Просмотр от имени">
          <option value="facilitator">Проводник</option>
          {bundle.participants.map((p) => <option key={p.id} value={p.id}>Участник: {p.displayName}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="error">{error}</p>}
      <ol className="timeline" data-testid="timeline">
        <li className="tl-intent"><strong>Исходный запрос:</strong> {bundle.participants.find((p) => p.id === participantId)!.initialIntent}</li>
        {items.map((e) => {
          if (e.participantId === null) {
            if (e.type === 'session_paused' || e.type === 'session_resumed' || e.type === 'session_started' || e.type === 'session_ended') {
              return <li key={e.id} className="tl-life muted">#{e.sequence} · {fmtTime(e.timestampUTC)} · {{ session_started: 'Начало сессии', session_paused: 'Пауза', session_resumed: 'Продолжение', session_ended: 'Окончание сессии' }[e.type]}</li>;
            }
            return null;
          }
          if (e.type === 'void') return null;
          if (e.type === 'participant_finished') {
            return (
              <li key={e.id} className={voidedBy.has(e.id) ? 'tl-life voided' : 'tl-life'} data-testid="timeline-finish">
                #{e.sequence} · {fmtTime(e.timestampUTC)} · <strong>Досрочное завершение пути участника</strong>{e.comment ? ` · причина: ${e.comment}` : ''}
                {voidedBy.has(e.id) && <span className="tag">завершение отменено (запись сохранена)</span>}
              </li>
            );
          }
          const intent = intentByEvent.get(e.id);
          if (intent) {
            return (
              <li key={e.id} className="tl-intent">
                #{e.sequence} · {fmtTime(e.timestampUTC)} · <strong>{intent.kind === 'final' ? 'Final Intent — финальный запрос' : 'Intermediate Intent — уточнение запроса'}</strong>{' '}
                {intent.kind === 'final' && <span className="tag">{t(`finalValidity.${validity.get(intent.id) ?? 'not_actual'}` as MessageKey)}</span>}{' '}
                (ход {intent.moveNumber}{intent.currentCell ? `, клетка ${intent.currentCell}` : ''}): «{intent.newIntent}»
                <div className="muted small">было: «{intent.previousIntent}»{intent.reason ? ` · причина: ${intent.reason}` : ''}{intent.insight ? ` · осознание: ${intent.insight}` : ''}</div>
                {viewer === 'facilitator' && intent.facilitatorComment && <div className="small">Проводник: {intent.facilitatorComment}</div>}
              </li>
            );
          }
          const step = stepById.get(e.id);
          const cancelled = voidedBy.has(e.id);
          return (
            <li key={e.id} className={cancelled ? 'voided' : undefined} data-testid="timeline-move">
              <div className="row-main">
                <span className="seq">#{e.sequence}</span>
                <span>{fmtTime(e.timestampUTC)}</span>
                {e.dice !== null && <span>Кубик {e.dice}</span>}
                <span>{e.transitionType ? TRANSITION_RU[e.transitionType] : e.type}</span>
                {cancelled && <span className="tag">отменено: исключено из статистики</span>}
                {e.manualOverride && <span className="tag">ручная корректировка</span>}
                {step && <span className="tag">{t(`tstatus.${step.transitionStatus}` as MessageKey)}</span>}
              </div>
              <div className="small">
                Откуда: {e.fromCell === null ? (e.transitionType === 'entry' ? 'вход' : '—') : <CellLink id={e.fromCell} />}
                {step?.symbolicCells.length ? <> · символически: <CellLink id={step.symbolicCells[0]} /></> : null}
                {e.landedCell !== null && <> · попадание: <CellLink id={e.landedCell} /></>}
                {e.finalCell !== null && e.finalCell !== e.landedCell && <> · итог: <CellLink id={e.finalCell} /></>}
                {step && step.discussionTopics.length > 0 && <> · темы: {step.discussionTopics.map((k) => t(`topic.${k}` as MessageKey)).join(', ')}</>}
              </div>
              {notes.filter((n) => n.eventId === e.id).map((n) => (
                <div key={n.id} className="tl-note">
                  <span className="tag">{n.authorRole === 'player' ? 'Слова игрока' : 'Проводник'} · {VISIBILITY_RU[n.visibility]}</span> {n.text}
                  {viewer === 'facilitator' && (
                    <button type="button" className="small" onClick={() => setEditing(editing === n.id ? null : n.id)}>Доступ</button>
                  )}
                  {editing === n.id && (
                    <PermissionEditor note={n} onSave={async (perm, consent) => {
                      setError(null);
                      try { await updateNotePermissions(repoCtx, n.id, perm, consent); await onChange(); setEditing(null); return true; }
                      catch (err) { setError((err as Error).message); return false; }
                    }} />
                  )}
                </div>
              ))}
            </li>
          );
        })}
        {notes.filter((n) => n.eventId === null).map((n) => (
          <li key={n.id} className="tl-note"><span className="tag">{n.authorRole === 'player' ? 'Слова игрока' : 'Проводник'} · {VISIBILITY_RU[n.visibility]}</span> {n.text}</li>
        ))}
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Stats({ bundle, participantId }: { bundle: SessionBundle; participantId: string }) {
  const ctx = useMemo(() => buildJourneyContext(bundle, participantId, 'facilitator', deps), [bundle, participantId]);
  const s = ctx.stats;
  const p = ctx.patterns;
  const rows: [string, string | number][] = [
    [t('stat.totalRolls'), s.totalRolls], [t('stat.entryAttempts'), s.entryAttempts],
    [t('stat.timeBeforeEntryMs'), formatDurationMs(s.timeBeforeEntryMs)], [t('stat.sixes'), s.sixes],
    [t('stat.gameplayVisits'), s.gameplayVisits], [t('stat.symbolicEntryEvents'), s.symbolicEntryEvents],
    [t('stat.uniqueCells'), s.uniqueCells], [t('stat.repeatedVisits'), s.repeatedVisits],
    [t('stat.confirmedSnakes'), s.confirmedSnakes], [t('stat.confirmedArrows'), s.confirmedArrows],
    [t('stat.manualTransitions'), s.manualTransitions], [t('stat.manualPositionRecords'), s.manualPositionRecords],
    [t('stat.cancelledEvents'), s.cancelledEvents],
    [t('stat.highestCellAfterEntry'), s.highestCellAfterEntry ?? '—'], [t('stat.finalPosition'), s.finalPosition ?? 'до входа'],
    [t('stat.sessionDurationMs'), formatDurationMs(s.sessionDurationMs)], [t('stat.activeDurationMs'), formatDurationMs(s.activeDurationMs)],
    [t('stat.pauseDurationMs'), formatDurationMs(s.pauseDurationMs)], [t('stat.participantActiveMs'), formatDurationMs(s.participantActiveMs)],
  ];
  return (
    <div data-testid="stats">
      <p className="muted small">Детерминированный расчёт по действующему журналу; отменённые ходы исключены. Время сессии считается до последнего события.</p>
      <table className="kv"><tbody>{rows.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td data-stat={k}>{v}</td></tr>)}</tbody></table>
      <h3>{t('stat.levels')}</h3>
      <table className="grid"><thead><tr>{[1, 2, 3, 4, 5, 6, 7, 8].map((l) => <th key={l}>{l}</th>)}</tr></thead>
        <tbody><tr>{[1, 2, 3, 4, 5, 6, 7, 8].map((l) => <td key={l}>{s.levelDistribution[l]}</td>)}</tr></tbody></table>
      <h3>{t('stat.themes')}</h3>
      <p className="muted small">{t('report.themes.disclaimer', { v: ctx.content.classificationVersion })}</p>
      <table className="grid"><thead><tr><th>Тема</th><th>Игровые</th><th>Символический вход</th></tr></thead>
        <tbody>{ctx.content.themes.map((th) => (
          <tr key={th.key}><td>{th.ru}</td><td>{s.philosophicalThemeDistribution[th.key]}</td><td>{s.symbolicThemeDistribution[th.key]}</td></tr>
        ))}</tbody></table>
      <h3>{t('stat.discussion')}</h3>
      <p>{Object.entries(s.discussionThemeDistribution).filter(([, c]) => c).map(([k, c]) => `${t(`topic.${k}` as MessageKey)}: ${c}`).join(', ') || 'не подтверждены'}</p>
      <h3>{t('stat.topCells')}</h3>
      <ul>{s.topCells.map((c) => <li key={c.key}><CellLink id={c.key} /> — {c.count}</li>)}</ul>
      <h3>{t('report.section.assessment')}</h3>
      <p className="muted small">{t('assessment.disclaimer')}</p>
      <table className="grid"><thead><tr><th>Шкала</th><th>До</th><th>После</th><th>Разница</th></tr></thead>
        <tbody>{s.selfAssessment.map((a) => (
          <tr key={a.key}><td>{t(`assessment.${a.key}` as MessageKey)}</td><td>{a.before ?? '—'}</td><td>{a.after ?? '—'}</td><td>{a.diff === null ? '—' : a.diff > 0 ? `+${a.diff}` : a.diff}</td></tr>
        ))}</tbody></table>
      <h3>{t('report.section.patterns')}</h3>
      <p className="muted small">{t('report.patterns.disclaimer')}</p>
      <ul>
        <li>Повторные клетки: {p.repeatedCells.map((c) => `${c.cell} ×${c.count}`).join(', ') || 'нет'}</li>
        <li>Повторные переходы: {p.repeatedTransitions.map((x) => `${x.from}→${x.to} ×${x.count}`).join(', ') || 'нет'}</li>
        <li>Повторяющиеся темы: {p.recurringThemes.map((x) => `${ctx.content.themes.find((th) => th.key === x.theme)?.ru} (${x.count})`).join(', ') || 'нет'}</li>
        <li>Чаще всего уровни: {p.frequentLevels.map((l) => `${l.level} (${l.count})`).join(', ') || 'нет'}</li>
        <li>Самые долгие промежутки между ходами: {p.longestDwells.map((d) => `#${d.sequence} на ${d.cell}: ${formatDurationMs(d.dwellMs)}`).join('; ') || 'не измеримы'}</li>
        <li>Изменений запроса: {p.intentChanges.length}</li>
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Reports({ bundle, participantId, onChange }: { bundle: SessionBundle; participantId: string; onChange: () => Promise<unknown> }) {
  const participant = bundle.participants.find((p) => p.id === participantId)!;
  const [audience, setAudience] = useState<ReportAudience>('participant');
  const [format, setFormat] = useState<ReportFormat>('short');
  const [reports, setReports] = useState<Report[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [anonymize, setAnonymize] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const list = await listReports(repoCtx, participantId, audience);
    setReports(list);
    setSelected((cur) => (cur && list.some((r) => r.id === cur) ? cur : list[0]?.id ?? null));
  }, [participantId, audience]);
  useEffect(() => { void refresh(); }, [refresh, bundle]);

  const report = reports.find((r) => r.id === selected) ?? null;
  const stale = report ? isStale(report, bundle, deps) : false;
  const blocks = report ? buildReportDocument(report, { format, target: 'screen', stale }) : [];
  const deliveryBlocked = report ? deliveryBlockReason(report) : null;
  const aiSettings = loadAiSettings();
  const localBlock = localReportBlock(aiSettings);
  const review = report ? aiReviewStatus(report) : null;

  async function act(fn: () => Promise<unknown>) {
    setError(null); setBusy(true);
    try { await fn(); await onChange(); await refresh(); } catch (e) { const d = (e as { details?: string[] }).details; setError(`${(e as Error).message}${d?.length ? `: ${d.join('; ')}` : ''}`); } finally { setBusy(false); }
  }

  return (
    <div>
      <div className="toolbar">
        <label className="inline">Адресат{' '}
          <select value={audience} onChange={(e) => setAudience(e.target.value as ReportAudience)} aria-label="Адресат отчёта">
            <option value="participant">{t('report.audience.participant')}</option>
            <option value="facilitator">{t('report.audience.facilitator')}</option>
          </select>
        </label>
        <button className="primary" disabled={busy} onClick={() => act(async () => {
          const r = await generateReport(repoCtx, deps, bundle.session.id, participantId, audience);
          setSelected(r.id);
        })}>Создать новую версию отчёта</button>
        <button disabled={busy} data-testid="ai-report-mock" onClick={() => act(async () => {
          const { generateAiReport } = await import('../reports/aiReport');
          const { MockProvider } = await import('../ai/providers/mock');
          const r = await generateAiReport(repoCtx, deps, bundle.session.id, participantId, audience, new MockProvider());
          setSelected(r.id);
        })}>AI-отчёт: тестовый Mock (без ИИ)</button>
        <button disabled={busy || localBlock !== null} data-testid="ai-report-local" title={localBlock ?? undefined} onClick={() => act(async () => {
          const st = await fetchGatewayStatus(aiSettings);
          const model = st.providers.find((p) => p.kind === 'ollama')?.model ?? 'не задана';
          const { generateAiReport } = await import('../reports/aiReport');
          const r = await generateAiReport(repoCtx, deps, bundle.session.id, participantId, audience,
            localProvider(aiSettings, participantId, audience, model), { policy: policyFrom(aiSettings) });
          setSelected(r.id);
        })}>AI-отчёт: локальная модель (Ollama)</button>
        <button onClick={() => {
          const ai = buildAiContext(buildJourneyContext(bundle, participantId, audience, deps));
          downloadJson(`leela-ai-context-${audience}-rev${bundle.session.revision}.json`, JSON.parse(serializeAiContext(ai)));
        }}>AI-контекст (JSON)</button>
      </div>
      <p className="muted small">Локальные отчёты составляются приложением детерминированно, без LLM и без сети. Данные никуда не передаются.
        Кнопка «AI-отчёт: тестовый Mock» проверяет конвейер AI-отчёта на тестовом провайдере: ответ формируется без ИИ и без сети, внешние провайдеры выключены.
        Локальная модель доступна после настройки на странице «Настройки AI»{localBlock ? ` (сейчас: ${localBlock.toLowerCase()})` : ''}; любой AI-отчёт передаётся участнику только после проверки проводником.</p>
      {error && <p role="alert" className="error">{error}</p>}
      <ExternalPreviewPanel bundle={bundle} participantId={participantId} audience={audience} deps={deps} />
      {reports.length === 0 ? <p className="muted">Версий отчёта пока нет.</p> : (
        <>
          <h3>История версий</h3>
          <ul className="versions" data-testid="report-versions">
            {reports.map((r) => (
              <li key={r.id}>
                <label className="check">
                  <input type="radio" name="report" checked={r.id === selected} onChange={() => setSelected(r.id)} />
                  {t('report.version', { n: r.versionNumber })} · {t(`report.status.${r.status}`)} · {fmtTime(r.createdAt)} · журнал ред. {r.sessionRevision}
                  <span className="tag">{t(`report.tag.${r.completeness}`)}</span>
                  {r.generator === 'llm' && <span className="tag" data-testid="ai-report-tag">{r.model.startsWith('mock:') ? 'AI-разделы: Mock, не ИИ' : 'AI-интерпретация'}</span>}
                  {aiReviewStatus(r) && aiReviewStatus(r) !== 'approved' && <span className="tag warn-tag" data-testid="ai-review-tag">{t(`report.ai.review.${aiReviewStatus(r)}` as MessageKey)}</span>}
                  {isStale(r, bundle, deps) && <span className="tag warn-tag">устарел</span>}
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {report && (
        <>
          <div className="toolbar">
            <div role="group" aria-label="Формат отчёта" className="seg">
              <button aria-pressed={format === 'short'} onClick={() => setFormat('short')}>{t('report.format.short')}</button>
              <button aria-pressed={format === 'full'} onClick={() => setFormat('full')}>{t('report.format.full')}</button>
            </div>
            <label className="check"><input type="checkbox" checked={anonymize} onChange={(e) => setAnonymize(e.target.checked)} /> Анонимизировать имя в PDF</label>
            <button disabled={!participant.allowReportExport || busy || !!deliveryBlocked} onClick={() => act(async () => {
              const { downloadReportPdf } = await import('../pdf/exportPdf');
              await downloadReportPdf(report, { format, anonymize, stale });
            })}>Скачать PDF</button>
            <button disabled={!participant.allowReportExport || !!deliveryBlocked} onClick={() => downloadJson(`leela-report-${report.audience}-v${report.versionNumber}.json`, report)}>JSON отчёта</button>
            {review === 'needs_facilitator_review' && report.status === 'draft' && (
              <>
                <button data-testid="ai-review-approve" onClick={() => act(() => approveAiReport(repoCtx, report.id))}>Проверено проводником: можно передать участнику</button>
                <button data-testid="ai-review-reject" onClick={() => act(() => rejectAiReport(repoCtx, report.id))}>Отклонить AI-отчёт</button>
              </>
            )}
            {report.status === 'draft' && <button disabled={!!deliveryBlocked} onClick={() => act(() => finalizeReport(repoCtx, report.id))}>Утвердить (финальная)</button>}
          </div>
          {deliveryBlocked && <p className="warn small" data-testid="ai-review-blocked">{deliveryBlocked}. Перед передачей участнику прочитайте отчёт целиком и подтвердите его; экспорт и утверждение до этого недоступны.</p>}
          {!participant.allowReportExport && <p className="warn small">Экспорт отключён: участник не дал разрешения на экспорт отчётов (раздел «Финальный запрос и итоги» → «Согласия»).</p>}
          {report.status === 'draft' && <EditsForm report={report} onSave={(field, text) => act(() => addFacilitatorEdit(repoCtx, report.id, field, text))} />}
          <ReportView blocks={blocks} />
        </>
      )}
    </div>
  );
}

function EditsForm({ report, onSave }: { report: Report; onSave: (field: 'commentary' | 'conclusions' | 'recommendations', text: string) => Promise<void> }) {
  const latest = latestEdits(report);
  const fields = (['commentary', 'conclusions', ...(report.audience === 'facilitator' ? ['recommendations'] as const : [])] as const);
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f, latest[f]?.text ?? ''])));
  const labels = { commentary: 'Комментарий проводника', conclusions: 'Выводы проводника', recommendations: 'Рекомендации по сопровождению' };
  return (
    <details className="edits">
      <summary>Правки проводника (история сохраняется: {report.facilitatorEdits.length})</summary>
      {fields.map((f) => (
        <label key={f}>{labels[f]}
          <textarea rows={3} value={vals[f]} onChange={(e) => setVals({ ...vals, [f]: e.target.value })} />
          <button type="button" className="small" onClick={() => onSave(f, vals[f])}>Сохранить «{labels[f]}»</button>
        </label>
      ))}
      <p className="muted small">Сгенерированное содержание версии не изменяется; правки добавляются поверх.</p>
    </details>
  );
}
