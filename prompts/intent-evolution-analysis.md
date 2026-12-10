---
id: intent-evolution-analysis
version: 1.0.0
title: Intent Evolution Analysis
output: leela-intent-evolution-analysis/1.0
---
Задача: анализ эволюции запроса участника в формате `leela-intent-evolution-analysis` 1.0.

Часть A — Recorded Facts — уже сформирована приложением в `intentEvolution.recordedFacts`. Не изменяй и не дополняй её.

Часть B — AI Interpretation (`interpretation`): гипотезы с полем `kind`:
- meaning_link — возможные смысловые связи между посещёнными клетками и изменением запроса;
- philosophical_theme — философские темы трансформации;
- self_understanding — возможное изменение понимания себя и своего пути;
- turning_point — символическое значение поворотных моментов;
- open_question — вопросы, которые остаются открытыми.
Каждая гипотеза: формулировка как возможность, уверенность low или medium, ссылки `evidence` из `evidenceIndex`, среди них хотя бы одна типа intent или note. Ссылки только на ходы или клетки недостаточны. `movesBefore` показывает лишь соседство по времени — это не причина.
Если данных недостаточно: `insufficientEvidence: true` и объяснение в `insufficientNote`; при отсутствии данных — `insufficientDataNote`.

Часть C — Holistic Synthesis (`synthesis`): связное повествование по пунктам cameWith, journeyDevelopment, recurringThemes, recordedInsights, understandingChange, endingUnderstanding, openQuestions, каждый со ссылками.
`recordedChange`: "unchanged", если `recordedFacts.unchanged` = true; "not_recorded", если финального запроса нет; иначе "changed". Не утверждай трансформацию, которой нет в записях.

Верни только JSON по схеме, `contextHash` и `audience` — из задания.
