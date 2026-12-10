import { useState } from 'react';
import { TOPIC_KEYS, TOPIC_LABELS_RU } from '../content/schema';
import { createSession, type NewParticipantInput } from '../db/repo';
import { repoCtx } from '../ui/appContext';
import { navigate } from '../ui/router';

const emptyParticipant = (): NewParticipantInput => ({ displayName: '', initialIntent: '', intentCategory: 'self' });

export function NewSessionPage() {
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<'individual' | 'group'>('individual');
  const [people, setPeople] = useState<NewParticipantInput[]>([emptyParticipant()]);
  const [error, setError] = useState<string | null>(null);

  const setP = (i: number, patch: Partial<NewParticipantInput>) =>
    setPeople((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  function changeMode(m: 'individual' | 'group') {
    setMode(m);
    if (m === 'individual') setPeople((ps) => ps.slice(0, 1));
    else if (people.length < 2) setPeople((ps) => [...ps, emptyParticipant()]);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const { session } = await createSession(repoCtx, { title, mode, participants: people });
      navigate(`/sessions/${session.id}`);
    } catch (err) {
      setError((err as Error).message.includes('initialIntent') || (err as Error).message.includes('displayName')
        ? 'Заполните имя (псевдоним) и исходный запрос каждого участника'
        : (err as Error).message);
    }
  }

  return (
    <section>
      <h1>Новая сессия</h1>
      <form onSubmit={submit} className="form">
        <label>
          Название
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="необязательно" />
        </label>
        <fieldset>
          <legend>Режим</legend>
          <label className="check">
            <input type="radio" name="mode" checked={mode === 'individual'} onChange={() => changeMode('individual')} /> Индивидуальная
          </label>
          <label className="check">
            <input type="radio" name="mode" checked={mode === 'group'} onChange={() => changeMode('group')} /> Групповая
          </label>
        </fieldset>
        {people.map((p, i) => (
          <fieldset key={i}>
            <legend>Участник {i + 1}</legend>
            <label>
              Имя или псевдоним
              <input required value={p.displayName} onChange={(e) => setP(i, { displayName: e.target.value })} />
            </label>
            <label>
              Исходный запрос (после начала изменить нельзя)
              <textarea required rows={3} value={p.initialIntent} onChange={(e) => setP(i, { initialIntent: e.target.value })} />
            </label>
            <label>
              Тема запроса
              <select value={p.intentCategory} onChange={(e) => setP(i, { intentCategory: e.target.value as NewParticipantInput['intentCategory'] })}>
                {TOPIC_KEYS.map((k) => <option key={k} value={k}>{TOPIC_LABELS_RU[k]}</option>)}
                <option value="other">Другое</option>
              </select>
            </label>
            {mode === 'group' && people.length > 2 && (
              <button type="button" onClick={() => setPeople((ps) => ps.filter((_, j) => j !== i))}>Убрать участника</button>
            )}
          </fieldset>
        ))}
        {mode === 'group' && (
          <button type="button" onClick={() => setPeople((ps) => [...ps, emptyParticipant()])}>+ Участник</button>
        )}
        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" className="primary">Создать сессию</button>
      </form>
    </section>
  );
}
