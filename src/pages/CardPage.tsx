import { getCard } from '../content';
import { TOPIC_KEYS, type TopicKey } from '../content/schema';
import { CardDetails } from '../ui/CardDetails';

export function CardPage({ id }: { id: number }) {
  const card = getCard(id);
  const t = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('topic');
  const topic = TOPIC_KEYS.includes(t as TopicKey) ? (t as TopicKey) : null;
  if (!card) return <p>Карточка {id} не найдена. <a href="#/cards">К каталогу</a></p>;
  return (
    <section>
      <nav className="pager">
        <a href="#/cards">← Каталог</a>
        {id > 1 && <a href={`#/cards/${id - 1}`}>‹ {id - 1}</a>}
        {id < 72 && <a href={`#/cards/${id + 1}`}>{id + 1} ›</a>}
      </nav>
      <CardDetails key={id} card={card} initialTopic={topic} />
    </section>
  );
}
