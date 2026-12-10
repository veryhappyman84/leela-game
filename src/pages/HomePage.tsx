import { boardRules, content } from '../content';

export function HomePage() {
  const confirmed = [...boardRules.confirmedTransitions.entries()].sort((a, b) => a[0] - b[0]);
  return (
    <article className="prose">
      <h1>Лила — игра самопознания</h1>
      <p className="muted">{content.disclaimer}</p>

      <h2>История</h2>
      <p>
        <em>Līlā</em> — «игра»; в индийской философии слово обозначает также божественную игру. Исторические
        предшественники настольной игры — <em>Jñāna Chaupar</em> и <em>Mokṣa Paṭam</em>. Современная версия Хариша
        Джохари содержит 72 клетки. Точная древность конкретного поля не установлена.
      </p>

      <h2>Правила в приложении</h2>
      <p>
        Состояние правил: <strong>{boardRules.status === 'verified' ? 'проверены' : 'неполные'}</strong> (
        <code>{boardRules.rulesVersion}</code>). Автоматический классический режим{' '}
        {boardRules.automaticModeAllowed ? 'включён' : 'выключен'}. Проводник ведёт ручной журнал по физическому полю.
      </p>
      <ul>
        <li>До входа игрок ждёт; положение на 68 до входа не считается посещением.</li>
        <li>Вход — шестёркой: регистрируется рождение (клетка {boardRules.birthCell}) и позиция {boardRules.entryCell}.</li>
        <li>Броски 1–5 до входа фиксируются, фишка не двигается.</li>
        <li>Если бросок выводит за {boardRules.maxCell}, фишка не двигается.</li>
        <li>
          Завершение — только после входа, при точном попадании на {boardRules.goal} или по стреле 54 → 68.
        </li>
        <li>
          Подтверждённые в доступном тексте переходы:{' '}
          {confirmed.map(([f, t]) => `${f} → ${t}`).join(', ')}. Для остальных клеток переход <strong>неизвестен</strong> —
          проводник сверяет с полем и при необходимости указывает фактическую клетку (помечается как ручная корректировка).
        </li>
        <li>Особые серии шестёрок не автоматизированы до утверждения правил.</li>
      </ul>

      <h2>Источники</h2>
      <ul>
        <li>
          <a href="https://www.thelifeartist.org/projects/leela-eng">thelifeartist.org — Leela</a> и{' '}
          <a href="https://www.thelifeartist.org/projects/leela-eng/rules-of-play">Rules of play</a> (вторичная онлайн-версия
          Джохари)
        </li>
        <li>Harish Johari, <em>The Yoga of Snakes and Arrows</em>, 2007.</li>
      </ul>
    </article>
  );
}
