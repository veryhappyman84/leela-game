import { expect, test, type Page } from '@playwright/test';

async function createGroupSession(page: Page) {
  await page.goto('/#/sessions/new');
  await page.getByLabel('Название').fill('E2E группа');
  await page.getByLabel('Групповая').check();
  const sets = page.locator('fieldset', { hasText: 'Участник' });
  await sets.nth(0).getByLabel('Имя или псевдоним').fill('Анна');
  await sets.nth(0).getByLabel(/Исходный запрос/).fill('Найти направление в работе');
  await sets.nth(1).getByLabel('Имя или псевдоним').fill('Борис');
  await sets.nth(1).getByLabel(/Исходный запрос/).fill('Понять отношения');
  await page.getByRole('button', { name: 'Создать сессию' }).click();
  await expect(page.getByRole('heading', { name: 'E2E группа' })).toBeVisible();
}

async function roll(page: Page, d: number) {
  await page.getByRole('group', { name: 'Значение кубика' }).getByRole('button', { name: String(d), exact: true }).click();
  await page.getByRole('button', { name: 'Подтвердить ход' }).click();
}

test('catalog: 72 cards, search by number, IAST and Russian', async ({ page }) => {
  await page.goto('/#/cards');
  await expect(page.getByText('Найдено: 72')).toBeVisible();
  const search = page.getByLabel('Поиск карточек');
  await search.fill('54');
  await expect(page.locator('.card-tile')).toHaveCount(1);
  await search.fill('Bhakti');
  await expect(page.locator('.card-tile', { hasText: 'Преданность' })).toBeVisible();
  await search.fill('преданность');
  await page.locator('.card-tile', { hasText: 'Преданность' }).click();
  await expect(page.getByText('Bhaktiloka')).toBeVisible();
  await page.getByLabel('Тема карточки').selectOption('career');
  await expect(page.getByText('авторская подсказка, не проверенный комментарий')).toBeVisible();
});

test('works offline after first load (service worker cache)', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload(); // let the SW take control
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Офлайн' })).toBeVisible();
  await page.getByRole('link', { name: 'Карточки' }).click();
  await expect(page.getByText('Найдено: 72')).toBeVisible();
  await page.goto('/#/cards/68');
  await expect(page.getByText('Vaikuṇṭhaloka')).toBeVisible();
  await context.setOffline(false);
});

test('group session: independent routes, correction, survives reload', async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  await createGroupSession(page);
  await page.getByRole('button', { name: 'Начать сессию' }).click();
  await expect(page.getByTestId('session-status')).toHaveText('Идёт');

  // Anna: 3 (no entry), 6 (entry 1→6), 4 → 10
  await roll(page, 3);
  await expect(page.getByTestId('player-status')).toHaveText('Ждёт входа');
  await roll(page, 6);
  await expect(page.getByTestId('player-position')).toContainText('6');
  await roll(page, 4);
  await expect(page.getByTestId('player-position')).toContainText('10');

  // Boris is still waiting
  await page.getByRole('tab', { name: 'Борис' }).click();
  await expect(page.getByTestId('player-status')).toHaveText('Ждёт входа');
  await expect(page.getByTestId('initial-intent')).toHaveText('Понять отношения');
  await roll(page, 6);
  await expect(page.getByTestId('player-position')).toContainText('6');

  // Anna: cancel last move (4) → back to 6
  await page.getByRole('tab', { name: 'Анна' }).click();
  await page.getByTestId('journal-row').last().getByRole('button', { name: 'Отменить' }).click();
  await expect(page.getByTestId('player-position')).toContainText('6');
  await expect(page.getByTestId('journal-row').last()).toContainText('отменено');

  // Note on a move
  await page.getByTestId('journal-row').nth(1).getByRole('button', { name: /Заметка/ }).click();
  await page.getByLabel('Текст заметки').fill('Ощущение начала');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByText('Ощущение начала')).toBeVisible();

  // Pause, reload, state persists
  await page.getByRole('button', { name: 'Пауза' }).click();
  await expect(page.getByTestId('session-status')).toHaveText('Пауза');
  await page.reload();
  await expect(page.getByTestId('session-status')).toHaveText('Пауза');
  await expect(page.getByTestId('player-position')).toContainText('6');
  await expect(page.getByTestId('journal-row')).toHaveCount(3);
  await page.getByRole('button', { name: 'Продолжить' }).click();

  // End early → explicitly incomplete
  await page.getByRole('button', { name: 'Завершить сессию' }).click();
  await expect(page.getByTestId('session-status')).toHaveText(/досрочно/);
  await expect(page.getByText(/промежуточный результат/)).toBeVisible();
});

