// store.js — единый источник состояния и бизнес-логики.
// Представления (views) читают данные и вызывают методы отсюда,
// напрямую с IndexedDB не работают. Это упрощает будущий перенос
// на облачную синхронизацию (iCloud): меняется только db-слой.

import { db } from './db.js';
import { setLang, t } from './i18n.js';
import { dateISO, monthKey, addDays, daysBetween, locale, CURRENCIES } from './format.js';
import {
  DEFAULT_CATEGORIES, DEFAULT_SETTINGS, DEFAULT_TILE_MAP, PALETTE_V2_MAP, PALETTE_V3_MAP, OLD_DEFAULT_COLORS, makeCategory,
  makeTransaction, makePlanned, makeBudget, makeGoal, uid,
} from './models.js';
import { isBuiltinIcon } from './icons.js';

const state = {
  transactions: [],
  categories: [],
  planned: [],
  budgets: [],
  goals: [],
  settings: { ...DEFAULT_SETTINGS },
};

const listeners = new Set();
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { trendCache = null; for (const fn of listeners) fn(state); }

// ---- Демо-данные для вводного тура -------------------------------------------
// На время тура вместо ваших данных — примерные: стандартные категории (8-я
// ячейка «+» свободна), несколько операций с правдоподобными суммами, свой
// баланс. Всё только в памяти: запись в базу на это время отключена. После
// тура возвращается всё как было.
let demoSaved = null;
export const isDemo = () => !!demoSaved;
export function enterDemo() {
  if (demoSaved) return;
  demoSaved = {
    transactions: state.transactions, categories: state.categories, planned: state.planned,
    budgets: state.budgets, goals: state.goals, settings: state.settings,
    put: db.put, bulkPut: db.bulkPut, remove: db.remove,
  };
  db.put = async (s, v) => v; db.bulkPut = async (s, v) => v; db.remove = async () => {};
  const cats = DEFAULT_CATEGORIES.map((c) => makeCategory(c)).map((c) => {
    const m = c.key && DEFAULT_TILE_MAP[c.key];
    if (m && m.iconKey) c.iconKey = m.iconKey;
    if (m && m.color) c.color = (PALETTE_V3_MAP && PALETTE_V3_MAP[String(m.color).toUpperCase()]) || m.color;
    return c;
  });
  const base = state.settings.baseCurrency || 'RUB';
  // Суммы — «в долларах», пересчитанные в основную валюту (правдоподобно для любой).
  const usd = base === 'USD' ? 1 : (Number((state.settings.rates || {}).USD) || (base === 'RUB' ? 90 : 1));
  const round = (v) => { const x = v * usd; const step = x >= 1000 ? 50 : x >= 100 ? 10 : 1; return Math.max(step, Math.round(x / step) * step); };
  const exp = cats.filter((c) => c.type === 'expense');
  const inc = cats.find((c) => c.type === 'income');
  const byKey = (k) => exp.find((c) => c.key === k) || exp[0];
  const rows = [
    ['groceries', 23, 0, ''], ['cafe', 14, 0, ''], ['transport', 6, 1, ''], ['groceries', 41, 1, ''],
    ['entertainment', 30, 2, '3'], ['health', 18, 3, ''], ['shopping', 55, 4, ''],
  ];
  const tx = rows.map(([k, a, ago, note]) => makeTransaction({ type: 'expense', amount: round(a), currency: base, rate: 1, categoryId: byKey(k).id, date: addDays(dateISO(), -ago), note }));
  if (inc) tx.push(makeTransaction({ type: 'income', amount: round(1600), currency: base, rate: 1, categoryId: inc.id, date: addDays(dateISO(), -6), note: '' }));
  state.transactions = tx;
  state.categories = cats;
  state.planned = []; state.budgets = []; state.goals = [];
  state.settings = { ...state.settings, histNoFav: false, histSplit: false, recurring: [], together: null, togetherInvite: null, hidePlanned: false, budgetMutedMonth: '' };
  trendCache = null;
  emit();
}
export function exitDemo() {
  if (!demoSaved) return;
  const d = demoSaved;
  demoSaved = null;
  db.put = d.put; db.bulkPut = d.bulkPut; db.remove = d.remove;
  state.transactions = d.transactions; state.categories = d.categories; state.planned = d.planned;
  state.budgets = d.budgets; state.goals = d.goals; state.settings = d.settings;
  trendCache = null;
  emit();
}

// ---- Инициализация -------------------------------------------------------

export async function init() {
  const [transactions, categories, planned, budgets, goals, settingsRows] = await Promise.all([
    db.getAll('transactions'),
    db.getAll('categories'),
    db.getAll('planned'),
    db.getAll('budgets'),
    db.getAll('goals'),
    db.getAll('settings'),
  ]);

  state.transactions = transactions;
  state.categories = categories;
  state.planned = planned;
  state.budgets = budgets;
  state.goals = goals;

  const settings = { ...DEFAULT_SETTINGS };
  for (const row of settingsRows) settings[row.key] = row.value;
  state.settings = settings;

  // Первый запуск — создаём дефолтные категории (с ключами перевода и заданными
  // позициями: у расходов есть пустая ячейка «+» и вторая страница).
  if (!settings.seeded || categories.length === 0) {
    const seeded = DEFAULT_CATEGORIES.map((c) => makeCategory(c));
    await db.bulkPut('categories', seeded);
    state.categories = seeded;
    await setSetting('seeded', true);
    // Позиции уже расставлены (с «дырой» под «+»), поэтому нормализацию слотов
    // для нового пользователя пропускаем — иначе она бы «схлопнула» пустую ячейку.
    await setSetting('slotsV1', true);
    // Пример операции, чтобы история не была пустой (демо доходит до её шагов).
    // Её легко удалить свайпом.
    if (state.transactions.length === 0) {
      const sample = seeded.find((c) => c.type === 'expense' && c.key === 'other');
      if (sample) {
        const trx = makeTransaction({ type: 'expense', amount: 8, currency: state.settings.baseCurrency || 'RUB', rate: 1, categoryId: sample.id, date: dateISO(), note: t('sample_note') });
        trx.sample = true;   // пример-операция (не считается «вашими» данными)
        await db.bulkPut('transactions', [trx]);
        state.transactions.push(trx);
      }
    }
  }

  // Миграция: у ранее созданных установок дефолтные категории без ключа —
  // проставляем ключ по совпадению имени и типа, чтобы имена переводились.
  const keyByName = new Map(DEFAULT_CATEGORIES.map((c) => [c.type + '|' + c.name, c.key]));
  const migrated = [];
  for (const c of state.categories) {
    if (!c.key) {
      const k = keyByName.get(c.type + '|' + c.name);
      if (k) { c.key = k; migrated.push(c); }
    }
  }
  if (migrated.length) await db.bulkPut('categories', migrated);

  // Убираем старые PNG-картинки категорий (наследие v1.30), если остались.
  if (!state.settings.iconsReverted) {
    const changed = [];
    for (const c of state.categories) {
      if (isBuiltinIcon(c.image)) { delete c.image; changed.push(c); }
    }
    if (changed.length) await db.bulkPut('categories', changed);
    await setSetting('iconsReverted', true);
  }

  // Новые иконки-плитки + цвета палитры для стандартных категорий (один раз).
  // Не трогаем категории с загруженной пользователем картинкой.
  if (!state.settings.tilesV1) {
    const changed = [];
    for (const c of state.categories) {
      const m = c.key && DEFAULT_TILE_MAP[c.key];
      if (!m) continue;
      if (c.image) continue; // своя картинка — оставляем
      let upd = false;
      if (m.iconKey && c.iconKey !== m.iconKey) { c.iconKey = m.iconKey; upd = true; }
      if (m.color && c.color !== m.color) { c.color = m.color; upd = true; }
      if (upd) changed.push(c);
    }
    if (changed.length) await db.bulkPut('categories', changed);
    await setSetting('tilesV1', true);
  }

  // Приглушённая палитра (v2.44, один раз): стандартные категории с прежним
  // цветом получают свой новый цвет; остальные цвета из старой палитры —
  // соответствующий новый. Цвета, выбранные на цветовом колесе, не меняются.
  if (!state.settings.paletteV2) {
    const changed = [];
    const up = (x) => (typeof x === 'string' ? x.toUpperCase() : x);
    for (const c of state.categories) {
      let upd = false;
      const m = c.key && DEFAULT_TILE_MAP[c.key];
      const was = up(c.color);
      const next = m && m.color && was === OLD_DEFAULT_COLORS[c.key] ? m.color : PALETTE_V2_MAP[was];
      if (next && next !== c.color) { c.color = next; upd = true; }
      const ic = PALETTE_V2_MAP[up(c.iconColor)];
      if (ic) { c.iconColor = ic; upd = true; }
      if (upd) changed.push(c);
    }
    if (changed.length) await db.bulkPut('categories', changed);
    await setSetting('paletteV2', true);
  }

  // v2.53 (один раз): у «Доходов» свой выбор валюты итога месяца — на старте
  // такой же, как был общий; дальше окна переключаются независимо.
  if (state.settings.histTotalCurIncome === undefined) {
    await setSetting('histTotalCurIncome', state.settings.histTotalCur === 'current' ? 'current' : 'base');
  }

  // v2.45 (один раз): зелёный «Продуктов» и золотой «Развлечений» стали
  // темнее — в один уровень с остальными цветами палитры.
  if (!state.settings.paletteV3) {
    const changed = [];
    const up = (x) => (typeof x === 'string' ? x.toUpperCase() : x);
    for (const c of state.categories) {
      let upd = false;
      if (PALETTE_V3_MAP[up(c.color)]) { c.color = PALETTE_V3_MAP[up(c.color)]; upd = true; }
      if (PALETTE_V3_MAP[up(c.iconColor)]) { c.iconColor = PALETTE_V3_MAP[up(c.iconColor)]; upd = true; }
      if (upd) changed.push(c);
    }
    if (changed.length) await db.bulkPut('categories', changed);
    await setSetting('paletteV3', true);
  }

  // Позиции категорий: приводим к чистым (без «дыр» и коллизий) 0..N-1 внутри
  // каждого типа — ровно то, что пользователь сейчас видит. Дальше позиции
  // абсолютные: перенос/удаление оставляют пустые ячейки, ничего не сдвигая.
  if (!state.settings.slotsV1) {
    const changed = [];
    for (const type of ['expense', 'income']) {
      categoriesByType(type).forEach((c, i) => { if ((c.order || 0) !== i) { c.order = i; changed.push(c); } });
    }
    if (changed.length) await db.bulkPut('categories', changed);
    await setSetting('slotsV1', true);
  }

  // Тема — только светлая/тёмная. Наследие ('system'/'manual') и первый запуск
  // приводим к конкретной теме один раз, ориентируясь на системную настройку.
  if (state.settings.theme !== 'light' && state.settings.theme !== 'dark') {
    const prefersDark = typeof window !== 'undefined' && window.matchMedia
      && window.matchMedia('(prefers-color-scheme: dark)').matches;
    await setSetting('theme', prefersDark ? 'dark' : 'light');
  }

  // Дата первой записи (для прогноза): у уже работающих пользователей —
  // самая ранняя по времени создания операция (кроме примера).
  if (!state.settings.firstRecordAt) {
    const own = state.transactions.filter((x) => !x.sample);
    if (own.length) {
      const first = Math.min(...own.map((x) => Number(x.createdAt) || Date.parse(x.date) || Date.now()));
      await setSetting('firstRecordAt', dateISO(new Date(first)));
    }
  }

  setLang(state.settings.language);
  // v3.04 (один раз): карта из настройки версий 3.02–3.03 — первая в разделе «Комиссии».
  // Имя «Карта» на языке приложения: в комментариях всё работает как раньше.
  const c = state.settings.cardFee;
  if (c) {
    const base = state.settings.baseCurrency, part = (v, pct) => ({ v: Number(v) || 0, pct: !!pct });
    const rule = c.kind   // 3.02: одно число, процент или сумма в валюте cur
      ? { cur: c.kind === 'sum' && c.cur || base, tcur: c.kind === 'sum' ? c.cur || base : 'USD', limit: 50, low: part(c.value, c.kind === 'pct'), high: null }
      : { cur: c.cur || base, tcur: c.tcur || 'USD', limit: Number(c.limit) || 50, low: c.low || part(), high: c.high || null };
    const word = t('card_w'), name = word[0].toUpperCase() + word.slice(1);
    if (!cards().length && (rule.low.v > 0 || rule.high)) await saveCard({ name, on: !!c.on, ...rule });
    await db.remove('settings', 'cardFee');
    delete state.settings.cardFee;
  }
  await repairSeriesIds();
  await migratePlanned();
  await syncSeries({ silent: true });
  emit();
}

