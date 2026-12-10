import { useCallback, useEffect, useState } from 'react';
import {
  endSession, exportData, loadSession, pauseSession, resumeSession, startSession, type SessionBundle,
} from '../db/repo';
import { formatDuration, sessionActiveMs, sessionPausedMs } from '../db/time';
import { repoCtx } from '../ui/appContext';
import { STATUS_RU, fmtTime } from '../ui/labels';
import { ParticipantPanel } from '../ui/ParticipantPanel';
import { downloadJson } from './SessionsPage';

/** Current time, re-rendering every second while the session runs. */
function useNow(active: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [active]);
  return new Date();
}

export function SessionPage({ id }: { id: string }) {
  const [bundle, setBundle] = useState<SessionBundle | null | undefined>(undefined);
  const [tab, setTab] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => loadSession(repoCtx, id).then(setBundle), [id]);
  useEffect(() => { void reload(); }, [reload]);
  const now = useNow(bundle?.session.status === 'active');

  if (bundle === undefined) return <p>Загрузка…</p>;
  if (bundle === null) return <p>Сессия не найдена. <a href="#/sessions">К списку</a></p>;
  const { session, participants, events } = bundle;

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    }
    await reload();
  }

  const lifecycle = events.filter((e) => e.participantId === null);
  const current = participants[Math.min(tab, participants.length - 1)];

  return (
    <section>
      <nav className="pager"><a href="#/sessions">← Сессии</a></nav>
      <h1>{session.title || 'Сессия без названия'}</h1>
      <div className="session-bar">
        <span className={`status status-${session.status}`} data-testid="session-status">{STATUS_RU[session.status]}</span>
        <span>Активное время: <strong data-testid="active-time">{formatDuration(sessionActiveMs(session, now))}</strong></span>
        <span className="muted">Паузы: {formatDuration(sessionPausedMs(session, now))}</span>
        <span className="muted">
          {session.mode === 'group' ? 'Групповая' : 'Индивидуальная'} · контент {session.contentVersion} · правила {session.rulesVersion}
        </span>
      </div>
      <div className="toolbar">
        {session.status === 'draft' && <button className="primary" onClick={() => run(() => startSession(repoCtx, id))}>Начать сессию</button>}
        {session.status === 'active' && <button onClick={() => run(() => pauseSession(repoCtx, id))}>Пауза</button>}
        {session.status === 'paused' && <button className="primary" onClick={() => run(() => resumeSession(repoCtx, id))}>Продолжить</button>}
        {(session.status === 'active' || session.status === 'paused') && (
          <button
            onClick={() => {
              if (window.confirm('Завершить сессию? Если кто-то не дошёл до 68, сессия будет помечена как неполная.')) {
                void run(() => endSession(repoCtx, id));
              }
            }}
          >
            Завершить сессию
          </button>
        )}
        <button onClick={async () => downloadJson(`leela-session-${id.slice(0, 8)}.json`, await exportData(repoCtx, [id]))}>
          Экспорт сессии (JSON)
        </button>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {session.status === 'ended_early' && (
        <p className="warn" role="note">Сессия завершена досрочно: игра не доведена до конца, это промежуточный результат.</p>
      )}

      {participants.length > 1 && (
        <div role="tablist" className="tabs" aria-label="Участники">
          {participants.map((p, i) => (
            <button key={p.id} role="tab" aria-selected={p.id === current.id} onClick={() => setTab(i)}>
              {p.displayName}
            </button>
          ))}
        </div>
      )}
      <ParticipantPanel key={current.id} bundle={bundle} participant={current} onChange={reload} />

      <details className="lifecycle">
        <summary>Журнал сессии ({lifecycle.length})</summary>
        <ol>
          {lifecycle.map((e) => (
            <li key={e.id}>#{e.sequence} · {fmtTime(e.timestampUTC)} · {e.type}{e.comment ? ` · ${e.comment}` : ''}</li>
          ))}
        </ol>
      </details>
    </section>
  );
}
