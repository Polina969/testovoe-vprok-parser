import puppeteer, { Browser, Page } from 'puppeteer';
import fs from 'fs/promises';

type ProductData = {
  price: number | null;
  priceOld: number | null;
  rating: number | null;
  reviewCount: number | null;
};

function normalizeNumber(raw?: string | null): number | null {
  if (!raw) return null;
  const cleaned = String(raw)
    .replace(/\u00A0/g, ' ')
    .replace(/[^0-9,.-]/g, '')
    .trim()
    .replace(',', '.');
  if (cleaned === '') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

// Утилита для ожидания
function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Функция для поиска по XPath
const getByXPath = async (
  page: Page,
  xpath: string,
): Promise<string | null> => {
  try {
    const result = await page.evaluate((xpathStr: string) => {
      try {
        const result = document.evaluate(
          xpathStr,
          document,
          null,
          XPathResult.FIRST_ORDERED_NODE_TYPE,
          null,
        );
        const node = result.singleNodeValue;
        return node ? node.textContent?.trim() || null : null;
      } catch {
        return null;
      }
    }, xpath);
    return result;
  } catch (error) {
    console.log(`[DEBUG] Ошибка при поиске по XPath ${xpath}:`, error);
    return null;
  }
};

// Функция для установки региона
async function setRegion(page: Page, regionName: string): Promise<void> {
  try {
    console.log('Переходим на главную страницу для выбора региона...');
    await page.goto('https://www.vprok.ru', {
      waitUntil: 'networkidle2',
      timeout: 15000,
    });

    // Даем время для загрузки
    await wait(2000);

    // Попробуем кликнуть на регион в шапке
    const regionSelectors = [
      'button[data-testid="region-button"]',
      'button:has-text("Регион")',
      'div[class*="region"] button',
      'a[href*="region"]',
      '.header__region',
      'span:has-text("Москва")',
      'span:has-text("Санкт")',
    ];

    let regionClicked = false;
    for (const sel of regionSelectors) {
      try {
        const elements = await page.$$(sel);
        for (const el of elements) {
          const text = await page.evaluate(
            (node) => node.textContent?.trim() ?? null,
            el,
          );

          if (
            text &&
            (text.includes('Регион') ||
              text.includes('Москва') ||
              text.includes('Санкт'))
          ) {
            console.log(`Нашли элемент региона: ${sel} с текстом "${text}"`);
            await el.click();
            regionClicked = true;
            await wait(1000);
            break;
          }
        }
        if (regionClicked) break;
      } catch (error) {
        console.log(`Ошибка при выборе селектора ${sel}:`, error);
      }
    }

    if (!regionClicked) {
      console.log('Не нашли кнопку региона, пытаемся другой подход...');
      // Попробуем ввести регион через URL параметр
      await page.goto(
        `https://www.vprok.ru/?region=${encodeURIComponent(regionName)}`,
        {
          waitUntil: 'networkidle2',
          timeout: 15000,
        },
      );
      return;
    }

    // Ищем поле ввода
    const inputSelectors = [
      'input[placeholder*="регион" i]',
      'input[placeholder*="город" i]',
      'input[type="search"]',
      'input[name="search"]',
    ];

    for (const sel of inputSelectors) {
      try {
        await page.waitForSelector(sel, { timeout: 3000 });
        await page.focus(sel);
        await page.keyboard.down('Control');
        await page.keyboard.press('A');
        await page.keyboard.up('Control');
        await page.keyboard.press('Backspace');
        await page.type(sel, regionName, { delay: 100 });
        console.log(`Ввели регион: ${regionName}`);
        await wait(1000);
        break;
      } catch {
        // continue
      }
    }

    // Выбираем вариант из списка
    await wait(1500);
    const optionSelectors = [
      `li:has-text("${regionName}")`,
      `div:has-text("${regionName}")`,
      `button:has-text("${regionName}")`,
      '.select__option',
      '.region-list__item',
    ];

    for (const sel of optionSelectors) {
      try {
        const element = await page.waitForSelector(sel, { timeout: 3000 });
        if (element) {
          await element.click();
          console.log(`Выбрали регион: ${regionName}`);
          await wait(3000); // Даем время на применение региона
          return;
        }
      } catch {
        // continue
      }
    }

    console.log('Регион установлен (или уже установлен по умолчанию)');
  } catch (err) {
    console.warn('Region selection warning:', (err as Error).message);
  }
}

async function extractProductData(page: Page): Promise<ProductData> {
  console.log('=== extractProductData START ===');

  await page.waitForSelector('h1', { timeout: 10000 }).catch(() => {});
  await wait(2000);

  // Сохраняем HTML для отладки
  const html = await page.content();
  await fs.writeFile('debug_page.html', html, 'utf8');
  console.log('[DEBUG] HTML сохранён в debug_page.html');

  // Универсальная функция логирования
  const logFound = (label: string, value: any) =>
    console.log(`[FOUND] ${label}:`, value);

  // Универсальная функция поиска по селекторам
  const findText = async (selectors: string[]): Promise<string | null> => {
    for (const sel of selectors) {
      try {
        const elements = await page.$$(sel);
        for (const el of elements) {
          const text = await page.evaluate(
            (node) => node.textContent?.trim() ?? null,
            el,
          );

          if (text && text.length > 0) {
            console.log(`[SELECTOR MATCH] ${sel} → "${text}"`);
            return text;
          }
        }
      } catch (e) {
        console.log(`[DEBUG] Селектор ${sel} не сработал`, e);
      }
    }
    return null;
  };

  // Универсальная функция поиска атрибута
  const findAttr = async (
    selectors: string[],
    attr: string,
  ): Promise<string | null> => {
    for (const sel of selectors) {
      try {
        const el = await page.$(sel);
        if (el) {
          const value = await page.evaluate(
            (el, attr) => el.getAttribute(attr),
            el,
            attr,
          );
          if (value) {
            console.log(`[ATTR MATCH] ${sel}[${attr}] → "${value}"`);
            return value;
          }
        }
      } catch (err) {
        console.log(err);
      }
    }
    return null;
  };

  // ============================
  // 1. ТЕКУЩАЯ ЦЕНА
  // ============================

  const priceSelectors = [
    '.product__price',
    '.xp-product-price-current',
    '.xp-prices__price',
    '[data-qaid="product_price"]',
    '[data-testid="product-price"]',
    '.price--current',
    '.current-price',
    '[class*="Price"][class*="current"]',
    '.product-price__discounted .product-price__value',
    '.product-price__value--discounted',
    '[data-qa="product-price-discounted"]',
    '.price__current',
    '.price__discounted',
  ];

  let rawPrice = await findText(priceSelectors);

  // itemprop="price" (179.27)
  if (!rawPrice) {
    rawPrice = await findAttr(['[itemprop="price"]'], 'content');
  }

  // Если не нашли через селекторы, пробуем XPath
  if (!rawPrice) {
    rawPrice = await getByXPath(
      page,
      '//*[contains(text(), "Р/шт") or contains(text(), "₽")]',
    );

    // Если нашли несколько элементов, ищем чистую цену
    if (rawPrice && rawPrice.includes(' ')) {
      const priceElements = await page.$$('*');
      for (const el of priceElements) {
        const text = await page.evaluate(
          (e) => e.textContent?.trim() || '',
          el,
        );
        if (text && (text.includes('Р/шт') || text.includes('₽'))) {
          // Проверяем, что это именно цена
          if (text.match(/\d+[.,]?\d*\s*[Р₽]/)) {
            rawPrice = text;
            break;
          }
        }
      }
    }
  }

  logFound('rawPrice', rawPrice);

  // ============================
  // 2. СТАРАЯ ЦЕНА (priceOld)
  // ============================

  const priceOldSelectors = [
    // Селекторы из первого варианта
    '.product__old-price',
    '.xp-product-price-old',
    '.xp-prices__price_old',
    '[data-testid="old-price"]',
    '.price--old',
    '.old-price',
    's',
    'del',

    // Селекторы из второго варианта (которые хорошо работают)
    '.price__old',
    '.product-price__old',
    'span[class*="old"]',
    'div[class*="old"]',
  ];

  let rawPriceOld = await findText(priceOldSelectors);

  // Если не нашли через селекторы, пробуем XPath
  if (!rawPriceOld) {
    rawPriceOld = await getByXPath(
      page,
      '//*[contains(@class, "old") or contains(@class, "Old")]',
    );
  }

  // Дополнительный поиск для priceOld из второго варианта
  if (!rawPriceOld) {
    // Пробуем найти перечеркнутый текст
    try {
      const oldPriceElements = await page.$$('s, del, strike');
      for (const el of oldPriceElements) {
        const text = await page.evaluate(
          (node) => node.textContent?.trim() ?? null,
          el,
        );
        if (text && text.match(/\d/)) {
          rawPriceOld = text;
          console.log(`[OLD PRICE FOUND] Перечеркнутый текст: "${text}"`);
          break;
        }
      }
    } catch (error) {
      console.log('[DEBUG] Ошибка при поиске перечеркнутого текста:', error);
    }
  }

  logFound('rawPriceOld', rawPriceOld);

  // ============================
  // 3. РЕЙТИНГ
  // ============================

  const ratingSelectors = [
    '.product__rating-value',
    '[data-testid="rating-value"]',
    '.rating-value',
    '.product-rating__value',
    '[class*="rating"][class*="value"]',
    '.product-rating__score',
    '[data-qa="product-rating-score"]',
    '.rating',
    '[data-testid="rating"]',
  ];

  let rawRating = await findText(ratingSelectors);

  // Если не нашли через селекторы, пробуем XPath
  if (!rawRating) {
    rawRating = await getByXPath(
      page,
      '//*[text()[contains(., ".") and number(translate(., ",", ".")) >= 1 and number(translate(., ",", ".")) <= 5]]',
    );

    // Также пробуем поиск по звездам
    if (!rawRating) {
      rawRating = await getByXPath(page, '//*[contains(text(), "★")]');
    }
  }

  logFound('rawRating', rawRating);

  // ============================
  // 4. КОЛИЧЕСТВО ОТЗЫВОВ
  // ============================

  const reviewSelectors = [
    '.product__rating-count',
    '[data-testid="rating-count"]',
    '.review-count',
    '.product-reviews__count',
    'span:has-text("отзыв")',
    'div:has-text("отзыв")',
    'a:has-text("отзыв")',
    '[data-qa="review-count"]',
  ];

  let rawReviewCount = await findText(reviewSelectors);

  // Если не нашли через селекторы, пробуем XPath
  if (!rawReviewCount) {
    rawReviewCount = await getByXPath(page, '//*[contains(text(), "отзыв")]');
  }

  logFound('rawReviewCount', rawReviewCount);

  // ============================
  // Нормализация чисел
  // ============================

  const extractNumber = (text: string | null): string | null => {
    if (!text) return null;

    // Удаляем все нецифровые символы кроме точки, запятой и дефиса
    let cleaned = text.replace(/[^\d,.-]/g, '');

    // Заменяем запятую на точку для десятичных чисел
    cleaned = cleaned.replace(',', '.');

    // Ищем число (целое или десятичное)
    const match = cleaned.match(/-?\d+(\.\d+)?/);
    return match ? match[0] : null;
  };

  const price = normalizeNumber(extractNumber(rawPrice));
  const priceOld = normalizeNumber(extractNumber(rawPriceOld));
  const rating = normalizeNumber(extractNumber(rawRating));
  const reviewCount = normalizeNumber(extractNumber(rawReviewCount));

  console.log('=== FINAL PARSED DATA ===');
  console.log({
    price,
    priceOld,
    rating,
    reviewCount,
  });

  return { price, priceOld, rating, reviewCount };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const productUrl = args[0];
  const region = args[1];

  if (!productUrl || !region) {
    console.log('Использование: node puppeteer.js <URL> "<регион>"');
    console.log(
      'Пример: node puppeteer.js "https://www.vprok.ru/product/xxx" "Санкт-Петербург"',
    );
    process.exit(1);
  }

  console.log('Начинаем парсинг...');
  console.log(`URL: ${productUrl}`);
  console.log(`Регион: ${region}`);

  const browser: Browser = await puppeteer.launch({
    headless: process.env.HEADLESS !== 'false',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-accelerated-2d-canvas',
      '--disable-gpu',
      '--window-size=1920,1080',
    ],
    defaultViewport: null,
  });

  let page: Page | null = null;
  try {
    page = await browser.newPage();

    // Настройка User-Agent
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    );

    // Устанавливаем регион
    console.log('\n=== Устанавливаем регион ===');
    await setRegion(page, region);

    // Переходим на страницу товара
    console.log('\n=== Переходим на страницу товара ===');
    console.log(`URL: ${productUrl}`);

    try {
      await page.goto(productUrl, {
        waitUntil: 'networkidle0',
        timeout: 30000,
      });
    } catch {
      console.log('Первый переход не удался, пробуем с domcontentloaded...');
      await page.goto(productUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
    }

    // Ждем полной загрузки страницы
    console.log('Ждем загрузки страницы...');
    await wait(5000);

    // Прокручиваем страницу для загрузки динамического контента
    console.log('Прокручиваем страницу...');
    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight / 3);
    });
    await wait(2000);

    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight / 2);
    });
    await wait(2000);

    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
    });
    await wait(3000);

    // Делаем скриншоты для отладки
    console.log('Делаем скриншоты...');
    await page.screenshot({ path: 'screenshot1.jpg', fullPage: true });

    // Второй скриншот после прокрутки
    await page.screenshot({ path: 'screenshot2.jpg', fullPage: true });

    // Извлекаем данные
    console.log('\n=== Извлекаем данные товара ===');
    const data = await extractProductData(page);

    // Сохраняем результат
    console.log('\n=== Сохраняем результат ===');
    const lines = [
      `price=${data.price ?? ''}`,
      `priceOld=${data.priceOld ?? ''}`,
      `rating=${data.rating ?? ''}`,
      `reviewCount=${data.reviewCount ?? ''}`,
    ];

    await fs.writeFile('product.txt', lines.join('\n'), 'utf8');

    console.log('\n=== РЕЗУЛЬТАТ ===');
    console.log(lines.join('\n'));
    console.log('\nФайлы созданы:');
    console.log('- product.txt - данные товара');
    console.log('- screenshot1.jpg - скриншот после загрузки');
    console.log('- screenshot2.jpg - скриншот после прокрутки');
    console.log('- debug_page.html - HTML страницы для отладки');
  } catch (err) {
    console.error('Ошибка выполнения:', (err as Error).message);
    console.error('Стек:', (err as Error).stack);
    process.exitCode = 2;
  } finally {
    if (page) {
      try {
        await page.close();
      } catch (error) {
        console.log('Ошибка при закрытии страницы:', error);
      }
    }
    try {
      await browser.close();
    } catch (error) {
      console.log('Ошибка при закрытии браузера:', error);
    }
    console.log('\nБраузер закрыт');
  }
}

// Исправляем ошибку eslint
void main();