export function getState() { return state; }

// ---- Готовность прогноза ---------------------------------------------------
// Прогноз честен только при наличии тренда: нужны ≥30 дней истории, хотя бы
// один доход и расходы. Начало отсчёта (trendStart):
//  — день, когда начали вести учёт (сохраняется один раз);
//  — или раньше: история, восстановленная задним числом, засчитывается, если
//    она действительно покрывает период — расходы есть не меньше чем в 3/4
//    недель от её начала до сегодня. Одна отдельная старая (или ошибочная)
//    запись месяц не открывает и средний темп не растягивает.
export const FORECAST_DAYS = 30;
let trendCache = null;
export function trendStart() {
  const today = dateISO();
  const fr = state.settings.firstRecordAt || null;
  const key = today + '|' + fr + '|' + state.transactions.length;
  if (trendCache && trendCache.key === key) return trendCache.start;
  const own = state.transactions.filter((x) => !x.sample && !x.pending && x.date && x.date <= today);
  const dates = [...new Set(own.map((x) => x.date))].sort();
  const expDays = [...new Set(own.filter((x) => x.type === 'expense').map((x) => x.date))];
  const covered = (s) => {
    const span = daysBetween(s, today);
    if (span < FORECAST_DAYS) return false;
    const weeks = Math.floor((span + 1) / 7);
    const hit = new Set();
    for (const d of expDays) if (d >= s) hit.add(Math.floor(daysBetween(s, d) / 7));
    let n = 0;
    for (let w = 0; w < weeks; w++) if (hit.has(w)) n++;
    return n >= Math.ceil(weeks * 0.75);
  };
  let start = fr || dates[0] || null;
  for (const d of dates) {
    if (fr && d >= fr) break;
    if (covered(d)) { start = d; break; }
  }
  trendCache = { key, start };
  return start;
}
export function forecastReadiness() {
  const own = state.transactions.filter((x) => !x.sample);
  const first = trendStart();
  const hasIncome = own.some((x) => x.type === 'income');
  const hasExpense = own.some((x) => x.type === 'expense');
  let passed = 0;
  if (first) {
    const a = new Date(first + 'T00:00:00'), b = new Date(dateISO() + 'T00:00:00');
    passed = Math.max(0, Math.round((b - a) / 86400000));
  }
  const left = Math.max(0, FORECAST_DAYS - passed);
  return { first, passed, left, hasIncome, hasExpense, ready: !!first && left === 0 && hasIncome && hasExpense };
}

// ---- Настройки -----------------------------------------------------------

export async function setSetting(key, value) {
  state.settings[key] = value;
  await db.put('settings', { key, value });
  if (key === 'language') setLang(value);
  emit();
}

export function baseCurrency() { return state.settings.baseCurrency; }

// Текущая («ходовая») валюта — в ней записываются новые операции; по умолчанию
// совпадает с основной. Меняется, например, на время поездки.
// Устойчиво: если валюта не задана, совпадает с основной или её курс к основной
// неизвестен — используем основную валюту (иначе на экране могла появиться
// «зависшая» старая валюта, напр. рубль при основной евро).
export function currentCurrency() {
  const base = state.settings.baseCurrency;
  const cur = state.settings.currentCurrency;
  if (!cur || cur === base) return base;
  if (rateToBase(cur) == null) return base;
  return cur;
}

// Курс валюты к ОСНОВНОЙ: 1 <cur> = rateToBase(cur) основной валюты.
// null — курс неизвестен (не задан вручную и не загружен).
// Ручной курс со сроком (долгое нажатие на валюту в конвертере): пока срок
// не истёк, он важнее курса онлайн. «Обновить курсы онлайн» сбрасывает его.
export function manualRate(cur) {
  const m = (state.settings.manualRates || {})[cur];
  return m && Number(m.rate) > 0 && m.until > Date.now() ? m : null;
}
export function rateToBase(cur) {
  const base = state.settings.baseCurrency;
  if (cur === base) return 1;
  const man = manualRate(cur);
  if (man) return Number(man.rate);
  const v = Number((state.settings.rates || {})[cur]);
  return v > 0 ? v : null;
}

// Перевод суммы из основной валюты в произвольную (для отображения).
export function convertFromBase(baseValue, cur) {
  const r = rateToBase(cur);
  return r ? baseValue / r : baseValue;
}

// Починка курсов в операциях (снимок «1 валюта операции = rate основной»):
//  • валюта операции = основной → курс обязан быть 1;
//  • валюта операции ≠ основной, а курс отсутствует или ровно 1 (так бывало, если
//    курс был неизвестен при записи/смене основной валюты) — суммы считались 1:1
//    (100 000 сумов = 100 000 ₽). Берём известный курс к основной;
//  • курс «от другой основной валюты» (основную сменили без пересчёта: у доллара
//    остался курс 92 — от рубля, а основная уже рупия). Такой курс отличается от
//    сегодняшнего в десятки раз; обычное движение курса за годы — в разы, поэтому
//    расхождение больше чем в 10 раз считаем ошибкой и берём сегодняшний курс.
//    Правильные снимки «по курсу дня покупки» не трогаются.
// Возвращает число исправленных записей.
const RATE_MISMATCH = 10;
export async function repairRates() {
  const base = state.settings.baseCurrency;
  let fixed = 0;
  const fix = async (store, item) => {
    const r = Number(item.rate);
    let next = null;
    if (!item.currency || item.currency === base) { if (r !== 1) next = 1; }
    else {
      const known = rateToBase(item.currency);
      if (known && known !== 1) {
        if (!(r > 0) || r === 1) next = known;
        else if (r / known > RATE_MISMATCH || known / r > RATE_MISMATCH) next = known;
      }
    }
    if (next != null) { item.rate = next; await db.put(store, item); fixed++; }
  };
  for (const t of state.transactions) await fix('transactions', t);
  for (const p of state.planned) await fix('planned', p);
  if (fixed) emit();
  return fixed;
}

// Безопасная смена ОСНОВНОЙ валюты: прошлые операции не «переклеиваются» —
// они хранят свою валюту и сумму; пересчитываем лишь курс к новой базе и
// карту курсов, чтобы статистика оставалась верной. Если курс новой базы к
// старой неизвестен — оставляем как есть (визуально суммы уже в своих валютах).
export async function changeBaseCurrency(newBase) {
  const oldBase = state.settings.baseCurrency;
  if (!newBase || newBase === oldBase) return;
  const oldRates = state.settings.rates || {};
  const oldToBase = (c) => (c === oldBase ? 1 : (Number(oldRates[c]) > 0 ? Number(oldRates[c]) : null));
  const K = oldToBase(newBase); // сколько старой базы в 1 новой базе
  if (K) {
    const newRates = {};
    for (const c of Object.keys(CURRENCIES)) {
      if (c === newBase) continue;
      const rc = oldToBase(c);
      if (rc != null) newRates[c] = rc / K;
    }
    state.settings.rates = newRates;
    await db.put('settings', { key: 'rates', value: newRates });
    // Курс у операций/плановых — снимок native→база; переносим к новой базе.
    for (const t of state.transactions) { t.rate = (Number(t.rate) || 1) / K; await db.put('transactions', t); }
    for (const p of state.planned) { p.rate = (Number(p.rate) || 1) / K; await db.put('planned', p); }
  }
  state.settings.baseCurrency = newBase;
  await db.put('settings', { key: 'baseCurrency', value: newBase });
  // Текущая валюта (в ней вводятся новые операции) при смене основной НЕ
  // меняется: тратили в рупиях — продолжаете вводить в рупиях, а считается и
  // сводится всё в новой основной. Если текущая не была задана (следовала за
  // основной), фиксируем её как прежнюю основную — но только если уже есть
  // ваши операции; при первой настройке (данных ещё нет) текущая следует за
  // новой основной. Без курса (K) — тоже за основной.
  const cur = state.settings.currentCurrency;
  const hasData = state.transactions.some((x) => !x.sample);
  if (!cur || cur === oldBase) {
    const keep = K && hasData ? oldBase : newBase;
    state.settings.currentCurrency = keep;
    await db.put('settings', { key: 'currentCurrency', value: keep });
  }
  emit();
}

// ---- Категории -----------------------------------------------------------

// Активные категории типа (без «архивных» — удалённых из меню, но оставшихся
// ради истории). archived-категории видны только в истории/аналитике по id.
export function categoriesByType(type) {
  return state.categories
    .filter((c) => c.type === type && !c.archived)
    .sort((a, b) => (a.order || 0) - (b.order || 0));
}

export function categoryById(id) {
  return state.categories.find((c) => c.id === id) || null;
}

// Локализованное имя категории: если задан key и есть перевод — берём его;
// иначе — пользовательское имя как есть.
export function categoryName(cat) {
  if (cat && cat.key) {
    const s = t('cat_' + cat.key);
    if (s && s !== 'cat_' + cat.key) return s;
  }
  return cat ? cat.name : '';
}

// Первая свободная позиция (slot) среди категорий данного типа. Позиции —
// абсолютные (с «дырами»): при удалении/переносе места не «схлопываются».
export function firstFreeSlot(type) {
  const used = new Set(state.categories.filter((c) => c.type === type && !c.archived).map((c) => c.order || 0));
  let i = 0; while (used.has(i)) i++; return i;
}

export async function saveCategory(data) {
  const existing = data.id ? categoryById(data.id) : null;
  // Новой категории без явной позиции даём первую свободную ячейку своего типа.
  if (!existing && data.order == null) data = { ...data, order: firstFreeSlot(data.type) };
  const cat = existing ? { ...existing, ...data } : makeCategory(data);
  // Если пользователь переименовал дефолтную категорию (имя отличается от
  // локализованного), снимаем key — дальше показываем его собственное имя.
  if (existing && existing.key && data.name && data.name !== categoryName(existing)) {
    delete cat.key;
  }
  await db.put('categories', cat);
  const idx = state.categories.findIndex((c) => c.id === cat.id);
  if (idx >= 0) state.categories[idx] = cat; else state.categories.push(cat);
  emit();
  return cat;
}

// Обмен местами двух категорий: меняем их позиции (order) без сдвига остальных.
export async function reorderCategorySwap(type, idA, idB) {
  if (idA === idB) return;
  const a = categoryById(idA);
  const b = categoryById(idB);
  if (!a || !b) return;
  const tmp = a.order || 0; a.order = b.order || 0; b.order = tmp;
  await db.bulkPut('categories', [a, b]);
  emit();
}

