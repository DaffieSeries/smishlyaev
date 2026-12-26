import { test, expect } from '@playwright/test';
import ExcelJS from 'exceljs';

// отключаем HTML5-валидацию (required/min/step),
// чтобы негативные тесты доходили до серверной валидации Laravel
async function disableHtmlValidation(page) {
  await page.locator('form').evaluate((form) => form.setAttribute('novalidate', ''));
}

// Создание клиента через UI
async function createClient(page, { name, phone = '' }) {
  await page.goto('/clients');
  await page.getByRole('link', { name: '+ Клиент' }).click();
  await page.getByLabel('Имя').fill(name);
  if (phone) {
    await page.getByLabel('Телефон').fill(phone);
  }
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByText('Клиент добавлен.')).toBeVisible();
}

// Создание блюда через UI
async function createDish(page, { name, price }) {
  await page.goto('/dishes');
  await page.getByRole('link', { name: '+ Блюдо' }).click();
  await page.getByLabel('Название').fill(name);
  await page.getByLabel('Цена').fill(price);
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByText('Блюдо добавлено.')).toBeVisible();
}

// подпись опции содержит телефон («Имя · +7...»),
// точная label не совпадает — выбираем опцию по её value
async function selectClient(page, clientName) {
  const option = page.locator('#client_id option').filter({ hasText: clientName });
  await page.getByLabel('Клиент').selectOption(await option.getAttribute('value'));
}

// Генерация XLSX в памяти — для тестов импорта
async function excelBuffer(headerRow, dataRows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Клиенты');
  ws.addRow(headerRow);
  for (const row of dataRows) {
    ws.addRow(row);
  }
  return wb.xlsx.writeBuffer();
}

