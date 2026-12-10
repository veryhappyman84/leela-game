import { useMemo, useState } from 'react';
import type { FinalIntentRecord, GameEvent, Participant, Reflection } from '../domain/model';
import {
  addIntermediateIntent, addReflection, finishParticipantJourney, participantState, previewRoll, recordCell, recordRoll,
  setDiscussionTopics, setFinalIntent, setInitialAssessment, updateParticipant, voidEvent, type SessionBundle,
} from '../db/repo';
import { finalIntentValidity, journeyCompletion, type JourneyCompletion } from '../domain/journeyStatus';
import { boardRules, getCard } from '../content';
import { TOPIC_KEYS, type TopicKey } from '../content/schema';
import type { MoveProposal } from '../domain/journal';
import { t, type MessageKey } from '../i18n';
import { repoCtx } from './appContext';
import { CardDetails } from './CardDetails';
import { AssessmentEditor, IntentForm, TopicPicker, VisibilitySelect } from './forms';
import { PLAYER_STATUS_RU, TRANSITION_RU, VISIBILITY_RU, fmtTime } from './labels';

function cellName(n: number | null) {
  if (n === null) return '—';
  const c = getCard(n);
  return c ? `${n} ${c.names.ru}` : String(n);
}

interface Props {
  bundle: SessionBundle;
  participant: Participant;
  onChange: () => Promise<unknown>;
}