// Перенос категории на конкретную позицию (перетаскивание на свободную ячейку).
// Позиции абсолютные: прежняя ячейка остаётся пустой, остальные НЕ сдвигаются.
// Если целевая ячейка вдруг занята — меняемся с занявшим (защита от гонок).
export async function moveCategoryToSlot(type, id, slot) {
  const cat = categoryById(id);
  if (!cat || (cat.order || 0) === slot) return;
  const changed = [cat];
  const occupant = state.categories.find((c) => c.type === type && c.id !== id && !c.archived && (c.order || 0) === slot);
  if (occupant) { occupant.order = cat.order || 0; changed.push(occupant); }
  cat.order = slot;
  await db.bulkPut('categories', changed);
  emit();
}

export function categoryInUse(id) {
  return state.transactions.some((t) => t.categoryId === id) ||
         state.planned.some((p) => p.categoryId === id) ||
         state.budgets.some((b) => b.categoryId === id);
}

// Удаление категории с сохранением истории: категория «архивируется» — убирается
// из меню (categoriesByType её больше не отдаёт), но запись остаётся в базе,
// поэтому в истории/аналитике по-прежнему видны её иконка и название (с пометкой).
export async function archiveCategory(id) {
  const cat = categoryById(id);
  if (!cat) return;
  cat.archived = true;
  await db.put('categories', cat);
  emit();
}

// Полное удаление категории (когда истории нет — можно убрать бесследно).
export async function deleteCategory(id) {
  await db.remove('categories', id);
  state.categories = state.categories.filter((c) => c.id !== id);
  emit();
}

// Удаление категории вместе со всеми связанными данными: операции, плановые
// платежи и лимиты этой категории тоже удаляются.
export async function deleteCategoryWithData(id) {
  for (const tx of state.transactions.filter((t) => t.categoryId === id)) await db.remove('transactions', tx.id);
  state.transactions = state.transactions.filter((t) => t.categoryId !== id);
  for (const p of state.planned.filter((p) => p.categoryId === id)) await db.remove('planned', p.id);
  state.planned = state.planned.filter((p) => p.categoryId !== id);
  if (seriesList().some((x) => x.categoryId === id)) await writeSeries(seriesList().filter((x) => x.categoryId !== id));
  for (const b of state.budgets.filter((b) => b.categoryId === id)) await db.remove('budgets', b.id);
  state.budgets = state.budgets.filter((b) => b.categoryId !== id);
  await db.remove('categories', id);
  state.categories = state.categories.filter((c) => c.id !== id);
  emit();
}

// ---- Операции ------------------------------------------------------------

export async function saveTransaction(data) {
  const existing = data.id ? state.transactions.find((t) => t.id === data.id) : null;
  // При частичном обновлении (например, только заметки) сохраняем прежние
  // значения полей, которых нет в data.
  const trx = existing
    ? { ...existing, ...data,
        amount: data.amount != null ? Number(data.amount) : existing.amount,
        rate: data.rate != null ? Number(data.rate) : existing.rate }
    : makeTransaction(data);
  // В data.amount — сумма, как её ввели; комиссия карты прибавляется к ней.
  putAmount(trx, existing && data.amount == null ? typedAmount(existing) : trx.amount, existing);
  // Операция на будущую дату — «запланированная»: видна в истории
  // полупрозрачной, но в баланс, итоги и лимиты не входит, пока в её день
  // пользователь не подтвердит её («Записать»). Пересчитываем, только когда
  // дата передана (частичные правки — заметка, избранное — признак не трогают).
  if (data.date !== undefined) {
    if (trx.date > dateISO()) {
      // Стала (или осталась) запланированной — момент «показа»: даже при
      // скрытии запланированных она видна несколько секунд (см. isPlannedHidden).
      if (!existing || !existing.pending || existing.date !== trx.date) trx.revealAt = Date.now();
      trx.pending = true;
    } else { delete trx.pending; delete trx.hideUntilDue; delete trx.revealAt; delete trx.showPlanned; }
  }
  await db.put('transactions', trx);
  // Первая собственная запись — запоминаем дату один раз (отсчёт для прогноза).
  if (!existing && !trx.sample && !state.settings.firstRecordAt) {
    state.settings.firstRecordAt = dateISO();
    await db.put('settings', { key: 'firstRecordAt', value: state.settings.firstRecordAt });
  }
  const idx = state.transactions.findIndex((t) => t.id === trx.id);
  if (idx >= 0) state.transactions[idx] = trx; else state.transactions.push(trx);
  emit();
  return trx;
}

// Вернуть удалённую операцию как была (то же id, createdAt, признаки) — для
// «Отменить» после удаления без подтверждения.
export async function restoreTransaction(trx) {
  await db.put('transactions', trx);
  if (!state.transactions.some((t) => t.id === trx.id)) state.transactions.push(trx);
  emit();
}

export async function deleteTransaction(id) {
  await db.remove('transactions', id);
  state.transactions = state.transactions.filter((t) => t.id !== id);
  emit();
}

// ---- «Комиссии»: комиссия карты, сайта или банкомата по названию в комментарии ---
// (до v3.05 раздел назывался «Карты», поэтому в коде это «cards».)
// settings.cards — до CARD_MAX штук: { id, name, on,
//   cur   — валюта карты: в ней банк считает комиссию, в ней же и показываем;
//   tcur  — валюта тарифа банка (порог и ставки «числом»), обычно доллар;
//   limit — порог покупки в валюте тарифа;
//   low, high — ставки до порога (включительно) и свыше: { v: 0.5, pct: false } —
//           0,5 $, { v: 0.5, pct: true } — 0,5%. high = null — ставка одна.
// }
// Имя — любое: «Сбер», «карта А». Есть оно в комментарии расхода — к самой записи
// прибавляется комиссия этой карты: баланс, лимиты и аналитика видят полную сумму.
// В операции остаётся card: { name — имя карты, base — сколько ввели, add — комиссия
// в валюте операции, sum и cur — она же в валюте карты, fee — тариф, tr и k — курсы }.
// Поэтому при правке комиссия считается от введённой суммы по тому же тарифу и курсу
// и не удваивается, а без имени возвращается прежняя сумма.
export const CARD_MAX = 5;
export const cards = () => state.settings.cards || [];
// Добавить карту (без id) или изменить: можно передать только то, что меняется.
export async function saveCard({ id, ...data }) {
  const known = cards().some((c) => c.id === id);
  if (!known && cards().length >= CARD_MAX) return;
  await setSetting('cards', known ? cards().map((c) => (c.id === id ? { ...c, ...data } : c)) : [...cards(), { id: uid(), on: true, ...data }]);
}
export const removeCard = (id) => setSetting('cards', cards().filter((c) => c.id !== id));

