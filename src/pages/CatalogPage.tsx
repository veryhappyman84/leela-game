import { useMemo, useState } from 'react';
import { cards } from '../content';
import { searchCards } from '../content/search';
import { LEVEL_COUNT, TOPIC_KEYS, TOPIC_LABELS_RU, type TopicKey } from '../content/schema';

export function CatalogPage() {
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState<number | null>(null);
  const [topic, setTopic] = useState<TopicKey | null>(null);
  const [extended, setExtended] = useState(false);
  const found = useMemo(
    () => searchCards(cards, { query, level, topic, fullText: extended }),
    [query, level, topic, extended],
  );

  return (
    <section>
      <h1>Карточки (72)</h1>
      <div className="filters" role="search">
        <label>
          Поиск
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="номер, название, IAST, деванагари"
            aria-label="Поиск карточек"
          />
        </label>
        <label>
          Уровень
          <select value={level ?? ''} onChange={(e) => setLevel(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Все</option>
            {Array.from({ length: LEVEL_COUNT }, (_, i) => (
              <option key={i + 1} value={i + 1}>{i + 1}</option>
            ))}
          </select>
        </label>
        <label>
          Тема
          <select value={topic ?? ''} onChange={(e) => setTopic((e.target.value || null) as TopicKey | null)}>
            <option value="">Все темы</option>
            {TOPIC_KEYS.map((k) => <option key={k} value={k}>{TOPIC_LABELS_RU[k]}</option>)}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={extended} onChange={(e) => setExtended(e.target.checked)} />
          Расширенный режим (поиск по вопросам и подсказкам)
        </label>
      </div>
      <p className="muted" aria-live="polite">Найдено: {found.length}</p>
      <ul className="card-grid">
        {found.map((c) => (
          <li key={c.id}>
            <a href={`#/cards/${c.id}${topic ? `?topic=${topic}` : ''}`} className="card-tile">
              <span className="num">{c.id}</span>
              <span className="ru">{c.names.ru}</span>
              <span className="iast">{c.names.iast}</span>
              <span className="deva" lang="sa">{c.names.devanagari ?? '—'}</span>
              {extended && topic && <span className="cue">{c.topicCues[topic]}</span>}
              {!extended && <span className="core">{c.coreMeaning}</span>}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