test('import rejects invalid file', async ({ page }) => {
  await page.goto('/#/sessions');
  await page.locator('input[type=file]').setInputFiles({
    name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'leela-ai-export', formatVersion: 99 })),
  });
  await expect(page.getByRole('alert')).toContainText('Импорт отклонён');
});

test('@mobile catalog and session fit a phone screen', async ({ page }) => {
  await page.goto('/#/cards');
  await expect(page.getByText('Найдено: 72')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
  await createGroupSession(page);
  await page.getByRole('button', { name: 'Начать сессию' }).click();
  await roll(page, 6);
  await expect(page.getByTestId('player-position')).toContainText('6');
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
});

test('keyboard: dice buttons reachable and operable', async ({ page }) => {
  await createGroupSession(page);
  await page.getByRole('button', { name: 'Начать сессию' }).focus();
  await page.keyboard.press('Enter');
  const six = page.getByRole('group', { name: 'Значение кубика' }).getByRole('button', { name: '6', exact: true });
  await six.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Подтвердить ход' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('player-position')).toContainText('6');
});

test('stage C: intent evolution, timeline, statistics, report versions, PDF offline', async ({ page, context }) => {
  page.on('dialog', (d) => d.accept());
  await createGroupSession(page);
  await page.getByRole('button', { name: 'Начать сессию' }).click();
  await roll(page, 6);
  await roll(page, 4);
  await expect(page.getByTestId('player-position')).toContainText('10');

  // Intermediate intent requires participant confirmation
  await page.getByText(/Уточнить запрос/).click();
  await page.getByLabel('Новая формулировка запроса').fill('Найти работу, где я полезна');
  const save = page.getByRole('button', { name: 'Записать уточнение запроса' });
  await expect(save).toBeDisabled();
  await page.locator('.intent-box').getByLabel('Участник подтвердил эту формулировку').check();
  await save.click();
  await expect(page.getByTestId('current-intent')).toHaveText('Найти работу, где я полезна');
  await expect(page.getByTestId('initial-intent')).toHaveText('Найти направление в работе');

  // Allow export
  await page.getByText('Финальный запрос и итоги').click();
  await page.getByLabel(/Разрешает экспорт своих отчётов/).click();
  await expect(page.getByLabel(/Разрешает экспорт своих отчётов/)).toBeChecked();

  // Journey page
  await page.getByRole('link', { name: /Хронология, статистика и отчёты/ }).click();
  await expect(page.getByRole('heading', { name: /Анна: путь участника/ })).toBeVisible();
  await expect(page.getByTestId('timeline-move')).toHaveCount(2);
  await expect(page.getByTestId('timeline')).toContainText('Intermediate Intent');
  await page.getByTestId('timeline-move').last().getByRole('link', { name: /^10 / }).click();
  await expect(page).toHaveURL(/#\/cards\/10$/);
  await page.goBack();

  await page.getByRole('tab', { name: 'Статистика' }).click();
  await expect(page.getByTestId('stats')).toContainText('Всего бросков');

  await page.getByRole('tab', { name: 'Отчёты' }).click();
  await page.getByRole('button', { name: 'Создать новую версию отчёта' }).click();
  await expect(page.getByTestId('report-versions').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('report-view')).toContainText('не AI-интерпретация');
  await expect(page.getByTestId('report-view')).not.toContainText('Понять отношения'); // other participant's intent

  // New move makes the report stale
  await page.getByRole('link', { name: /← Сессия/ }).click();
  await roll(page, 2);
  await page.getByRole('link', { name: /Хронология, статистика и отчёты/ }).click();
  await page.getByRole('tab', { name: 'Отчёты' }).click();
  await expect(page.getByTestId('report-versions')).toContainText('устарел');
  await page.getByRole('button', { name: 'Создать новую версию отчёта' }).click();
  await expect(page.getByTestId('report-versions').locator('li')).toHaveCount(2);

  // PDF works offline (fonts + WASM precached)
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await page.getByRole('tab', { name: 'Отчёты' }).click();
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Полный' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать PDF' }).click()]);
  const path = await download.path();
  const fs = await import('node:fs');
  const head = fs.readFileSync(path).subarray(0, 5).toString();
  expect(head).toBe('%PDF-');

  // Stage D8: Mock AI report works offline and is clearly labelled as not AI
  await page.getByTestId('ai-report-mock').click();
  await expect(page.getByTestId('report-versions').locator('li')).toHaveCount(3);
  await expect(page.getByTestId('ai-report-tag')).toContainText('Mock, не ИИ');
  await expect(page.getByTestId('report-view')).toContainText('Тестовый ответ Mock-провайдера');
  await expect(page.getByTestId('report-view')).toContainText('Гипотезы ИИ, а не факты');

  // K9: an AI report needs facilitator review before it can be exported or finalized
  await expect(page.getByTestId('ai-review-tag')).toContainText('Needs Facilitator Review');
  await expect(page.getByRole('button', { name: 'Скачать PDF' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Утвердить (финальная)' })).toBeDisabled();
  await page.getByTestId('ai-review-approve').click();
  await expect(page.getByTestId('ai-review-tag')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Скачать PDF' })).toBeEnabled();

  // D11.6: local-model report is unavailable until the facilitator configures it
  await expect(page.getByTestId('ai-report-local')).toBeDisabled();

  // K10: preview of the context that would leave the device (pseudonymised; sending disabled)
  await page.getByTestId('external-preview').locator('summary').click();
  await expect(page.getByTestId('preview-json')).toContainText('"alias": "Участник"');
  await expect(page.getByTestId('preview-json')).not.toContainText('Анна'); // real name replaced by alias
  await expect(page.getByTestId('preview-json')).not.toContainText('Понять отношения'); // no other participant's data
  await expect(page.getByRole('button', { name: /Отправить \(недоступно/ })).toBeDisabled();
  await context.setOffline(false);
});

test('intent evolution: final intent only after individual completion; cancel completion', async ({ page }) => {
  page.on('dialog', (d) => (d.type() === 'prompt' ? d.accept('нужно уйти') : d.accept()));
  await createGroupSession(page);
  await page.getByRole('button', { name: 'Начать сессию' }).click();
  await roll(page, 6);
  await page.getByText('Финальный запрос и итоги').click();
  await expect(page.getByText(/Финальный запрос доступен после завершения пути/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Записать финальный запрос' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Завершить путь участника досрочно' }).click();
  await expect(page.getByTestId('journey-status')).toHaveText('не завершён (закончен до 68)');
  await expect(page.getByRole('button', { name: 'Подтвердить ход' })).toHaveCount(0);

  const form = page.locator('details.final .intent-form');
  await form.getByLabel('Финальная формулировка запроса').fill('Сделать один шаг');
  await form.getByLabel('Нерешённые вопросы').fill('С чего начать?');
  await form.getByLabel('Участник подтвердил эту формулировку').check();
  await form.getByRole('button', { name: 'Записать финальный запрос' }).click();
  await expect(page.getByTestId('final-intent')).toHaveText('Сделать один шаг');

  // Boris plays on independently
  await page.getByRole('tab', { name: 'Борис' }).click();
  await expect(page.getByTestId('journey-status')).toHaveText('идёт');
  await roll(page, 6);

  // Cancel Anna's completion: game resumes, the final intent becomes not actual
  await page.getByRole('tab', { name: 'Анна' }).click();
  await page.getByRole('button', { name: 'Отменить завершение пути' }).click();
  await expect(page.getByTestId('journey-status')).toHaveText('идёт');
  await page.locator('details.final').evaluate((d) => { (d as HTMLDetailsElement).open = true; });
  await expect(page.getByTestId('final-intent')).toHaveText('не записан');
  await page.locator('details.final summary', { hasText: 'Все версии' }).click();
  await expect(page.getByTestId('final-versions')).toContainText('неактуальна');
  await roll(page, 3);
  await expect(page.getByTestId('player-position')).toContainText('9');
});

test('D11.6 AI settings: Mock by default, loopback-only server address, no API keys in the app', async ({ page }) => {
  await page.goto('/#/settings');
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await expect(page.getByLabel(/Mock — тестовый/)).toBeChecked();
  await expect(page.getByLabel('Разрешить локальные модели')).not.toBeChecked();
  await page.getByLabel(/Адрес \(только этот компьютер\)/).fill('https://api.example.com');
  await expect(page.getByTestId('gateway-url-error')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Сохранить' })).toBeDisabled();
  await page.getByLabel(/Адрес \(только этот компьютер\)/).fill('http://127.0.0.1:8787');
  await expect(page.getByTestId('gateway-url-error')).toHaveCount(0);
  await expect(page.getByText(/API-ключи облачных сервисов здесь не вводятся/)).toBeVisible();
  await expect(page.locator('input[name*="key" i], input[placeholder*="sk-" i]')).toHaveCount(0);
});
