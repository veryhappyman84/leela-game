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
npm run samples            # пересобрать docs/samples/ из вымышленной демо-сессии
```

Офлайн-режим (service worker) работает только в production-сборке (`build` + `preview`), не в `dev`.
Данные хранятся в IndexedDB браузера на этом устройстве; переносятся через «Экспорт/Импорт JSON» на экране «Сессии».

## Аналитика и отчёты (Stage C)
- На экране сессии у участника есть ссылка «Хронология, статистика и отчёты» → `#/sessions/<id>/p/<participant>`.
- Отчёты участника и проводника составляются **локально и детерминированно** (не AI), без сети.
  Каждая генерация — новая неизменяемая версия; правки проводника добавляются поверх; черновик → финальная;
  версия помечается «устарел», если журнал изменился.
- PDF (кириллица, IAST, деванагари, номера страниц, анонимизация) и JSON отчёта доступны, только если участник
  разрешил экспорт. AI-контекст (JSON) собирается отдельно для каждого адресата; во внешнюю LLM ничего не передаётся.
- Попробовать на демо-данных: импортируйте `docs/samples/demo-session-export.json` на экране «Сессии».
- Образцы: `docs/samples/` (краткий отчёт .md, полный PDF, AI-контекст JSON). Скриншоты: `docs/screenshots/`.

Если Playwright не находит браузер, укажите путь: `PW_CHROMIUM_PATH=/path/to/chromium npm run e2e`.

## Документы
- `docs/source-package/` — исходное задание (DEVELOPER.md, NEXT_STAGE.md, AI_PROMPT.md).
- `docs/AUDIT.md`, `docs/BLOCKERS.md`, `docs/adr/` — аудит, блокеры, архитектурные решения.
- `CHANGELOG.md` — изменения по этапам.
- `public/fonts/OFL.txt` — лицензия шрифтов Noto (SIL OFL 1.1).