// на странице 3 формы — работаем только с карточкой «Клиенты»;
// .first() — подстраховка на случай strict mode violation.
// Возвращает ответ сервера на POST импорта, чтобы тест
// сразу показал HTTP-код, если сервер упал
async function importExcel(page, buffer) {
  await page.goto('/excel');
  const card = page.locator('section.card').filter({
    has: page.getByRole('heading', { name: 'Клиенты', exact: true }),
  });
  await card.locator('input[type="file"]').setInputFiles({
    name: 'clients.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  });

  const postResponse = page.waitForResponse(
    (response) => response.request().method() === 'POST',
  );
  await card.getByRole('button', { name: 'Импортировать' }).first().click();

  return postResponse;
}

// Уникальное имя, чтобы тесты не мешали друг другу на общих данных
function uniq(prefix) {
  return `${prefix} ${Date.now()}`;
}

// ================= Позитивные сценарии =================

test.describe('Позитивные', () => {

  // 1. Создание нового клиента с телефоном
  test('создание клиента с телефоном', async ({ page }) => {
    const name = uniq('Иван Иванов');

    await page.goto('/clients');
    await page.getByRole('link', { name: '+ Клиент' }).click();
    await page.getByLabel('Имя').fill(name);
    await page.getByLabel('Телефон').fill('+7 900 123-45-67');
    await page.getByRole('button', { name: 'Сохранить' }).click();

    await expect(page).toHaveURL(/\/clients$/);
    await expect(page.getByText('Клиент добавлен.')).toBeVisible();

    const row = page.getByRole('row').filter({ hasText: name });
    await expect(row).toContainText('+7 900 123-45-67');
  });

  // 2. Создание нового клиента без телефона
  test('создание клиента без телефона', async ({ page }) => {
    const name = uniq('Пётр Петров');

    await page.goto('/clients');
    await page.getByRole('link', { name: '+ Клиент' }).click();
    await page.getByLabel('Имя').fill(name);
    // поле «Телефон» оставляем пустым
    await page.getByRole('button', { name: 'Сохранить' }).click();

    await expect(page).toHaveURL(/\/clients$/);
    await expect(page.getByText('Клиент добавлен.')).toBeVisible();

    const row = page.getByRole('row').filter({ hasText: name });
    await expect(row).toContainText('—');
  });

  // 3. Добавление блюда с ценой до копеек
  test('добавление блюда с ценой до копеек', async ({ page }) => {
    const name = uniq('Салат Цезарь');

    await page.goto('/dishes');
    await page.getByRole('link', { name: '+ Блюдо' }).click();
    await page.getByLabel('Название').fill(name);
    await page.getByLabel('Цена').fill('350.50');
    await page.getByRole('button', { name: 'Сохранить' }).click();

    await expect(page).toHaveURL(/\/dishes$/);
    await expect(page.getByText('Блюдо добавлено.')).toBeVisible();

    const row = page.getByRole('row').filter({ hasText: name });
    await expect(row).toContainText('350.50');
  });

  // 4. Создание заказа с одним блюдом
  test('создание заказа с одним блюдом', async ({ page }) => {
    const clientName = uniq('Анна Смирнова');
    const dishName = uniq('Борщ');

    await createClient(page, { name: clientName, phone: '+7 900 111-22-33' });
    await createDish(page, { name: dishName, price: '250' });

    await page.goto('/orders');
    await page.getByRole('link', { name: '+ Заказ' }).click();

    await selectClient(page, clientName);
    await page.getByRole('checkbox', { name: dishName }).check();
    await page.getByRole('button', { name: 'Сохранить' }).click();

    await expect(page).toHaveURL(/\/orders$/);
    await expect(page.getByText('Заказ добавлен.')).toBeVisible();

    const orderRow = page.getByRole('row').filter({ hasText: clientName });
    await expect(orderRow).toContainText(dishName);
  });

  // 5. Импорт клиентов из Excel
  test('импорт клиентов из Excel', async ({ page }) => {
    const name = uniq('Мария Кузнецова');
    const buffer = await excelBuffer(
      ['name', 'phone'],
      [[name, '+7 900 555-11-22']],
    );

    const response = await importExcel(page, buffer);

    // сервер должен ответить нормальным редиректом, а не ошибкой
    expect(response.status(), `Импорт вернул HTTP ${response.status()} — ` +
      'серверная ошибка, смотрите storage/logs/laravel.log')
      .toBeLessThan(400);

    // сообщение об успехе: в приложении оно с «ё» — «Импорт завершён.»
    await expect(page.getByText(/Импорт заверш[её]н/i)).toBeVisible();

    await page.goto('/clients');
    await expect(page.getByRole('row').filter({ hasText: name })).toBeVisible();
  });
});

// ================= Негативные сценарии =================

test.describe('Негативные', () => {

  // 1. Пустое имя клиента
  test('пустое имя клиента', async ({ page }) => {
    await page.goto('/clients');
    await page.getByRole('link', { name: '+ Клиент' }).click();
    // имя оставляем пустым
    await page.getByLabel('Телефон').fill('+7 900 123-45-67');
    await disableHtmlValidation(page);
    await page.getByRole('button', { name: 'Сохранить' }).click();

    // форма не сохранилась, осталась открытой
    await expect(page).toHaveURL(/\/clients\/(new|create)?/);
    await expect(page.getByRole('alert')).toContainText(/Заполните поле.*(название|имя)/i);
  });

  // 2. Цена блюда меньше нуля
  test('цена блюда меньше нуля', async ({ page }) => {
    await page.goto('/dishes');
    await page.getByRole('link', { name: '+ Блюдо' }).click();
    await page.getByLabel('Название').fill(uniq('Стейк'));
    await page.getByLabel('Цена').fill('-100');
    await disableHtmlValidation(page);
    await page.getByRole('button', { name: 'Сохранить' }).click();

    await expect(page).toHaveURL(/\/dishes\/(new|create)?/);
    await expect(page.getByRole('alert')).toContainText(/цен/i);
  });

  // 3. Цена блюда с тремя знаками после точки
  // Тест проверяет ожидаемое поведение: ошибку формата из regex в SaveDishRequest.
  // Приложение отвечает «Укажите цену с числом знаков после точки до двух.»,
  // поэтому слово «Цена» целиком там не встречается — ищем корень «цен»
  test('цена блюда с тремя знаками после точки', async ({ page }) => {
    await page.goto('/dishes');
    await page.getByRole('link', { name: '+ Блюдо' }).click();
    await page.getByLabel('Название').fill(uniq('Паста'));
    await page.getByLabel('Цена').fill('100.555');
    await disableHtmlValidation(page);
    await page.getByRole('button', { name: 'Сохранить' }).click();

    await expect(page).toHaveURL(/\/dishes\/(new|create)?/);
    await expect(page.getByRole('alert')).toContainText(/цен/i);
  });

  // 4. Заказ без блюд
  test('заказ без блюд', async ({ page }) => {
    const clientName = uniq('Олег Козлов');
    await createClient(page, { name: clientName });

    await page.goto('/orders');
    await page.getByRole('link', { name: '+ Заказ' }).click();
    await selectClient(page, clientName);
    // ни одного блюда не выбираем
    await page.getByRole('button', { name: 'Сохранить' }).click();

    // ищем только в блоке ошибок — такой же текст есть в подсказке формы
    await expect(page.getByRole('alert'))
      .toContainText(/dish_ids.*обязательн|Выберите хотя бы одно блюдо/i);
  });

  // 5. Импорт Excel с неверными заголовками
  test('импорт Excel с неверными заголовками', async ({ page }) => {
    const name = uniq('Заголовки Тест');
    const buffer = await excelBuffer(
      // ожидаем name и phone, а даём firstname и phonenumber
      ['firstname', 'phonenumber'],
      [[name, '+7 900 000-00-00']],
    );

    const response = await importExcel(page, buffer);

    expect(response.status(), `Импорт вернул HTTP ${response.status()} — ` +
      'серверная ошибка, смотрите storage/logs/laravel.log')
      .toBeLessThan(400);

    // приложение отвечает «Проверьте заголовки колонок в первой строке.»
    await expect(page.getByRole('alert')).toBeVisible();

    // клиент с неверными заголовками не импортировался
    await page.goto('/clients');
    await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0);
  });
});
