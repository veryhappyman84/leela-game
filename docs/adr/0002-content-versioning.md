# ADR-0002: Версионирование контента и миграции

Статус: принято.

## Решение
- Исходный файл пакета хранится как есть: `content/source/cells.v1.2-draft.json`.
- `src/content/migrations.ts` содержит по одной миграции на формат пакета. Миграция превращает исходник в нормализованный `ContentBundle` (`schemaVersion: 1`). Старые миграции не редактируются.
- `npm run content:build` генерирует `src/content/generated/content.json` (коммитится). `npm run content:validate` и тест проверяют, что он совпадает с исходником.
- В бандле хранятся `contentVersion`, `boardEdition`, `verificationStatus`, `migratedFrom`, дисклеймер.
- `topics` → `topicQuestions` (вопросы), `topicInterpretations` → `topicCues` (авторские подсказки). Подсказки нигде не называются проверенным комментарием.
- Каждая сессия запоминает `contentVersion`, `boardEdition`, `rulesVersion`, с которыми она шла.

## Версии базы данных
Схема IndexedDB версионируется через `db.version(n).stores(...).upgrade(...)` в `src/db/db.ts`. Формат экспорта имеет собственный `formatVersion`; импорт другой версии отклоняется.