export function ParticipantPanel({ bundle, participant: p, onChange }: Props) {
  const { session, events, reflections, intents, discussions } = bundle;
  const state = useMemo(() => participantState(repoCtx, events, p.id), [events, p.id]);
  const active = session.status === 'active';
  const playing = active || session.status === 'paused';
  const started = session.status !== 'draft';
  const completion = useMemo(() => journeyCompletion(events, p.id, boardRules), [events, p.id]);
  const validity = useMemo(() => finalIntentValidity(intents, events, p.id, boardRules), [intents, events, p.id]);
  const canMove = active && !completion.ended;
  const [error, setError] = useState<string | null>(null);

  const [dice, setDice] = useState<number | null>(null);
  const [overrideOn, setOverrideOn] = useState(false);
  const [overrideCell, setOverrideCell] = useState('');
  const [cellInput, setCellInput] = useState('');
  const [comment, setComment] = useState('');

  let proposal: MoveProposal | null = null;
  let proposalError: string | null = null;
  if (dice !== null && canMove) {
    try { proposal = previewRoll(repoCtx, events, p.id, dice); } catch (e) { proposalError = (e as Error).message; }
  }

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setError(null);
    try {
      await action();
      await onChange();
      return true;
    } catch (e) {
      setError((e as Error).message);
      await onChange();
      return false;
    }
  }

  async function confirmRoll() {
    if (dice === null) return;
    const override = overrideOn && overrideCell ? Number(overrideCell) : undefined;
    const ok = await run(() => recordRoll(repoCtx, session.id, p.id, dice, { overrideFinalCell: override, comment }));
    if (ok) { setDice(null); setOverrideOn(false); setOverrideCell(''); setComment(''); }
  }

  async function confirmCell() {
    const ok = await run(() => recordCell(repoCtx, session.id, p.id, Number(cellInput), comment));
    if (ok) { setCellInput(''); setComment(''); }
  }

  const own = events.filter((e) => e.participantId === p.id && (e.type === 'roll' || e.type === 'cell_recorded'));
  const voided = new Set(state.voidedEventIds);
  const ineffective = new Set(state.ineffectiveEventIds);
  const currentCard = state.position !== null ? getCard(state.position) : undefined;
  const defaultTopic: TopicKey | null = TOPIC_KEYS.includes(p.intentCategory as TopicKey) ? (p.intentCategory as TopicKey) : null;
  const latestTopics = new Map<string, TopicKey[]>();
  for (const d of discussions.filter((x) => x.participantId === p.id)) latestTopics.set(d.eventId, d.topics);
  const myIntents = intents.filter((i) => i.participantId === p.id);
  const usable = myIntents.filter((i) => i.kind === 'intermediate' || validity.get(i.id) !== 'not_actual');
  const currentIntent = usable.length ? usable[usable.length - 1].newIntent : p.initialIntent;
  const finishEvent = completion.finishEventId ? events.find((e) => e.id === completion.finishEventId) : undefined;

  return (
    <div className="participant" data-testid="participant-panel">
      <div className="participant-head">
        <h2>{p.displayName}</h2>
        <p><strong>Исходный запрос:</strong> <span data-testid="initial-intent">{p.initialIntent}</span>
          {' '}<span className="tag">{t(`topic.${p.intentCategory}` as MessageKey)}</span></p>
        {myIntents.length > 0 && <p><strong>Текущая формулировка:</strong> <span data-testid="current-intent">{currentIntent}</span></p>}
        <p>
          Статус: <strong data-testid="player-status">{PLAYER_STATUS_RU[state.status]}</strong> · Позиция:{' '}
          <strong data-testid="player-position">{state.position === null ? 'до входа' : cellName(state.position)}</strong>
        </p>
        <p>Путь участника: <strong data-testid="journey-status">{t(`journey.${completion.status}` as MessageKey)}</strong>
          {completion.endedBy && <span className="muted small"> ({t(`journey.endedBy.${completion.endedBy}` as MessageKey)})</span>}</p>
        <a className="button" href={`#/sessions/${session.id}/p/${p.id}`}>Хронология, статистика и отчёты →</a>
        {playing && !completion.ended && (
          <button type="button" onClick={() => {
            const reason = window.prompt('Завершить путь участника досрочно? Остальные участники продолжат игру. Причина (необязательно):', '');
            if (reason !== null) void run(() => finishParticipantJourney(repoCtx, session.id, p.id, reason));
          }}>Завершить путь участника досрочно</button>
        )}
        {playing && finishEvent && (
          <button type="button" onClick={() => {
            if (window.confirm('Отменить ошибочное завершение пути? Запись о завершении останется в журнале; финальный запрос станет неактуальным.')) {
              void run(() => voidEvent(repoCtx, session.id, finishEvent.id, 'завершение отменено проводником'));
            }
          }}>Отменить завершение пути</button>
        )}
      </div>
      {error && <p role="alert" className="error">{error}</p>}

      {own.length === 0 && (
        <details>
          <summary>Самооценка до игры (необязательно)</summary>
          <AssessmentEditor label="Самооценка до игры" value={p.initialRatings}
            onSave={(v) => run(() => setInitialAssessment(repoCtx, p.id, v))} />
        </details>
      )}

      {canMove && (
        <div className="entry-box">
          <h3>Записать бросок физического кубика</h3>
          <div className="dice" role="group" aria-label="Значение кубика">
            {[1, 2, 3, 4, 5, 6].map((d) => (
              <button key={d} type="button" aria-pressed={dice === d} onClick={() => { setDice(d); setOverrideOn(false); }}>
                {d}
              </button>
            ))}
          </div>
          {proposalError && <p className="error">{proposalError}</p>}
          {proposal && (
            <div className="proposal" data-testid="proposal">
              <p>
                {TRANSITION_RU[proposal.transitionType]}
                {proposal.cells.length > 0 && <>: {proposal.cells.map(cellName).join(' → ')}</>}
              </p>
              {proposal.confirmedTransition && <p className="ok">Переход подтверждён в доступном тексте правил.</p>}
              {proposal.transitionUnknown && (
                <p className="warn">
                  Для клетки {proposal.landedCell} переход в черновике правил не подтверждён. Сверьте с физическим полем.
                </p>
              )}
              {proposal.landedCell !== null && (
                <label className="check">
                  <input type="checkbox" checked={overrideOn} onChange={(e) => setOverrideOn(e.target.checked)} />
                  На поле фишка оказалась на другой клетке (ручная корректировка)
                </label>
              )}
              {overrideOn && (
                <label>
                  Фактическая итоговая клетка
                  <input type="number" min={1} max={boardRules.maxCell} value={overrideCell}
                    onChange={(e) => setOverrideCell(e.target.value)} />
                </label>
              )}
              <label>
                Комментарий
                <input value={comment} onChange={(e) => setComment(e.target.value)} />
              </label>
              <button className="primary" type="button" onClick={confirmRoll}>Подтвердить ход</button>
            </div>
          )}
          <details>
            <summary>Записать фактическую клетку без броска</summary>
            <label>
              Клетка (1–{boardRules.maxCell})
              <input type="number" min={1} max={boardRules.maxCell} value={cellInput}
                onChange={(e) => setCellInput(e.target.value)} aria-label="Фактическая клетка" />
            </label>
            <button type="button" onClick={confirmCell} disabled={!cellInput}>Записать клетку</button>
          </details>
        </div>
      )}
      {!active && (session.status === 'draft' || session.status === 'paused') && (
        <p className="muted">{session.status === 'draft' ? 'Начните сессию, чтобы записывать ходы.' : 'Сессия на паузе.'}</p>
      )}
      {state.status === 'completed' && <p className="ok">Участник дошёл до {boardRules.goal}. Новые ходы невозможны.</p>}

      {playing && !completion.ended && (
        <details className="intent-box">
          <summary>Уточнить запрос ({myIntents.filter((i) => i.kind === 'intermediate').length})</summary>
          <p className="muted small">Исходный запрос не меняется; каждое уточнение сохраняется отдельно и требует подтверждения участника.</p>
          <IntentForm kind="intermediate" onSave={(v) => run(() => addIntermediateIntent(repoCtx, session.id, p.id, v))} />
        </details>
      )}

      {currentCard && (
        <details className="current-card" open>
          <summary>Текущая карточка</summary>
          <CardDetails key={currentCard.id} card={currentCard} initialTopic={defaultTopic} compact />
        </details>
      )}

      <h3>Маршрут и журнал</h3>
      {own.length === 0 ? <p className="muted">Ходов пока нет.</p> : (
        <ol className="journal" data-testid="journal">
          {own.map((e) => (
            <JournalRow key={e.id} e={e} voided={voided.has(e.id)} ineffective={ineffective.has(e.id)}
              canVoid={active} canEdit={started}
              onVoid={() => {
                if (window.confirm(`Отменить ход #${e.sequence}? Запись останется в журнале как отменённая.`)) {
                  void run(() => voidEvent(repoCtx, session.id, e.id, 'отменено проводником'));
                }
              }}
              topics={latestTopics.get(e.id) ?? null}
              suggestedTopic={defaultTopic}
              onTopics={(ts) => run(() => setDiscussionTopics(repoCtx, session.id, p.id, e.id, ts))}
              notes={reflections.filter((r) => r.eventId === e.id && r.participantId === p.id)}
              onNote={(text, role, vis) => run(() => addReflection(repoCtx, {
                sessionId: session.id, participantId: p.id, eventId: e.id, authorRole: role, text, visibility: vis,
              }))}
            />
          ))}
        </ol>
      )}

      {started && <FinalSection participant={p} sessionId={session.id} run={run} completion={completion} validity={validity}
        finals={myIntents.filter((i): i is FinalIntentRecord => i.kind === 'final')} />}
    </div>
  );
}

