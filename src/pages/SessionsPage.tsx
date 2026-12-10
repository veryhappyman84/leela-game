import { useEffect, useRef, useState } from 'react';
import type { Session } from '../domain/model';
import { exportData, importData, listSessions } from '../db/repo';
import { repoCtx } from '../ui/appContext';
import { STATUS_RU, fmtTime } from '../ui/labels';

export function downloadJson(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function SessionsPage() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const reload = () => listSessions(repoCtx).then(setSessions);
  useEffect(() => { void reload(); }, []);

  async function onExport() {
    const data = await exportData(repoCtx);
    downloadJson(`leela-export-${new Date().toISOString().slice(0, 10)}.json`, data);
  }

  async function onImport(file: File) {
    try {
      const text = await file.text();
      let raw: unknown;
      try { raw = JSON.parse(text); } catch { throw new Error('Файл не является корректным JSON'); }
      const r = await importData(repoCtx, raw);
      setMessage({ ok: true, text: `Импортировано сессий: ${r.sessions}, событий: ${r.events}` });
      await reload();
    } catch (e) {
      setMessage({ ok: false, text: `Импорт отклонён: ${(e as Error).message}` });
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  return (
    <section>
      <h1>Сессии</h1>
      <div className="toolbar">
        <a className="button primary" href="#/sessions/new">Новая сессия</a>
        <button type="button" onClick={onExport} disabled={!sessions?.length}>Экспорт всех (JSON)</button>
        <label className="button">
          Импорт JSON
          <input ref={fileRef} type="file" accept="application/json,.json" hidden
            onChange={(e) => e.target.files?.[0] && onImport(e.target.files[0])} />
        </label>
      </div>
      {message && <p role="alert" className={message.ok ? 'ok' : 'error'}>{message.text}</p>}
      {sessions === null ? <p>Загрузка…</p> : sessions.length === 0 ? (
        <p className="muted">Сессий пока нет. Данные хранятся только на этом устройстве.</p>
      ) : (
        <ul className="list">
          {sessions.map((s) => (
            <li key={s.id}>
              <a href={`#/sessions/${s.id}`}>
                <strong>{s.title || 'Без названия'}</strong> · {s.mode === 'group' ? `группа (${s.participantIds.length})` : 'индивидуальная'}
                {' · '}{STATUS_RU[s.status]} · {fmtTime(s.createdAt)}
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