// Для сравнения имён: регистр, «ё» и «é», одинаковые на вид русские и латинские
// буквы («А» и «A») не различаются. Длина строки не меняется — по ней находим место
// имени в комментарии.
const LOOKALIKE = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у', '’': "'", '‘': "'", '–': '-', '—': '-' };
const fold = (s) => String(s || '').normalize('NFC').replace(/[^\ud800-\udfff]/g, (c) => {
  const b = (/[\u00C0-\u024F\u0400-\u04FF\u1E00-\u1EFF]/.test(c) ? c.normalize('NFD')[0] : c).toLowerCase();
  return LOOKALIKE[b] || (b.length === 1 ? b : c);
});
const nameKey = (name) => fold(name).trim().replace(/\s+/g, ' ');
// Слово «карта» в имени узнаётся во всех формах: «Карта А» — и в «картой А».
const CARD_WORDS = [
  ['карта', 'карты', 'карте', 'карту', 'картой', 'картою'], ['card'], ['carta'], ['kartu'], ['tarjeta'], ['carte'],
  ['بطاقة', 'البطاقة', 'ببطاقة', 'بالبطاقة', 'وبطاقة', 'والبطاقة', 'للبطاقة'],
].map((forms) => forms.map(fold));
const cardWord = (w) => CARD_WORDS.find((forms) => forms.includes(w));
const nameRe = new Map();   // имя → выражение: слова подряд, пробелов между ними сколько угодно
function nameRegExp(key) {
  if (!nameRe.has(key)) {
    const words = key.split(' ').map((w) => (cardWord(w) ? `(?:${cardWord(w).join('|')})` : w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    nameRe.set(key, new RegExp((/^[\p{L}\p{N}]/u.test(key) ? '(^|[^\\p{L}\\p{N}])' : '()') + words.join('\\s+') + (/[\p{L}\p{N}]$/u.test(key) ? '(?![\\p{L}\\p{N}])' : ''), 'gu'));
  }
  return nameRe.get(key);
}
// Это не оплата картой: «без карты», «не Сбер»; а для просто «карты» — ещё и
// «сим-карта», «карта памяти».
const NOT_BEFORE = /(?:^|[^\p{L}])(?:без|не|no|not|without|senza|sin|sans|tanpa|بدون)\s+$/iu;
const NOT_CARD_BEFORE = /(?:^|[^\p{L}])(?:сим|sim|sd|gift|memory)\s+$|\p{L}-$/iu;
const NOT_CARD_AFTER = /^\s+(?:памяти|сим|sim|sd|regalo|igienica|cadeau|postale|nama|perdana)(?!\p{L})|^-\p{L}/iu;
// Где в комментарии стоит имя: [начало, конец] или null.
function findName(note, name) {
  const key = nameKey(name), n = String(note || '').normalize('NFC');
  if (!key || !n) return null;
  for (const m of fold(n).matchAll(nameRegExp(key))) {
    const at = [m.index + m[1].length, m.index + m[0].length], before = n.slice(0, at[0]);
    if (!NOT_BEFORE.test(before) && !(cardWord(key) && (NOT_CARD_BEFORE.test(before) || NOT_CARD_AFTER.test(n.slice(at[1]))))) return at;
  }
  return null;
}
// Нашлось несколько имён — верим самому длинному: «карта А» важнее, чем «карта», а
// просто «карта» уступает любому другому.
const nameWeight = (name) => (cardWord(nameKey(name)) ? 0 : nameKey(name).length);
// Карта из комментария (и выключенная тоже) или null.
export function cardInNote(note) {
  let best = null;
  for (const c of cards()) {
    const at = findName(note, c.name), w = nameWeight(c.name);
    if (at && (!best || w > best.w || (w === best.w && at[0] < best.at))) best = { c, w, at: at[0] };
  }
  return best && best.c;
}
// Что не так с именем: 'empty' — пустое, 'short' — буква или короткое число (в
// комментарии они бывают и сами по себе, а числа делят сумму), 'dup' — уже есть.
export function cardNameError(name, id) {
  const count = (re) => (String(name).match(re) || []).length, letters = count(/\p{L}/gu), digits = count(/\p{N}/gu);
  if (!nameKey(name)) return 'empty';
  if (!(letters && letters + digits > 1) && digits < 4 && !count(/\p{So}/gu)) return 'short';
  return cards().some((c) => c.id !== id && findName(c.name, name) && findName(name, c.name)) ? 'dup' : '';
}

// Копейки — там, где они в ходу; рупии, сумы, иены — целыми.
const WHOLE_CUR = new Set(['IDR', 'UZS', 'JPY', 'KRW', 'VND', 'KZT', 'AMD', 'RSD']);
const roundFee = (v, cur) => (WHOLE_CUR.has(cur) ? Math.round(v) : Math.round(v * 100) / 100);

// Комиссия по тарифу fee для суммы x.amount (введённой) в валюте x.currency. tr —
// сколько валюты операции в единице валюты тарифа, k — сколько валюты карты в
// единице валюты операции. По умолчанию — по текущим курсам: все за один день, даже
// если имя дописали к старой записи (x.rate — если курса валюты больше нет нигде).
// null — без курса не посчитать.
function cardBy(fee, x, name, tr, k) {
  const base = Number(x.amount) || 0, rate = rateToBase(x.currency) || Number(x.rate) || 1;
  if (x.currency === fee.tcur) tr = 1; else if (tr == null) tr = (rateToBase(fee.tcur) || 0) / rate;
  if (x.currency === fee.cur) k = 1; else if (k == null) { const r = rateToBase(fee.cur); k = r ? rate / r : 0; }
  if (!tr && (fee.high || !fee.low.pct)) return null;
  const rule = fee.high && base / tr > fee.limit ? fee.high : fee.low;
  const own = rule.pct ? base * rule.v / 100 : rule.v * tr;      // в валюте операции
  // Банк берёт комиссию в валюте карты: в ней и округляем, а уже потом — обратно.
  const cur = k ? fee.cur : x.currency;
  const sum = roundFee(k ? own * k : own, cur);
  return { name, base, add: cur === x.currency ? sum : roundFee(sum / k, x.currency), sum, cur, fee, tr, k };
}
// Комиссия для записи x (x.amount — введённая сумма) или null. prev — эта же
// запись до правки: пока в комментарии имя той же карты, её тариф и курс прежние и от
// настроек не зависят. Другая карта — только если её имя дописали сейчас: сделанные
// раньше записи сами не меняются.
function cardFor(x, prev = null) {
  if (x.type !== 'expense' || !(Number(x.amount) > 0)) return null;
  const now = cardInNote(x.note), was = prev && prev.card;
  const fresh = now && !(prev && prev.type === 'expense' && findName(prev.note, now.name));
  // Без имени — запись версий 3.02–3.03: там было просто слово «карта» на любом языке.
  const name = was && (was.name || (CARD_WORDS.find((forms) => findName(x.note, forms[0])) || [])[0]);
  if (name && findName(x.note, name) && !(fresh && nameWeight(now.name) > nameWeight(name))) {
    const same = x.currency === prev.currency, move = same ? 1 : (Number(prev.rate) || 1) / (Number(x.rate) || 1);
    if (was.fee && same && Number(x.amount) === was.base) return was;
    // Без fee — запись версии 3.02: { base, pct } или { base, add } в своей валюте.
    const cur = prev.currency, fee = was.fee || { cur, tcur: cur, limit: 0, low: { v: was.pct || was.add, pct: !!was.pct }, high: null };
    return cardBy(fee, x, was.name, (was.tr == null ? 1 : was.tr) * move, (was.k == null ? 1 : was.k) / move);
  }
  if (!now || !now.on || !(fresh || was)) return null;
  const { cur, tcur, limit, low, high } = now;
  return cardBy({ cur, tcur, limit, low, high }, x, now.name);
}
// Сколько ввели — без комиссии (в формах правки показываем именно это).
export function typedAmount(trx) { return trx.card ? trx.card.base : Number(trx.amount) || 0; }
// Комиссия в записи: { sum, cur } — в валюте карты; null — её нет.
export function cardPart(trx) {
  const c = trx && trx.card, add = c ? Math.round((trx.amount - c.base) * 100) / 100 : 0;
  return add > 0 ? { sum: c.cur ? c.sum : add, cur: c.cur || trx.currency } : null;
}
// Записать в операцию введённую сумму и комиссию к ней, если она полагается (fee —
// посчитать по этому тарифу, не глядя на комментарий: примеры в настройках).
export function putAmount(trx, typed, prev = null, fee = null) {
  trx.amount = Number(typed);
  delete trx.card;
  const card = fee ? cardBy(fee, trx, fee.name) : cardFor(trx, prev);
  if (card) { trx.card = card; trx.amount = Math.round((card.base + card.add) * 100) / 100; }
  return trx;
}

// ---- Сплит (кнопка «½»): что в комментарии меняет вашу долю -------------------
// Просто число делит сумму на людей: «3», «(2)», «обед, 3», «/3», «1/3», «⅓».
// Число с минусом вычитается из суммы: «-600», «обед - 600», «-300 -200».
// Остальные числа ничего не меняют: проценты, время, даты, деньги, меры, номера
// и числа слитно с буквами («30%», «18:30», «50 ₽», «2 кг», «№5», «2шт», «АИ-95»).
const SPLIT_FRAC = { '½': 2, '⅓': 3, '¼': 4, '⅕': 5, '⅙': 6, '⅐': 7, '⅛': 8, '⅑': 9, '⅒': 10 };
// Одно число целиком: «600», «2.5», «18:30», «10 000», «1.500,50».
const NOTE_NUMBER = /\d+(?:[.,:]\d+|[ \u00A0\u202F]\d{3}(?!\d))*/g;

// → { div: 3 } — разделить на троих, { minus: 600 } — вычесть 600, null — ничего.
export function splitMark(trx) {
  let n = String((trx && trx.note) || '');
  if (!/[\d½⅓¼⅕⅙⅐⅛⅑⅒]/.test(n)) return null;
  // Цифры в имени карты («карта 2», «Visa 4455») сумму не делят.
  for (const name of trx.card ? [trx.card.name] : cards().map((c) => c.name)) {
    const at = /\d/.test(name) && findName(n, name);
    if (at) n = n.normalize('NFC').slice(0, at[0]) + CARD_WORDS[0][0] + n.normalize('NFC').slice(at[1]);
  }
  const amount = Number(trx.amount) || 0;
  const own = (v) => v === amount || (!!trx.card && v === trx.card.base);   // сама сумма, записанная в тексте
  const nums = [...n.matchAll(NOTE_NUMBER)].map((m) => ({
    text: m[0], value: noteValue(m[0]), end: m.index + m[0].length, before: n.slice(0, m.index), after: n.slice(m.index + m[0].length),
  }));

  // 1. С минусом — вычесть; несколько таких чисел — все. Больше самой суммы — нет.
  let minus = 0, chained = false;
  for (const x of nums) {
    x.dash = dashBefore(x, chained);
    const counts = x.dash === 'minus' && x.value > 0 && !isQuantity(x.after)
      && (!/^\p{L}/u.test(x.after) || isMoney(x.after))                    // «-600р» — да, «-2шт» — нет
      && !(/^\d{1,2}\.\d{1,2}$/.test(x.text) && /\s$/.test(x.before));     // «билеты - 15.12» — дата
    if (counts) minus += x.value;
    chained = counts || own(x.value);                                      // «-300-200», «1000-600»
  }
  if (minus > 0 && minus <= amount) return { minus };

  // 2. С чертой — разделить: «/3», «1/3», «1000/4» (1000 — сама сумма). «25/12» — дата.
  for (const m of n.matchAll(/[\/÷]\s*(\d{1,3})(?!\d|[.,:\/]\d)/g)) {
    const left = nums.find((x) => x.end === m.index), d = Number(m[1]);
    if ((!left || left.value === 1 || own(left.value)) && d >= 2 && d <= 100) return { div: d };
  }
  const fr = n.match(/(?:^|\D)([½⅓¼⅕⅙⅐⅛⅑⅒])(.*)/su);
  if (fr && !isQuantity(fr[2])) return { div: SPLIT_FRAC[fr[1]] };

  // 3. Просто число: в тексте — до 20 («бензин 95» — не люди), одно в комментарии — до 100.
  for (const x of nums) {
    if (x.dash || !/^\d{1,3}$/.test(x.text)) continue;
    if (/[\p{L}\p{N}]$/u.test(x.before) || /^[\p{L}\p{N}]/u.test(x.after) || isOtherNumber(x.before, x.after)) continue;
    const alone = !/[\p{L}\p{N}]/u.test(x.before + x.after);
    if (x.value >= 2 && x.value <= (alone ? 100 : 20)) return { div: x.value };
  }
  return null;
}

// Ваша доля суммы: 1 — вся, 1/3 — на троих, 0.4 — «-600» из 1000.
export function splitShare(trx) {
  const m = splitMark(trx);
  if (!m) return 1;
  return m.div ? 1 / m.div : 1 - m.minus / Number(trx.amount);
}

// «10 000», «50.000», «1 500,50» → число; время и дата с годом → NaN.
function noteValue(s) {
  const m = s.match(/^(\d{1,3}(?:[ \u00A0\u202F.,]\d{3})+|\d+)(?:[.,](\d{1,2}))?$/);
  return m ? Number(m[1].replace(/\D/g, '') + (m[2] ? '.' + m[2] : '')) : NaN;
}

// Чёрточка перед числом: 'minus' — минус («-600», «обед - 600», «минус 600» — так
// пишет диктовка), 'hyphen' — дефис («АИ-95», «2-3»), '' — нет её или это тире
// в тексте («кафе — 2»). chained — слева число, от которого отнимают.
function dashBefore(x, chained) {
  // Валюта между минусом и числом: «-$20», «-Rp 50.000».
  const s = x.before.replace(/(?:\p{Sc}|\p{L}+)\s*$/u, (w) => (/\p{Sc}/u.test(w) || CUR_WORDS.has(w.trim()) ? '' : w));
  if (/(?:^|[^\p{L}])(?:минус|minus|meno|menos|moins|kurang|ناقص)\s*$/iu.test(s)) return 'minus';
  const m = s.match(/(\S?)(\s*)([-−–—])(\s*)$/);
  if (!m) return '';
  const [, left, gapL, sign, gapR] = m;
  if (!left) return 'minus';
  if (gapL) return sign === '—' && gapR ? '' : 'minus';
  if (/\d/.test(left)) return chained ? 'minus' : 'hyphen';
  if (!/\p{L}/u.test(left)) return 'minus';
  // «обед-600» слитно — минус, а «АИ-95», «Ту-154», «Дом-2» — название.
  const word = s.match(/(\p{L}+)[-−–—]\s*$/u)[1];
  return x.value > 100 && word.length > 2 && word !== word.toUpperCase() ? 'minus' : 'hyphen';
}

// Валюты буквами — коды и обозначения от двух букв (не «с» и «m»: это и слова).
const CUR_WORDS = new Set(Object.entries(CURRENCIES).flatMap(([code, c]) => [code, code.toLowerCase(), c.symbol, c.symbol.toLowerCase()]).filter((w) => /^\p{L}{2,}$/u.test(w)));
function isMoney(after) {
  const w = (after.match(/^\s*(\p{L}+)/u) || [])[1];
  return /^\s*\p{Sc}/u.test(after) || (!!w && (CUR_WORDS.has(w) || /^р(?:уб(?:л\p{L}*)?)?$/iu.test(w)));
}

// Меры и время при числе — «2 кг», «3 дня», «5 тыс» — на всех языках приложения.
const UNITS = new RegExp('^(?:' + [
  'кг|гр?|грамм\\p{L}*|кило|л|литр\\p{L}*|мл|км|м|см|мм|гб|мб|квт|тыс\\p{L}*|млн',
  'мин(?:ут\\p{L}*)?|ч|час(?:а|ов)?|утра|вечера|ноч[иь]|ночей|дн(?:я|ей|и)?|день|сут(?:ок|ки)|нед(?:ел\\p{L}*)?|мес(?:яц\\p{L}*)?|года?|лет|раза?',
  'kg|gr?|l|lt|ml|km|m|cm|mm|gb|mb|kwh|lbs?|oz|k|min|h|hrs?|am|pm',
  'minutes?|hours?|days?|nights?|weeks?|months?|years?|times',
  'minuti|ore|giorni|notti|settimane|mesi|anni|volte|mila',
  'menit|jam|hari|malam|minggu|bulan|tahun|kali|ribu|rb|juta|jt',
  'minutos|horas|días|noches|semanas|meses|años|veces|mil',
  'heures|jours|nuits|semaines|mois|ans|années|fois|mille',
  'كغ|كجم|كيلو|كم|لتر|دقيقة|دقائق|ساعة|ساعات|يوم|يوما|أيام|ليال|أسبوع|أسابيع|شهر|شهرا|أشهر|شهور|سنة|سنوات|مرات|ألف|آلاف',
].join('|') + ')$', 'iu');
// Процент, мера или дата: «30%», «2 кг», «15 декабря», «15 de diciembre», «15-го»
// («на 3-х» — люди).
function isQuantity(after) {
  if (/^\s*[%٪％°]/.test(after) || /^-(?!(?:х|ых|и|ти)(?!\p{L}))\p{L}/iu.test(after)) return true;
  const w = (after.match(/^\s*(?:de\s+)?(\p{L}+)(?!['’\p{L}])/u) || [])[1];
  return !!w && (UNITS.test(w) || monthWords().has(w.toLowerCase()));
}

// Число без минуса — не «на сколько человек»: мера, дата, деньги («50 ₽», «$20»),
// номер («№5»), «+50», «2 x 500», «2-3», «25/12», нумерация «1) хлеб 2) молоко».
function isOtherNumber(before, after) {
  return isQuantity(after) || isMoney(after)
    || /(?:\p{Sc}|[+=×*~≈№#\/÷])\s*$/u.test(before) || CUR_WORDS.has((before.match(/(\p{L}+)\s*$/u) || [])[1])
    || /^(?:[-−–—+]|\s*[xх×*\/÷]\s*)\d/iu.test(after) || (/^\)/.test(after) && !before.includes('('));
}

// Названия месяцев при числе на языке приложения («декабря», «дек»).
let monthCache = { lang: '', words: null };
function monthWords() {
  const lang = locale();
  if (monthCache.lang !== lang) {
    const words = new Set();
    for (const month of ['long', 'short']) {
      const f = new Intl.DateTimeFormat(lang, { day: 'numeric', month });
      for (let m = 0; m < 12; m++) {
        const p = f.formatToParts(new Date(2026, m, 15)).find((x) => x.type === 'month');
        if (p) words.add(p.value.replace(/\.$/, '').toLowerCase());
      }
    }
    monthCache = { lang, words };
  }
  return monthCache.words;
}

// Сумма операции в базовой валюте.
export function baseAmount(item) {
  return (Number(item.amount) || 0) * (Number(item.rate) || 1);
}

// Все операции, отсортированные по дате (новые сверху).
export function sortedTransactions() {
  return [...state.transactions].sort((a, b) =>
    (b.date < a.date ? -1 : b.date > a.date ? 1 : b.createdAt - a.createdAt));
}

// ---- Периоды и агрегаты --------------------------------------------------

// Возвращает [fromISO, toISO] для периода относительно якорной даты.
export function periodRange(period, anchor = dateISO()) {
  const d = new Date(anchor + 'T00:00:00');
  let from, to;
  if (period === 'day') {
    from = to = anchor;
  } else if (period === 'week') {
    const dow = (d.getDay() + 6) % 7; // понедельник = 0
    from = addDays(anchor, -dow);
    to = addDays(from, 6);
  } else if (period === 'year') {
    from = `${d.getFullYear()}-01-01`;
    to = `${d.getFullYear()}-12-31`;
  } else if (period === 'all') {
    from = '0000-01-01';
    to = '9999-12-31';
  } else { // month
    const y = d.getFullYear(), m = d.getMonth();
    from = dateISO(new Date(y, m, 1));
    to = dateISO(new Date(y, m + 1, 0));
  }
  return [from, to];
}

// «Скользящий» период: последние 7 дней / месяц / год, заканчивая anchor
// (включительно) — независимо от дня недели и числа месяца.
export function rollingRange(period, anchor = dateISO()) {
  const d = new Date(anchor + 'T00:00:00');
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate();
  let start;
  if (period === 'week') return [addDays(anchor, -6), anchor];
  if (period === 'year') start = new Date(y - 1, m, Math.min(day, new Date(y - 1, m + 1, 0).getDate()));
  else start = new Date(y, m - 1, Math.min(day, new Date(y, m, 0).getDate())); // month
  return [addDays(dateISO(start), 1), anchor];
}

// Операции, которые учитываются в балансе/итогах: без ждущих подтверждения.
function counted() { return state.transactions.filter((t) => !t.pending); }

export function transactionsInRange(from, to) {
  return counted().filter((t) => t.date >= from && t.date <= to);
}

// ---- Запланированные (будущие) операции ---------------------------------

// Ждущие подтверждения операции, чей день уже наступил.
export function duePending() {
  const today = dateISO();
  return state.transactions.filter((t) => t.pending && t.date <= today)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt));
}

// «Записать»: операция входит в учёт с датой её дня. Курс иностранной
// валюты берём актуальный (курс дня оплаты, а не дня, когда её запланировали).
export async function activatePending(id) {
  const trx = state.transactions.find((t) => t.id === id);
  if (!trx) return;
  delete trx.pending;
  if (trx.currency && trx.currency !== state.settings.baseCurrency) {
    const r = rateToBase(trx.currency);
    if (r > 0) trx.rate = r;
  }
  await db.put('transactions', trx);
  emit();
}

// «Перенести на завтра»: остаётся запланированной, дата — завтра.
export async function postponePending(id) {
  const trx = state.transactions.find((t) => t.id === id);
  if (!trx) return;
  trx.date = addDays(dateISO(), 1);
  trx.pending = true;
  await db.put('transactions', trx);
  emit();
}

// ---- Скрытые запланированные --------------------------------------------
// «Скрыть» в свайпе (hideUntilDue) прячет запланированную операцию до её дня;
// галочка «Скрывать запланированные» — все, до которых больше суток (накануне
// и в день платежа они видны). Только что созданная видна PLANNED_REVEAL_MS,
// затем уходит анимацией.
export const PLANNED_REVEAL_MS = 3500;
// Правило: «Скрыть» у операции → скрыта до своего дня; исключение (глаз
// открыт в «Регулярных платежах») → видна; иначе — по настройке серии или
// общей галочке «Скрывать запланированные» (кроме тех, что уже завтра).
function plannedHideRule(x) {
  if (!x || !x.pending) return false;
  const today = dateISO();
  if (x.date <= today) return false;
  if (x.hideUntilDue) return true;
  if (x.showPlanned) return false;
  const sr = x.seriesId ? seriesById(x.seriesId) : null;
  if (sr && sr.planVis === 'show') return false;
  const far = x.date > addDays(today, 1);
  if (sr && sr.planVis === 'hide') return far;
  return !!state.settings.hidePlanned && far;
}
// Скрыта ли запланированная (без учёта «показа на несколько секунд»).
export function plannedHiddenRule(x) { return plannedHideRule(x); }
// Скрыт ли регулярный платёж (для глаза в разделе «Регулярные платежи»).
export function seriesHidden(sr) {
  if (!sr) return false;
  const today = dateISO();
  if (seriesPending(sr.id).some((x) => x.date > today && x.hideUntilDue)) return true;
  if (sr.planVis === 'show') return false;
  if (sr.planVis === 'hide') return true;
  return !!state.settings.hidePlanned;
}
// Глаз у регулярного платежа: скрыть / показать (исключение из общей галочки).
export async function setSeriesHidden(id, hide) {
  const g = !!state.settings.hidePlanned;
  for (const x of seriesPending(id)) {
    let ch = false;
    if (!hide && x.hideUntilDue) { delete x.hideUntilDue; ch = true; }
    if (x.showPlanned) { delete x.showPlanned; ch = true; }
    if (x.revealAt) { delete x.revealAt; ch = true; }
    if (ch) await db.put('transactions', x);
  }
  const list = seriesList().map((sr) => {
    if (sr.id !== id) return sr;
    const n = { ...sr };
    delete n.planVis;
    if (hide && !g) n.planVis = 'hide';
    if (!hide && g) n.planVis = 'show';
    return n;
  });
  await writeSeries(list);
  emit();
}
// Глаз у разовой запланированной операции.
export async function setPlannedHidden(id, hide) {
  const x = state.transactions.find((y) => y.id === id);
  if (!x) return;
  if (hide) { x.hideUntilDue = true; delete x.showPlanned; }
  else { delete x.hideUntilDue; if (state.settings.hidePlanned) x.showPlanned = true; else delete x.showPlanned; }
  delete x.revealAt;
  await db.put('transactions', x);
  emit();
}
// Разовые (не регулярные) запланированные операции — для раздела.
export function oneOffPlanned() {
  return state.transactions.filter((x) => x.pending && !x.seriesId).sort((a, b) => (a.date < b.date ? -1 : 1));
}
export function isPlannedHidden(x, now = Date.now()) {
  if (!plannedHideRule(x)) return false;
  return !(x.revealAt && now - x.revealAt < PLANNED_REVEAL_MS);
}
// Когда показанную «на секунду» запланированную пора спрятать (0 — не нужно).
export function plannedHideAt(x) {
  if (!plannedHideRule(x) || !x.revealAt) return 0;
  const at = x.revealAt + PLANNED_REVEAL_MS;
  return at > Date.now() ? at : 0;
}
export async function hidePlanned(id) {
  const x = state.transactions.find((y) => y.id === id);
  if (!x) return;
  x.hideUntilDue = true; delete x.revealAt; delete x.showPlanned;
  await db.put('transactions', x);
  emit();
}
export function refresh() { emit(); }

// ---- Регулярные платежи (серии) -----------------------------------------
// Серия — «шаблон» повторяющейся операции: { id, type, categoryId, amount,
// currency, rate, note, period: 'day'|'week'|'month'|'year', anchor, nextDate,
// paused }. anchor — исходная дата (её число месяца сохраняется: платёж 31-го
// в коротком месяце — в последний день). За день до nextDate создаётся обычная
// запланированная операция с seriesId: бледная «завтра», в свой день — мигает и
// спрашивает «Записать?». В баланс входит только после подтверждения.
// Серии хранятся в настройках (попадают в резервную копию вместе с ними).
export const SERIES_LEAD_DAYS = 1;

export function seriesList() { return Array.isArray(state.settings.recurring) ? state.settings.recurring : []; }
export function seriesById(id) { return id ? seriesList().find((x) => x.id === id) || null : null; }
// Есть ли у категории действующий (не на паузе) регулярный платёж — для значка на плитке.
export function categoryHasSeries(catId) { return seriesList().some((x) => x.categoryId === catId && !x.paused && !seriesEnded(x)); }
// Ограничение числа платежей: left — сколько ещё операций серии будет создано
// (null/нет — без ограничения). Уже созданные, но не подтверждённые сюда не входят.
export const seriesLimited = (sr) => sr && sr.left != null;
// Сколько платежей осталось с точки зрения пользователя: ещё не созданные + ждущие подтверждения.
export function seriesRemaining(sr) {
  if (!seriesLimited(sr)) return null;
  return Math.max(0, Number(sr.left) || 0) + seriesPending(sr.id).length;
}
// Серия завершена: все платежи по счётчику созданы и подтверждены/удалены.
export function seriesEnded(sr) { return seriesLimited(sr) && seriesRemaining(sr) === 0; }
// Дата последнего платежа ограниченной серии (по расписанию от nextDate).
export function seriesLastDate(sr) {
  if (!seriesLimited(sr)) return null;
  const n = Math.max(0, Number(sr.left) || 0);
  if (!n) { const p = seriesPending(sr.id).map((x) => x.date).sort(); return p.length ? p[p.length - 1] : null; }
  let d = sr.nextDate;
  for (let i = 1; i < n; i++) d = stepSeriesDate(d, sr.period, sr.anchor);
  return d;
}

const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();
// Следующая дата серии после iso.
export function stepSeriesDate(iso, period, anchor) {
  if (period === 'day') return addDays(iso, 1);
  if (period === 'week') return addDays(iso, 7);
  const d = new Date(iso + 'T00:00:00');
  const aDay = Number(String(anchor || iso).slice(8, 10)) || d.getDate();
  if (period === 'year') {
    const aMon = Number(String(anchor || iso).slice(5, 7)) - 1;
    const y = d.getFullYear() + 1;
    return dateISO(new Date(y, aMon, Math.min(aDay, daysInMonth(y, aMon))));
  }
  const y = d.getFullYear() + (d.getMonth() === 11 ? 1 : 0), m = (d.getMonth() + 1) % 12;
  return dateISO(new Date(y, m, Math.min(aDay, daysInMonth(y, m))));
}

// Ближайшая дата после iso, не раньше сегодняшней.
function nextNotPast(iso, period) {
  let n = stepSeriesDate(iso, period, iso), guard = 0;
  while (n < dateISO() && guard++ < 600) n = stepSeriesDate(n, period, iso);
  return n;
}

async function writeSeries(list) {
  state.settings.recurring = list;
  await db.put('settings', { key: 'recurring', value: list });
}

// Запланированные (ещё не подтверждённые) операции серии.
export function seriesPending(id) { return id ? state.transactions.filter((x) => x.seriesId === id && x.pending) : []; }

// До v2.83 были ещё «Плановые платежи» (экран «Прогноз») — то же, что
// регулярные, но без операций в истории; один и тот же платёж мог учитываться
// дважды. Переносим их: повторяющиеся — в регулярные платежи (такой же уже
// есть — не дублируем), будущие разовые — в запланированные операции истории,
// прошедшие разовые — просто убираем (они влияли только на прогноз).
async function migratePlanned() {
  const old = Array.isArray(state.planned) ? [...state.planned] : [];
  if (!old.length) return;
  const PER = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };
  const today = dateISO();
  const list = [...seriesList()];
  for (const p of old) {
    const cat = state.categories.find((c) => c.id === p.categoryId && c.type === p.type)
      || state.categories.find((c) => c.type === p.type && !c.archived);
    const amount = Number(p.amount) || 0;
    if (cat && amount > 0) {
      const period = PER[p.recurrence];
      if (period) {
        const dup = list.some((x) => x.type === p.type && x.categoryId === cat.id && x.period === period && Math.abs(Number(x.amount) - amount) < 0.005);
        if (!dup) {
          const anchor = p.startDate || today;
          let next = anchor, guard = 0;
          while (next < today && guard++ < 2000) next = stepSeriesDate(next, period, anchor);
          const sr = {
            id: uid(), createdAt: Date.now(), type: p.type, categoryId: cat.id, amount,
            currency: p.currency || state.settings.baseCurrency, rate: Number(p.rate) || 1, note: p.note || '',
            period, anchor, nextDate: next, paused: p.active === false,
          };
          if (p.endDate) {
            let n = 0, d = next; guard = 0;
            while (d <= p.endDate && guard++ < 2000) { n++; d = stepSeriesDate(d, period, anchor); }
            sr.left = n;
          }
          if (!(p.endDate && p.endDate < today)) list.push(sr);
        }
      } else if (p.recurrence === 'once' && p.startDate && p.startDate >= today && p.active !== false) {
        const trx = makeTransaction({ type: p.type, amount, currency: p.currency || state.settings.baseCurrency, rate: Number(p.rate) || 1, categoryId: cat.id, note: p.note || '', date: p.startDate });
        trx.pending = true;
        await db.put('transactions', trx);
        state.transactions.push(trx);
      }
    }
    await db.remove('planned', p.id);
  }
  state.planned = [];
  await writeSeries(list);
}

// До v2.63 платёж, добавленный в разделе «Регулярные платежи», сохранялся без
// id, а его операции — без seriesId. Выдаём id и привязываем созданные им
// операции (та же категория, тип и сумма, дата — по расписанию до nextDate).
async function repairSeriesIds() {
  const list = seriesList();
  if (!list.some((x) => !x.id)) return;
  const fixed = [];
  for (const sr0 of list) {
    if (sr0.id) { fixed.push(sr0); continue; }
    const sr = { ...sr0, id: uid() };
    const dates = new Set();
    let d = sr.anchor || sr.nextDate, guard = 0;
    while (d && d < sr.nextDate && guard++ < 400) { dates.add(d); d = stepSeriesDate(d, sr.period, sr.anchor); }
    for (const x of state.transactions) {
      if (x.seriesId || x.type !== sr.type || x.categoryId !== sr.categoryId || Number(x.amount) !== Number(sr.amount) || !dates.has(x.date)) continue;
      x.seriesId = sr.id;
      await db.put('transactions', x);
    }
    fixed.push(sr);
  }
  await writeSeries(fixed);
}

async function dropSeriesPending(id, keepId = null) {
  for (const x of seriesPending(id)) {
    if (x.id === keepId) continue;
    await db.remove('transactions', x.id);
  }
  state.transactions = state.transactions.filter((x) => !(x.seriesId === id && x.pending && x.id !== keepId));
}

// Создать запланированные операции серий, чей день наступает завтра или уже
// наступил (приложение могли не открывать — пропущенные тоже появятся).
export async function syncSeries({ silent = false } = {}) {
  const list = seriesList();
  if (!list.length) return false;
  const limit = addDays(dateISO(), SERIES_LEAD_DAYS);
  let changed = false, listChanged = false;
  for (const sr of list) {
    if (sr.paused || !sr.nextDate) continue;
    if (!state.categories.some((c) => c.id === sr.categoryId)) continue;   // категория удалена
    let guard = 0;
    while (sr.nextDate <= limit && guard++ < 24) {
      if (seriesLimited(sr) && !(Number(sr.left) > 0)) break;   // все платежи по счётчику созданы
      const date = sr.nextDate;
      if (!state.transactions.some((x) => x.seriesId === sr.id && x.date === date)) {
        const cur = sr.currency || state.settings.baseCurrency;
        const rate = cur === state.settings.baseCurrency ? 1 : (rateToBase(cur) || Number(sr.rate) || 1);
        const trx = makeTransaction({ type: sr.type, amount: sr.amount, currency: cur, rate, categoryId: sr.categoryId, date, note: sr.note || '' });
        trx.pending = true; trx.seriesId = sr.id;
        putAmount(trx, sr.amount);   // имя карты в комментарии платежа — с комиссией
        await db.put('transactions', trx);
        state.transactions.push(trx);
        changed = true;
        if (seriesLimited(sr)) sr.left = Number(sr.left) - 1;
      }
      sr.nextDate = stepSeriesDate(date, sr.period, sr.anchor);
      listChanged = true;
    }
  }
  if (listChanged) await writeSeries([...list]);
  if ((changed || listChanged) && !silent) emit();
  return changed;
}

// Создать/обновить серию. При смене расписания (дата/период) уже созданные,
// но не подтверждённые операции серии пересоздаются; при смене суммы,
// категории, заметки — обновляются на месте.
export async function saveSeries(data, { keepTrxId = null } = {}) {
  const list = [...seriesList()];
  const idx = data.id ? list.findIndex((x) => x.id === data.id) : -1;
  const prev = idx >= 0 ? list[idx] : null;
  const sr = { ...(prev || { id: uid(), createdAt: Date.now() }), ...data };
  if (!sr.id) sr.id = uid();   // форма передаёт id: undefined у нового платежа
  // remaining — число платежей, как его видит пользователь (включая ждущие
  // подтверждения); null — без ограничения. Пересчитывается в left ниже.
  const hasRemaining = 'remaining' in data;
  delete sr.remaining;
  sr.amount = Number(sr.amount);
  if (!sr.anchor) sr.anchor = sr.nextDate;
  const scheduleChanged = prev && (prev.nextDate !== sr.nextDate || prev.period !== sr.period || prev.anchor !== sr.anchor);
  // Снята пауза (или продлён завершённый платёж) — пропущенные даты не создаём:
  // следующая — не раньше сегодня.
  const revived = prev && seriesEnded(prev) && hasRemaining && Number(data.remaining) > 0;
  if (prev && ((prev.paused && !sr.paused) || revived)) {
    let guard = 0;
    while (sr.nextDate < dateISO() && guard++ < 600) sr.nextDate = stepSeriesDate(sr.nextDate, sr.period, sr.anchor);
  }
  if (prev && (scheduleChanged || sr.paused)) {
    // На паузу: неподтверждённые убираем, но расписание «откатываем» к самой
    // ранней из них — после снятия паузы этот платёж появится снова.
    if (sr.paused && !scheduleChanged) {
      const dates = seriesPending(sr.id).filter((x) => x.id !== keepTrxId).map((x) => x.date).sort();
      if (dates.length && dates[0] < sr.nextDate) sr.nextDate = dates[0];
    }
    // Убранные неподтверждённые возвращаем в счётчик (они ещё не оплачены).
    const dropped = seriesPending(sr.id).filter((x) => x.id !== keepTrxId).length;
    if (seriesLimited(sr) && !hasRemaining) sr.left = Number(sr.left) + dropped;
    await dropSeriesPending(sr.id, keepTrxId);
  }
  else if (prev) {
    for (const x of seriesPending(sr.id)) {
      if (x.id === keepTrxId) continue;
      x.categoryId = sr.categoryId; x.note = sr.note || '';
      if (sr.currency && sr.currency !== x.currency) { x.currency = sr.currency; x.rate = seriesRate(sr); }
      putAmount(x, sr.amount);
      await db.put('transactions', x);
    }
  }
  if (hasRemaining) {
    if (data.remaining == null) delete sr.left;
    else sr.left = Math.max(0, Math.round(Number(data.remaining)) - seriesPending(sr.id).filter((x) => x.id !== keepTrxId).length);
  }
  if (idx >= 0) list[idx] = sr; else list.push(sr);
  await writeSeries(list);
  await syncSeries({ silent: true });
  emit();
  return sr;
}

// Отключить повтор: серия удаляется вместе с ещё не подтверждёнными
// операциями (кроме keepTrxId). Записанные остаются в истории.
export async function removeSeries(id, { keepTrxId = null } = {}) {
  await dropSeriesPending(id, keepTrxId);
  await writeSeries(seriesList().filter((x) => x.id !== id));
  emit();
}

// Сделать операцию регулярной: серия с её датой как «якорем», следующий
// платёж — через период после неё.
export async function makeSeriesFromTrx(trx, period = 'month') {
  // Повтор включают у старой операции, а следующий платёж уже записан вручную
  // (та же категория, ±5 дней от даты по расписанию, после исходной) — он и
  // есть это «повторение»: привязываем его к серии и не создаём дубль.
  const win = period === 'day' ? 0 : period === 'week' ? 2 : 5;
  const already = [];
  let next = nextNotPast(trx.date, period), guard = 0;
  for (;;) {
    const hit = state.transactions.find((y) => y.id !== trx.id && !y.pending && !y.seriesId && y.type === trx.type
      && y.categoryId === trx.categoryId && y.date > trx.date && Math.abs(daysBetween(y.date, next)) <= win
      && !already.includes(y));
    if (!hit || guard++ > 24) break;
    already.push(hit);
    next = stepSeriesDate(next, period, trx.date);
  }
  const sr = await saveSeries({
    type: trx.type, categoryId: trx.categoryId, amount: typedAmount(trx), currency: trx.currency, rate: trx.rate,
    note: trx.note || '', period, anchor: trx.date, nextDate: next, paused: false,
  });
  for (const y of [state.transactions.find((z) => z.id === trx.id), ...already]) {
    if (y) { y.seriesId = sr.id; await db.put('transactions', y); }
  }
  emit();
  return sr;
}

// Предложить «Сделать ежемесячным?»: в этой категории ровно месяц назад
// (±5 дней) была похожая по сумме операция, а между ними — ни одной (значит,
// платёж раз в месяц, а не частые покупки). Не предлагаем, если у категории
// уже есть регулярный платёж, если пользователь попросил не предлагать или
// уже отвечал в этом месяце.
export function seriesSuggestion(trx) {
  if (!trx || trx.seriesId || trx.pending || trx.sample) return null;
  const s = state.settings;
  if ((s.recurNoSuggest || []).includes(trx.categoryId)) return null;
  if ((s.recurAsked || {})[trx.categoryId] === trx.date.slice(0, 7)) return null;
  if (seriesList().some((x) => x.categoryId === trx.categoryId)) return null;
  const same = state.transactions.filter((x) => x.id !== trx.id && !x.pending && !x.sample
    && x.categoryId === trx.categoryId && x.type === trx.type && x.date <= trx.date);
  const prev = same.filter((x) => { const n = daysBetween(x.date, trx.date); return n >= 25 && n <= 35; })
    .sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  if (!prev) return null;
  const ratio = baseAmount(trx) / (baseAmount(prev) || 1);
  if (ratio < 0.6 || ratio > 1.6) return null;
  if (same.some((x) => x.date > prev.date && x.date < trx.date)) return null;
  return prev;
}
export async function markSuggestAsked(trx, never = false) {
  const asked = { ...(state.settings.recurAsked || {}) };
  asked[trx.categoryId] = trx.date.slice(0, 7);
  state.settings.recurAsked = asked;
  await db.put('settings', { key: 'recurAsked', value: asked });
  if (never) {
    const list = [...new Set([...(state.settings.recurNoSuggest || []), trx.categoryId])];
    state.settings.recurNoSuggest = list;
    await db.put('settings', { key: 'recurNoSuggest', value: list });
  }
}

// Сумма в месяц по действующим сериям (в основной валюте): день ×365/12, неделя ×52/12, год /12.
export function seriesMonthly(type) {
  const k = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 };
  let sum = 0;
  for (const sr of seriesList()) {
    if (sr.paused || sr.type !== type || seriesEnded(sr)) continue;
    if (seriesLimited(sr) && !(Number(sr.left) > 0)) continue;   // впереди новых платежей нет
    sum += seriesSum(sr).amount * seriesRate(sr) * (k[sr.period] || 1);
  }
  return sum;
}

export function totals(from, to) {
  let income = 0, expense = 0;
  for (const t of transactionsInRange(from, to)) {
    if (t.type === 'income') income += baseAmount(t);
    else expense += baseAmount(t);
  }
  return { income, expense, net: income - expense };
}

// Текущий баланс = все доходы − все расходы за всё время (в базовой валюте).
export function currentBalance() {
  let bal = 0;
  for (const t of counted()) {
    bal += t.type === 'income' ? baseAmount(t) : -baseAmount(t);
  }
  return bal;
}

// Разбивка по категориям за период для указанного типа.
export function breakdownByCategory(type, from, to) {
  const map = new Map();
  for (const t of transactionsInRange(from, to)) {
    if (t.type !== type) continue;
    const cat = categoryById(t.categoryId);
    const key = cat ? cat.id : 'none';
    const prev = map.get(key) || { category: cat, amount: 0, count: 0 };
    prev.amount += baseAmount(t);
    prev.count += 1;
    map.set(key, prev);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount);
}

// Помесячная динамика доходов/расходов за последние n месяцев.
export function monthlyTrend(n = 6) {
  const now = new Date();
  const buckets = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    buckets.push({ key: monthKey(dateISO(d)), date: dateISO(d), income: 0, expense: 0 });
  }
  const index = new Map(buckets.map((b) => [b.key, b]));
  for (const t of counted()) {
    const b = index.get(monthKey(t.date));
    if (!b) continue;
    if (t.type === 'income') b.income += baseAmount(t);
    else b.expense += baseAmount(t);
  }
  return buckets;
}

// ---- Поиск по истории ----------------------------------------------------

// Фильтрация операций: текст (заметка/категория), категория, диапазон дат,
// диапазон сумм (в базовой валюте). Пустые поля не ограничивают выборку.
export function searchTransactions(f = {}) {
  const q = (f.query || '').trim().toLowerCase();
  const min = f.amountMin !== '' && f.amountMin != null ? parseFloat(f.amountMin) : null;
  const max = f.amountMax !== '' && f.amountMax != null ? parseFloat(f.amountMax) : null;
  return sortedTransactions().filter((t) => {
    if (f.type && t.type !== f.type) return false;
    if (f.categoryId && t.categoryId !== f.categoryId) return false;
    if (f.currency && t.currency !== f.currency) return false;
    if (f.noFav && t.fav) return false;          // «Не учитывать избранное»
    if (f.dateFrom && t.date < f.dateFrom) return false;
    if (f.dateTo && t.date > f.dateTo) return false;
    const amt = baseAmount(t);
    if (min != null && !Number.isNaN(min) && amt < min) return false;
    if (max != null && !Number.isNaN(max) && amt > max) return false;
    if (q) {
      const cat = categoryById(t.categoryId);
      const hay = ((t.note || '') + ' ' + categoryName(cat)).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

// Валюты, реально использованные в операциях (для фильтра поиска).
// Порядок: сначала основная (если встречалась), затем прочие по алфавиту.
export function usedCurrencies() {
  const base = state.settings.baseCurrency;
  const set = new Set();
  for (const t of state.transactions) if (t.currency) set.add(t.currency);
  const list = [...set];
  return list.sort((a, b) => (a === base ? -1 : b === base ? 1 : a.localeCompare(b)));
}

// ---- Плановые платежи ----------------------------------------------------

export async function savePlanned(data) {
  const existing = data.id ? state.planned.find((p) => p.id === data.id) : null;
  const p = existing ? { ...existing, ...data, amount: Number(data.amount), rate: Number(data.rate) || 1 }
                     : makePlanned(data);
  await db.put('planned', p);
  const idx = state.planned.findIndex((x) => x.id === p.id);
  if (idx >= 0) state.planned[idx] = p; else state.planned.push(p);
  emit();
  return p;
}

export async function deletePlanned(id) {
  await db.remove('planned', id);
  state.planned = state.planned.filter((p) => p.id !== id);
  emit();
}

// Разворачивает один плановый платёж в список дат в диапазоне [from, to].
// Границы включительно: плановый платёж, датированный сегодняшним днём и
// ещё не проведённый как операция, должен учитываться в прогнозе.
function expandOccurrences(p, fromISO, toISO) {
  const dates = [];
  if (!p.active) return dates;
  const hardEnd = p.endDate && p.endDate < toISO ? p.endDate : toISO;
  let cur = nextOnOrAfter(p, fromISO);

  // Защита от бесконечного цикла.
  let guard = 0;
  while (cur && cur <= hardEnd && guard < 5000) {
    if (cur >= fromISO) dates.push(cur);
    if (p.recurrence === 'once') break;
    const next = stepDate(cur, p.recurrence);
    if (!next) break;
    cur = next;
    guard++;
  }
  return dates;
}

function stepDate(iso, rec) {
  const d = new Date(iso + 'T00:00:00');
  if (rec === 'daily') d.setDate(d.getDate() + 1);
  else if (rec === 'weekly') d.setDate(d.getDate() + 7);
  else if (rec === 'monthly') d.setMonth(d.getMonth() + 1);
  else if (rec === 'yearly') d.setFullYear(d.getFullYear() + 1);
  else return null;
  return dateISO(d);
}

function nextOnOrAfter(p, fromISO) {
  if (p.recurrence === 'once') return p.startDate;
  let cur = p.startDate;
  let guard = 0;
  while (cur < fromISO && guard < 5000) {
    const next = stepDate(cur, p.recurrence);
    if (!next) return null;
    cur = next;
    guard++;
  }
  return cur;
}

// ---- Прогноз -------------------------------------------------------------

// Число дней ведения учёта: от самой ранней операции до сегодня включительно.
// Период для среднего темпа — от начала истории (trendStart) до сегодня.
export function dataSpanDays() {
  const list = counted();
  if (!list.length) return 0;
  const start = trendStart();
  let min = start;
  if (!min) for (const t of list) if (min === null || t.date < min) min = t.date;
  return Math.max(1, daysBetween(min, dateISO()) + 1);
}
// Операции, входящие в средний темп (без тех, что раньше начала истории).
function trendList() {
  const start = trendStart();
  return counted().filter((t) => !t.sample && (!start || t.date >= start));
}

// Средний дневной чистый поток (доходы−расходы) за ВЕСЬ период ведения учёта:
// (все доходы − все расходы) ÷ число дней. Чем дольше ведётся учёт, тем точнее.
// excludeSeries — без операций действующих регулярных платежей: в прогнозе и
// планировании они добавляются явно по расписанию (иначе, например, аренда
// учлась бы дважды — в среднем по истории и по датам впереди).
export function averageDailyNet({ excludeSeries = false } = {}) {
  let list = trendList();
  if (!list.length) return 0;
  if (excludeSeries) {
    const ids = new Set(seriesList().filter((x) => !x.paused).map((x) => x.id));
    list = list.filter((t) => !(t.seriesId && ids.has(t.seriesId)));
  }
  let i = 0, o = 0;
  for (const t of list) { if (t.type === 'income') i += baseAmount(t); else o += baseAmount(t); }
  return (i - o) / dataSpanDays();
}

// Курс серии к основной валюте (актуальный, иначе сохранённый).
function seriesRate(sr) {
  const cur = sr.currency || state.settings.baseCurrency;
  return cur === state.settings.baseCurrency ? 1 : (rateToBase(cur) || Number(sr.rate) || 1);
}
// Следующий платёж серии: { amount, currency, card } — с комиссией карты, если её
// имя есть в комментарии платежа.
export function seriesSum(sr) {
  return putAmount({ type: sr.type, currency: sr.currency || state.settings.baseCurrency, rate: seriesRate(sr), note: sr.note || '' }, Number(sr.amount) || 0);
}

// Будущие (ещё не проведённые) платежи до toISO включительно:
//  — запланированные операции, ждущие подтверждения (разовые и уже созданные
//    регулярные; в т.ч. наступившие, но не подтверждённые);
//  — даты действующих регулярных платежей, которые ещё не созданы.
// В балансе они не учтены (до «Записать»), поэтому прогноз добавляет их явно.
export function scheduledFlows(toISO, { seriesOnly = false } = {}) {
  let inc = 0, out = 0;
  const items = [];
  const add = (type, amt, date, src) => {
    if (type === 'income') inc += amt; else out += amt;
    items.push({ type, amount: amt, date, ...src });
  };
  for (const x of state.transactions) {
    if (!x.pending || x.date > toISO) continue;
    if (seriesOnly && !x.seriesId) continue;
    add(x.type, baseAmount(x), x.date, { trx: x });
  }
  for (const sr of seriesList()) {
    if (sr.paused || !sr.nextDate) continue;
    if (!state.categories.some((c) => c.id === sr.categoryId)) continue;
    const amt = seriesSum(sr).amount * seriesRate(sr);
    const cap = seriesLimited(sr) ? Math.max(0, Number(sr.left) || 0) : Infinity;
    let d = sr.nextDate, guard = 0, n = 0;
    while (d <= toISO && n < cap && guard++ < 2000) { add(sr.type, amt, d, { series: sr }); n++; d = stepSeriesDate(d, sr.period, sr.anchor); }
  }
  return { inc, out, items };
}

// Средний дневной вклад регулярных платежей.
// Из чего складывается «В среднем в месяц» (для окна «Как посчитано»).
export function rateBreakdown() {
  const all = trendList();
  const ids = new Set(seriesList().filter((x) => !x.paused).map((x) => x.id));
  const list = all.filter((t) => !(t.seriesId && ids.has(t.seriesId)));
  const span = dataSpanDays();
  let from = trendStart(), inc = 0, out = 0;
  if (!from) for (const t of all) if (!from || t.date < from) from = t.date;
  for (const t of list) { if (t.type === 'income') inc += baseAmount(t); else out += baseAmount(t); }
  const top = list.filter((t) => t.type === 'expense').sort((a, b) => baseAmount(b) - baseAmount(a)).slice(0, 3);
  const M = 30.44;
  const hist = span ? (inc - out) / span * M : 0;
  const series = seriesDailyNet() * M;
  const planned = plannedDailyNet() * M;
  return { from, span, inc, out, hist, series, planned, total: hist + series + planned, top, samples: all.filter((t) => t.sample).length };
}

export function seriesDailyNet() {
  return (seriesMonthly('income') - seriesMonthly('expense')) / (365 / 12);
}

// Средний дневной вклад плановых платежей (зарплата и т.п.), приведённый к дню.
export function plannedDailyNet() {
  const perDay = { once: 0, daily: 1, weekly: 1 / 7, monthly: 1 / 30.44, yearly: 1 / 365 };
  let sum = 0;
  for (const p of state.planned) {
    if (!p.active) continue;
    const rate = perDay[p.recurrence] || 0;
    if (!rate) continue;
    sum += baseAmount(p) * rate * (p.type === 'income' ? 1 : -1);
  }
  return sum;
}

// Оценка накопления на цель. dailyRate = тренд по истории + плановые доходы.
export function planningEstimate(goalAmount) {
  const spanDays = dataSpanDays();
  // Те же условия, что у прогноза: прошёл полный цикл (30 дней с первой
  // записи) и есть и доходы, и расходы. Раньше темп — случайная цифра.
  const enoughData = forecastReadiness().ready;
  // Темп = тренд по истории (без регулярных) + плановые платежи + регулярные.
  const dailyRate = averageDailyNet({ excludeSeries: true }) + plannedDailyNet() + seriesDailyNet();
  const amount = Number(goalAmount) || 0;
  // Свободные деньги: баланс минус уже назначенные разовые платежи (запланированные,
  // ещё не подтверждённые) — они «заняты», копить из них нельзя. Регулярные
  // учтены в темпе.
  let committed = 0;
  for (const x of state.transactions) if (x.pending && !x.seriesId) committed += x.type === 'income' ? baseAmount(x) : -baseAmount(x);
  const balance = currentBalance() + committed;
  const canBuyNow = amount > 0 && balance >= amount; // уже хватает — покупка сразу
  let days = null, date = null, reachable = false;
  if (!canBuyNow && dailyRate > 0 && amount > 0) {
    // копим недостающую часть от свободного баланса
    const need = amount - Math.max(0, balance);
    days = Math.ceil(need / dailyRate);
    date = addDays(dateISO(), days);
    reachable = true;
  }
  return { enoughData, spanDays, dailyRate, monthlyRate: dailyRate * 30.44, days, date, reachable, balance, canBuyNow, remainingAfter: balance - amount };
}

// Прогноз остатка на целевую дату:
//   остаток = текущий баланс
//           + плановые платежи (доходы−расходы) до целевой даты
//           + тренд (средний дневной чистый поток × число дней вперёд)
export function forecast(targetISO) {
  const today = dateISO();
  const balance = currentBalance();
  const daysAhead = Math.max(0, daysBetween(today, targetISO));

  let plannedIn = 0, plannedOut = 0;
  const items = [];
  if (targetISO >= today) {
    for (const p of state.planned) {
      const occ = expandOccurrences(p, today, targetISO);
      if (!occ.length) continue;
      const per = baseAmount(p);
      const sum = per * occ.length;
      if (p.type === 'income') plannedIn += sum; else plannedOut += sum;
      items.push({ planned: p, count: occ.length, total: sum, next: occ[0] });
    }
  }

  // Запланированные операции и регулярные платежи до целевой даты — в
  // «Плановые доходы / расходы»; тренд — без операций регулярных платежей.
  const sched = targetISO >= today ? scheduledFlows(targetISO) : { inc: 0, out: 0, items: [] };
  plannedIn += sched.inc; plannedOut += sched.out;
  const trendDaily = averageDailyNet({ excludeSeries: true });
  const trendDelta = trendDaily * daysAhead;
  const projected = balance + plannedIn - plannedOut + trendDelta;

  return {
    today, targetISO, daysAhead, enoughData: dataSpanDays() >= 30,
    balance, plannedIn, plannedOut, trendDaily, trendDelta, projected,
    items: items.sort((a, b) => (a.next < b.next ? -1 : 1)),
    scheduled: sched.items,
  };
}

// ---- Бюджеты -------------------------------------------------------------

export async function saveBudget(data) {
  const existing = data.id ? state.budgets.find((b) => b.id === data.id) : null;
  const b = existing ? { ...existing, ...data, limit: Number(data.limit) } : makeBudget(data);
  await db.put('budgets', b);
  const idx = state.budgets.findIndex((x) => x.id === b.id);
  if (idx >= 0) state.budgets[idx] = b; else state.budgets.push(b);
  emit();
  return b;
}

export async function deleteBudget(id) {
  await db.remove('budgets', id);
  state.budgets = state.budgets.filter((b) => b.id !== id);
  emit();
}

// Учитывается ли расход в лимитах. «Не учитывать избранное» (настройка
// budgetNoFav) — операции со звёздочкой не входят ни в общий лимит, ни в
// лимиты по категориям, ни в кружок лимита на главном экране.
function countsForLimit(t) {
  return t.type === 'expense' && !(state.settings.budgetNoFav && t.fav);
}

// Сумма избранных (со звёздочкой) расходов за текущий месяц — показывается
// под переключателем, чтобы было видно, о какой сумме речь. categoryIds —
// только по этим категориям (для режима лимитов по категориям).
export function monthFavExpense(categoryIds = null) {
  const [from, to] = periodRange('month');
  let sum = 0, count = 0;
  for (const t of transactionsInRange(from, to)) {
    if (t.type !== 'expense' || !t.fav) continue;
    if (categoryIds && !categoryIds.has(t.categoryId)) continue;
    sum += baseAmount(t); count++;
  }
  return { sum, count };
}

// Статус бюджетов за текущий месяц.
export function budgetStatus() {
  const [from, to] = periodRange('month');
  return state.budgets.map((b) => {
    const cat = categoryById(b.categoryId);
    let spent = 0;
    for (const t of transactionsInRange(from, to)) {
      if (countsForLimit(t) && t.categoryId === b.categoryId) spent += baseAmount(t);
    }
    return {
      budget: b, category: cat, spent,
      limit: b.limit,
      remaining: b.limit - spent,
      ratio: b.limit > 0 ? spent / b.limit : 0,
    };
  }).sort((a, b) => b.ratio - a.ratio);
}

// Все расходы за текущий месяц (для общего лимита; без избранного, если
// включено «Не учитывать избранное»).
export function monthExpenseTotal() {
  const [from, to] = periodRange('month');
  let sum = 0;
  for (const t of transactionsInRange(from, to)) if (countsForLimit(t)) sum += baseAmount(t);
  return sum;
}

export function currentMonthKey() { return monthKey(dateISO()); }

// Сводный статус лимита за месяц (для сигнала в шапке). В детальном режиме —
// сумма лимитов и трат по бюджетным категориям; иначе — общий лимит.
export function budgetOverallStatus() {
  const s = state.settings;
  let limit = 0, spent = 0;
  if (s.budgetDetailed) {
    const [from, to] = periodRange('month');
    for (const b of state.budgets) {
      limit += Number(b.limit) || 0;
      for (const t of transactionsInRange(from, to)) if (countsForLimit(t) && t.categoryId === b.categoryId) spent += baseAmount(t);
    }
  } else {
    limit = Number(s.budgetTotal) || 0;
    spent = monthExpenseTotal();
  }
  const ratio = limit > 0 ? spent / limit : 0;
  return { has: limit > 0, limit, spent, ratio, over: limit > 0 && spent > limit, muted: s.budgetMutedMonth === currentMonthKey() };
}

// ---- Цели (Планирование) -------------------------------------------------

export async function saveGoal(data) {
  const existing = data.id ? state.goals.find((g) => g.id === data.id) : null;
  const g = existing ? { ...existing, ...data, amount: Number(data.amount) || 0 } : makeGoal(data);
  await db.put('goals', g);
  const idx = state.goals.findIndex((x) => x.id === g.id);
  if (idx >= 0) state.goals[idx] = g; else state.goals.push(g);
  emit();
  return g;
}

export async function deleteGoal(id) {
  await db.remove('goals', id);
  state.goals = state.goals.filter((g) => g.id !== id);
  emit();
}

// ---- Экспорт / импорт ----------------------------------------------------

export async function exportAll() {
  const dump = await db.exportAll();
  return { app: 'FinTracker', version: 1, exportedAt: new Date().toISOString(), data: dump };
}

export async function importAll(payload) {
  const data = payload && payload.data ? payload.data : payload;
  // Безопасность импорта: картинка категории — только встроенное изображение
  // (data:image/…). Ссылки на внешние адреса и прочее отбрасываем — иначе
  // чужой файл резервной копии мог бы подгружать картинки с посторонних сайтов.
  if (data && Array.isArray(data.categories)) {
    for (const c of data.categories) {
      if (c && c.image != null && !(typeof c.image === 'string' && /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(c.image))) delete c.image;
    }
  }
  await db.importAll(data);
  await init();
}

export function transactionsToCSV() {
  const rows = [['date', 'type', 'category', 'amount', 'currency', 'rate', 'amount_base', 'note']];
  for (const t of sortedTransactions()) {
    const cat = categoryById(t.categoryId);
    rows.push([
      t.date, t.type, text(cat ? categoryName(cat) : ''), t.amount, t.currency,
      t.rate, baseAmount(t).toFixed(2), text(t.note || ''),
    ]);
  }
  return rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  // Текст пользователя (заметка, название категории), начинающийся с = + - @,
  // Excel/Numbers выполнил бы как формулу — экранируем апострофом.
  function text(v) { const x = String(v); return /^[=+\-@\t\r]/.test(x) ? "'" + x : x; }
}

export async function resetAll({ keepCategories = false } = {}) {
  const stores = keepCategories
    ? ['transactions', 'planned', 'budgets', 'goals']
    : ['transactions', 'categories', 'planned', 'budgets', 'goals'];
  for (const s of stores) await db.clear(s);
  // Регулярные платежи и карты — тоже данные (иначе после сброса снова появились бы
  // запланированные операции).
  for (const k of ['recurring', 'recurAsked', 'recurNoSuggest', 'together', 'togetherInvite', 'cards']) { await db.remove('settings', k); delete state.settings[k]; }
  await init(); // настройки (язык/тема/фон) сохраняются; категории пере-создаются, если удалены
}
