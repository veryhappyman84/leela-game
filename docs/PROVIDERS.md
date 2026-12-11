# Настройка AI-провайдеров

Режимы: `mock` (по умолчанию) · `openai` · `anthropic` · `ollama` · `disabled`.
Облачные провайдеры выключены. Все настройки — переменные окружения сервера (`.env.example`).

## Общие параметры провайдера `<P>` = OPENAI | ANTHROPIC | OLLAMA
| Переменная | Значение | По умолчанию |
|---|---|---|
| `LEELA_<P>_ENABLED` | включить провайдер | `false` |
| `LEELA_<P>_MODEL` | идентификатор модели (из документации провайдера). Без него провайдер не включается | — |
| `LEELA_<P>_TIMEOUT_MS` | таймаут запроса | 60000 (Ollama 120000) |
| `LEELA_<P>_MAX_INPUT_TOKENS` | лимит входа; больший запрос отклоняется (`413 input_too_large`) | 32000 (Ollama 8192) |
| `LEELA_<P>_MAX_OUTPUT_TOKENS` | лимит ответа | 4000 (Ollama 2000) |
| `LEELA_<P>_COST_LIMIT_USD` | максимальная оценка стоимости одного запроса | 0.5 |
| `LEELA_<P>_PRICE_INPUT_PER_MTOK`, `..._OUTPUT_PER_MTOK` | цены за 1 млн токенов из актуального прайса провайдера; для платных обязательны | — |
| `LEELA_<P>_ENDPOINT` | адрес API; только разрешённые значения (см. ниже) | официальный |

Модель **не фиксируется в исходном коде**; её задаёт владелец.

## Разрешённые адреса (защита от SSRF)
| Провайдер | Допустимо |
|---|---|
| OpenAI | только `https://api.openai.com` |
| Anthropic | только `https://api.anthropic.com` |
| Ollama | только `http(s)://127.0.0.1`, `localhost`, `[::1]` с любым портом |

URL с логином/паролем, query или fragment отклоняются. Пользователь приложения адрес передать не может.

## OpenAI
Официальный SDK `openai` (версия зафиксирована в `package-lock.json`), `chat.completions` со structured output
(`response_format: json_schema`, `strict`), `max_completion_tokens`. Отказ модели (`refusal`) и обрезанный ответ
(`finish_reason: length`) считаются ошибками и не сохраняются.
```env
LEELA_EXTERNAL_PROVIDERS_ENABLED=true   # решение владельца
LEELA_PAID_API_APPROVED=true            # отдельное решение владельца
LEELA_OPENAI_ENABLED=true
LEELA_OPENAI_MODEL=<модель>
OPENAI_API_KEY=<ключ — только в окружении сервера>
LEELA_OPENAI_PRICE_INPUT_PER_MTOK=<цена>
LEELA_OPENAI_PRICE_OUTPUT_PER_MTOK=<цена>
```

## Anthropic Claude
Официальный SDK `@anthropic-ai/sdk`, Messages API со structured output (`output_config.format: json_schema`).
`stop_reason: refusal` и `max_tokens` считаются ошибками. Параметры аналогичны OpenAI (`LEELA_ANTHROPIC_*`, `ANTHROPIC_API_KEY`).
Резервная модель на стороне сервера провайдера не включена: модель задаётся конфигурацией (может быть добавлено отдельно).

## Ollama
См. `LOCAL_AI_SETUP.md`. Бесплатно, без ключа, данные остаются на компьютере.

## Что нужно для внешней отправки (все условия одновременно)
1. Владелец: `LEELA_EXTERNAL_PROVIDERS_ENABLED=true`; для платного API ещё `LEELA_PAID_API_APPROVED=true`.
2. Провайдер включён, задана модель, ключ, цены.
3. Участник дал согласие на внешний AI (`consentAI`).
4. Проводник просмотрел точный JSON, при необходимости скрыл фрагменты (`docs/PRIVACY_REVIEW.md`) и подтвердил согласие
   для этого провайдера, адресата и хеша контекста.
5. Контекст псевдонимизирован.

## Смысловая проверка второй моделью (D11.4)
```env
LEELA_SEMANTIC_REVIEWER=ollama            # none | ollama | mock; платный провайдер выбрать нельзя
LEELA_SEMANTIC_REVIEWER_VALIDATED=false   # true — только по решению владельца после бенчмарка
```
Бенчмарк: `npm run eval:semantic` (эвристика), `LEELA_EVAL_EXECUTE=1 npm run eval:semantic -- --reviewer ollama [--composite]` (локальная модель).

## Сравнение провайдеров
```bash
npm run eval:compare                         # план и оценка стоимости; ничего не отправляется
npm run eval:compare -- --simulate-ollama    # протокол Ollama на симулированных ответах
LEELA_EVAL_EXECUTE=1 npm run eval:compare -- --execute --providers <список> --budget <USD>
```
Выполнение идёт через тот же реестр (переключатели владельца, ключи) и останавливается при достижении бюджета.
Для платных провайдеров без цен прогон не запускается. Для выполненного прогона создаётся таблица оценки людьми (`*-human-rating.csv`). **Реальные платные прогоны не выполнялись.**

Облачный пилот: `docs/CLOUD_PILOT.md`, `npm run pilot:preflight`.
