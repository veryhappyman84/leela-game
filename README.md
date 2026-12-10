# LEELA AI

Офлайн-первый цифровой помощник проводника игры самопознания Лила.

> Контент — **редакционный черновик** (`1.2-draft`), ожидает исторической и лингвистической проверки.
> Полная таблица переходов поля не проверена: автоматический классический режим выключен, доступен ручной журнал.

## Требования
Node.js 22+.

## Команды
```bash
npm install
npm run content:validate   # проверка контента и синхронности бандла
npm run content:build      # пересобрать src/content/generated/content.json из content/source
npm test                   # unit/integration тесты (Vitest)
npm run typecheck
npm run dev                # режим разработки: http://localhost:5173
npm run build              # production-сборка в dist/ (с service worker)
npm run preview            # запустить сборку локально: http://localhost:4173
npm run e2e                # e2e-тесты Playwright (сам собирает и запускает preview)
```

Офлайн-режим (service worker) работает только в production-сборке (`build` + `preview`), не в `dev`.
Данные хранятся в IndexedDB браузера на этом устройстве; переносятся через «Экспорт/Импорт JSON» на экране «Сессии».

Если Playwright не находит браузер, укажите путь: `PW_CHROMIUM_PATH=/path/to/chromium npm run e2e`.

## Документы
- `docs/source-package/` — исходное задание (DEVELOPER.md, NEXT_STAGE.md, AI_PROMPT.md).
- `docs/AUDIT.md`, `docs/BLOCKERS.md`, `docs/adr/` — аудит, блокеры, архитектурные решения.
- `CHANGELOG.md` — изменения по этапам.