type Role = 'player' | 'facilitator';
type Vis = Reflection['visibility'];

function JournalRow({ e, voided, ineffective, canVoid, canEdit, onVoid, notes, onNote, topics, suggestedTopic, onTopics }: {
  e: GameEvent; voided: boolean; ineffective: boolean; canVoid: boolean; canEdit: boolean; onVoid: () => void;
  notes: Reflection[]; onNote: (text: string, role: Role, vis: Vis) => Promise<boolean>;
  topics: TopicKey[] | null; suggestedTopic: TopicKey | null; onTopics: (t: TopicKey[]) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [topicsOpen, setTopicsOpen] = useState(false);
  const [text, setText] = useState('');
  const [role, setRole] = useState<Role>('player');
  const [vis, setVis] = useState<Vis>('facilitator');
  return (
    <li className={voided ? 'voided' : ineffective ? 'ineffective' : ''} data-testid="journal-row">
      <div className="row-main">
        <span className="seq">#{e.sequence}</span>
        <span>{fmtTime(e.timestampUTC)}</span>
        {e.dice !== null && <span className="die">Кубик {e.dice}</span>}
        <span>{e.transitionType ? TRANSITION_RU[e.transitionType] : e.type}</span>
        {e.landedCell !== null && <span>→ {cellName(e.landedCell)}{e.finalCell !== e.landedCell ? ` → ${cellName(e.finalCell)}` : ''}</span>}
        {e.manualOverride && <span className="tag">ручная корректировка</span>}
        {voided && <span className="tag">отменено</span>}
        {ineffective && <span className="tag">не действует после исправления</span>}
        {topics && topics.length > 0 && <span className="tag">темы: {topics.map((k) => t(`topic.${k}` as MessageKey)).join(', ')}</span>}
        {e.comment && <span className="muted">«{e.comment}»</span>}
        {canVoid && !voided && <button type="button" className="small" onClick={onVoid}>Отменить</button>}
        {canEdit && !voided && <button type="button" className="small" onClick={() => setTopicsOpen(!topicsOpen)}>Темы</button>}
        {canEdit && <button type="button" className="small" onClick={() => setOpen(!open)}>Заметка ({notes.length})</button>}
      </div>
      {topicsOpen && (
        <TopicPicker current={topics} suggested={suggestedTopic}
          onConfirm={async (ts) => { const ok = await onTopics(ts); if (ok) setTopicsOpen(false); return ok; }} />
      )}
      {notes.length > 0 && (
        <ul className="notes">
          {notes.map((r) => (
            <li key={r.id}>
              <span className="tag">{r.authorRole === 'player' ? 'Игрок' : 'Проводник'} · {VISIBILITY_RU[r.visibility]}</span> {r.text}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="note-form">
          <textarea rows={2} value={text} onChange={(ev) => setText(ev.target.value)} aria-label="Текст заметки" />
          <select value={role} onChange={(ev) => setRole(ev.target.value as Role)} aria-label="Автор">
            <option value="player">Слова игрока</option>
            <option value="facilitator">Заметка проводника</option>
          </select>
          <VisibilitySelect value={vis} onChange={setVis} />
          <button type="button" disabled={!text.trim()} onClick={async () => {
            if (await onNote(text, role, vis)) { setText(''); setOpen(false); }
          }}>Сохранить</button>
        </div>
      )}
    </li>
  );
}

function FinalSection({ participant: p, sessionId, run, completion, finals, validity }: {
  participant: Participant; sessionId: string; run: (a: () => Promise<unknown>) => Promise<boolean>;
  completion: JourneyCompletion; finals: FinalIntentRecord[]; validity: Map<string, string>;
}) {
  const current = finals.find((f) => validity.get(f.id) === 'current');
  const legacy = p.finalIntent || p.insights || p.intendedAction;
  return (
    <details className="final">
      <summary>Финальный запрос и итоги</summary>
      <p><strong>Финальный запрос:</strong> <span data-testid="final-intent">{current?.newIntent ?? 'не записан'}</span></p>
      {current && (
        <ul className="small">
          {current.insight && <li>Главное осознание: {current.insight}</li>}
          {current.answerToInitialQuestion && <li>Ответ на исходный вопрос: {current.answerToInitialQuestion}</li>}
          {current.openQuestions && <li>Нерешённые вопросы: {current.openQuestions}</li>}
          {current.nextActions && <li>Дальнейшие действия: {current.nextActions}</li>}
        </ul>
      )}
      {finals.length > 0 && (
        <details>
          <summary>Все версии финального запроса ({finals.length})</summary>
          <ol className="small" data-testid="final-versions">
            {finals.map((f) => (
              <li key={f.id}>{fmtTime(f.createdAt)} · «{f.newIntent}» · <span className="tag">{t(`finalValidity.${validity.get(f.id) ?? 'not_actual'}` as MessageKey)}</span></li>
            ))}
          </ol>
        </details>
      )}
      {completion.ended ? (
        <IntentForm kind="final" onSave={(v) => run(() => setFinalIntent(repoCtx, sessionId, p.id, v))} />
      ) : (
        <p className="muted small">Финальный запрос доступен после завершения пути участника: 68 после входа, досрочное завершение или окончание сессии. Пауза не является завершением. Записывать его необязательно.</p>
      )}
      {legacy && (
        <div className="muted small" data-testid="legacy-final">
          <p>Данные прежней версии (только чтение, не подтверждены как финальный запрос):</p>
          <ul>
            {p.finalIntent && <li>Финальный запрос: {p.finalIntent}</li>}
            {p.insights && <li>Осознания: {p.insights}</li>}
            {p.intendedAction && <li>Намеченное действие: {p.intendedAction}</li>}
          </ul>
        </div>
      )}
      <AssessmentEditor label="Самооценка после игры" value={p.finalRatings}
        onSave={(v) => run(() => updateParticipant(repoCtx, p.id, { finalRatings: v }))} />
      <fieldset>
        <legend>Согласия участника</legend>
        <label className="check">
          <input type="checkbox" checked={p.allowReportExport}
            onChange={(e) => void run(() => updateParticipant(repoCtx, p.id, { allowReportExport: e.target.checked }))} />
          Разрешает экспорт своих отчётов (PDF / JSON)
        </label>
        <label className="check">
          <input type="checkbox" checked={p.consentAI}
            onChange={(e) => void run(() => updateParticipant(repoCtx, p.id, { consentAI: e.target.checked }))} />
          Согласен на передачу разрешённых данных внешней LLM (этап D; сейчас ничего не передаётся)
        </label>
        <label className="check">
          <input type="checkbox" checked={p.consentSharing}
            onChange={(e) => void run(() => updateParticipant(repoCtx, p.id, { consentSharing: e.target.checked }))} />
          Согласен на сравнение с прошлыми играми
        </label>
      </fieldset>
    </details>
  );
}
