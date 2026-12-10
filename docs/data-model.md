# Модель данных (версия 3)

Источник истины — Zod-схемы в `src/domain/model.ts`. Старые формы заморожены в `src/db/migrations.ts`.

| Версия | IndexedDB | Экспорт | Что изменилось |
|---|---|---|---|
| 1 | 1 | formatVersion 1 | Stage B: сессии, участники, журнал, заметки |
| 2 | 2 | formatVersion 2 | Stage C: самооценка (7 шкал), запросы, темы обсуждения, права заметок, версии отчётов |
| 3 | 3 | formatVersion 3 | Intent Evolution: `participant_finished`, расширенный Final Intent, единый источник, виды отчётов |

## Журнал (GameEvent.type)
`session_started`, `session_paused`, `session_resumed`, `session_ended`, `roll`, `cell_recorded`, `void`,
`intent_updated`, `intent_finalized`, `participant_finished`.
`void` отменяет ход или досрочное завершение; исходное событие остаётся.

## Запросы (intents)
- `IntermediateIntentRecord`: время, номер хода, клетка, было, стало, причина, осознание, комментарий проводника, подтверждение участника.
- `FinalIntentRecord`: те же поля плюс исходный запрос, последнее уточнение, ответ на исходный вопрос, нерешённые вопросы,
  дальнейшие действия, статус пути при записи, отметка миграции.

## Вычисляется, не хранится
- Статус пути участника (`journeyCompletion`): IN_PROGRESS / PAUSED / COMPLETED / INCOMPLETE.
- Актуальность версий финального запроса (`finalIntentValidity`): current / superseded / not_actual.
- Устаревание отчёта (`isStale`) и AI-контекста (`isAiContextStale`) — по SHA-256 канонического входа.

## Устаревшие поля участника (только чтение)
`finalIntent`, `insights`, `intendedAction`, `answerStatus` — хранят лишь то, что не удалось перенести в подтверждённую запись.
