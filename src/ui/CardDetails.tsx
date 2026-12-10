import { useState } from 'react';
import { TOPIC_KEYS, TOPIC_LABELS_RU, type Card, type TopicKey } from '../content/schema';

/** Card body with a topic selector: question + editorial cue for the chosen topic. */
export function CardDetails({ card, initialTopic, compact = false }: { card: Card; initialTopic?: TopicKey | null; compact?: boolean }) {
  const [topic, setTopic] = useState<TopicKey>(initialTopic ?? 'self');
  return (
    <div className="card-details">
      <div className="card-head">
        <span className="num big">{card.id}</span>
        <div>
          <div className="ru big">{card.names.ru}</div>
          <div className="iast">{card.names.iast} · <span lang="sa">{card.names.devanagari ?? 'деванагари не установлено'}</span></div>
          <div className="muted">Уровень {card.level}</div>
        </div>
      </div>
      <p><strong>Основное значение:</strong> {card.coreMeaning}</p>
      <p><strong>Вопрос для размышления:</strong> {card.reflectionQuestion}</p>
      <label>
        Тема
        <select value={topic} onChange={(e) => setTopic(e.target.value as TopicKey)} aria-label="Тема карточки">
          {TOPIC_KEYS.map((k) => <option key={k} value={k}>{TOPIC_LABELS_RU[k]}</option>)}
        </select>
      </label>
      <div className="topic-box">
        <p><strong>Вопрос:</strong> {card.topicQuestions[topic]}</p>
        <p>
          <strong>Подсказка:</strong> {card.topicCues[topic]}{' '}
          <span className="tag">авторская подсказка, не проверенный комментарий</span>
        </p>
      </div>
      {!compact && (
        <>
          <p className="muted"><strong>Протокол проводника:</strong> {card.facilitatorProtocol}</p>
          <p className="muted">
            Исторический контекст: {card.historicalContext ?? 'ожидает проверки'}. Статус: {card.verificationStatus}.
          </p>
        </>
      )}
    </div>
  );
}
