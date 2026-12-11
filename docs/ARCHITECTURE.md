# Архитектура LEELA AI (после Stage D11)

```
┌──────────────────────────── Браузер (PWA, офлайн) ────────────────────────────┐
│ UI (React) → repo (Dexie/IndexedDB, журнал событий) → JourneyContext (детерм.) │
│        │                                                                        │
│        ▼                                                                        │
│ AiContext 1.1 (по адресату) → policy gate → pseudonymize → K10 redactions       │
│        │                         (src/ai/policy, privacy, pii, preview)         │
│        ▼                                                                        │
│ KB retrieve (src/kb) → renderPrompt (prompts/, версия + хеш)                    │
│        │                                                                        │
│        ├── MockProvider (по умолчанию, без сети)                                │
│        └── GatewayProvider ──HTTP + Bearer──┐   (отправка в UI выключена)       │
│        ▼                                    │                                   │
│ validateOutput (схема, ссылки, утечки, KB, K9) → semantic (эвристика D11.3)     │
│        ▼                                    │                                   │
│ AI-отчёт: версия отчёта, статус Needs Facilitator Review → approve → экспорт    │
└─────────────────────────────────────────────┼───────────────────────────────────┘
                                              ▼
┌──────────────────────── server/ (локально, 127.0.0.1) ─────────────────────────┐
│ main.ts (node:http, CORS allow list, лимит тела, отмена)                        │
│ gateway.ts: токен → rate limit → схема → адресат/хеш → согласие → лимиты/цены  │
│ registry.ts: mock | openai | anthropic | ollama | disabled                     │
│ providers/: OpenAI SDK · Anthropic SDK · Ollama HTTP (loopback)                 │
│ endpoints.ts (SSRF), consent.ts (SQLite), usage.ts, rateLimit.ts, log.ts        │
│ validateOutput + K9 + смысловая эвристика + вторая локальная модель (опц.)     │
└─────────────────────────────────────────────────────────────────────────────────┘
```

## Слои
| Слой | Где | Инварианты |
|---|---|---|
| Журнал | `src/db`, `src/domain` | события не удаляются; исправления — событием `void` |
| Факты | `src/reports/journeyContext.ts` | детерминированно, без ИИ |
| AI-контекст | `src/ai/contextBuilder.ts` | по адресату; приватное и чужое исключено |
| Приватность | `src/ai/policy.ts`, `privacy.ts`, `pii.ts`, `names.ts`, `preview.ts` | всё выключено по умолчанию; изменения только в копии; падежи и уменьшительные имён |
| Настройки | `src/ai/settings.ts`, `#/settings` | Mock или локальная модель; адрес сервера только loopback; облако приложение не включает |
| Промпты | `prompts/`, `src/ai/prompts` | версии и хеши; тексты контекста помечены как данные |
| Провайдеры | `src/ai/providers` (клиент), `server/providers` (SDK) | SDK и ключи только на сервере |
| Проверка | `src/ai/validateOutput.ts`, `safety.ts`, `semantic.ts` | невалидный ответ не сохраняется; смысловая проверка «подтверждена» только по решению владельца для проверенной второй модели |
| Согласия | `server/consent.ts` | SQLite, срок действия, отзыв, журнал; только идентификаторы и хеши |
| Пилот | `server/pilotPreflight.ts` | проверка конфигурации без сети; запуск — только по разрешению владельца |
| Отчёты | `src/reports/store.ts`, `aiReport.ts`, `document.ts` | версии неизменяемы; AI-версия требует подтверждения проводника |
| Оценка | `src/ai/eval`, `scripts/eval*.ts` | только синтетика; A (конвейер) и B (качество модели) раздельно |
| База знаний | `src/kb` | черновик, не проверена (Stage K); расширяется данными без изменения механики |

## Расширение базы знаний
Новые источники и записи добавляются в `src/kb/data/sources.json` и `entries.json` по схеме `src/kb/schema.ts`;
`npm run content:validate` проверяет связи. Код поиска, промпты и валидатор менять не нужно: разрешённые маркеры
`[KB:id]` берутся из найденных записей. Все записи остаются со статусом черновика до Stage K.

Решения: ADR-0012…0016.
