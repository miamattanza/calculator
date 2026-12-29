// models.js — фабрики сущностей и данные по умолчанию.

export const APP_VERSION = '3.02';

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// Категории по умолчанию (создаются при первом запуске).
// icon — эмодзи (нативно рендерится на iOS), color — акцент.
// key — стабильный идентификатор для перевода имени (см. i18n «cat_<key>»).
// У пользовательских категорий key отсутствует — показывается их имя как есть.
// Соответствие стандартных категорий новым иконкам-плиткам (iconKey) и цвету
// (приглушённая палитра v2.44: близкая яркость и насыщенность у всех цветов). Стандартные доходы пока на эмодзи (иконки доходов уже есть
// в проекте и доступны для выбора в редакторе), но с цветами из палитры.
export const DEFAULT_TILE_MAP = {
  groceries:     { iconKey: 'groceries',                color: '#69965A' },
  cafe:          { iconKey: 'cafe-restaurants',         color: '#C66B63' },
  transport:     { iconKey: 'public-transport',         color: '#568C82' },
  housing:       { iconKey: 'rent-mortgage',            color: '#A78360' },
  health:        { iconKey: 'doctors-diagnostics',      color: '#538F9B' },
  entertainment: { iconKey: 'cinema-theatre-concerts',  color: '#A98034' },
  shopping:      { iconKey: 'clothing-shoes',           color: '#A36D91' },
  communication: { iconKey: 'internet-tv',              color: '#5889AC' },
  other:         { iconKey: 'miscellaneous',            color: '#818995' },
  // Доходы — только цвет (эмодзи оставляем)
  salary:        { color: '#5A9667' },
  sidejob:       { color: '#728A55' },
  gift:          { color: '#BC7F55' },
  investments:   { color: '#4B9094' },
  other_income:  { color: '#818995' },
};

// Переход на приглушённую палитру (v2.44): прежний цвет → новый. Применяется
// один раз к уже созданным категориям (только если цвет был из старой палитры —
// свои цвета с колеса не трогаем).
export const PALETTE_V2_MAP = {
  '#84542A': '#A78360', '#993229': '#C66B63', '#305A88': '#568C82', '#2C775C': '#538F9B', '#8A3865': '#A36D91', '#43368C': '#7B79B1', '#96782C': '#A98034', '#3F7836': '#C07C56', '#2A2F51': '#5D7298', '#646D2C': '#8A8E58', '#296670': '#5889AC', '#52396A': '#856F9E', '#726B65': '#818995', '#7A297A': '#AB6983', '#2F7F2F': '#5A9667', '#32511F': '#728A55', '#2F6B74': '#4B9094', '#8A7F38': '#9E8F55', '#3F8D5C': '#569D7F', '#478575': '#508989', '#A66B30': '#BC7F55', '#586674': '#728697', '#6D7F39': '#88935A', '#2E8A5F': '#5A9667',
};
// v2.45: зелёный и золотой приведены к общей яркости остальных цветов.
export const PALETTE_V3_MAP = { '#72B957': '#69965A', '#C69A4D': '#A98034' };
// Прежние цвета стандартных категорий: если не меняли — получают новый свой цвет.
export const OLD_DEFAULT_COLORS = {
  groceries: '#993229', cafe: '#993229', transport: '#305A88', housing: '#84542A', health: '#2C775C',
  entertainment: '#96782C', shopping: '#8A3865', communication: '#84542A', other: '#726B65',
  salary: '#2E8A5F', sidejob: '#2E8A5F', gift: '#3F7836', investments: '#2A2F51', other_income: '#726B65',
};

// Позиции (order) заданы явно: у расходов на первой странице 7 категорий и одна
// пустая ячейка «+» (slot 7 пропущен), ещё две категории — на второй странице
// (slots 8–9). Так пользователь сразу видит, что категории можно добавлять и что
// список продолжается на следующей странице.
export const DEFAULT_CATEGORIES = [
  // Расходы (иконки-плитки)
  { key: 'groceries',     name: 'Продукты',    type: 'expense', icon: '🛒', color: '#69965A', iconKey: 'groceries',              order: 0 },
  { key: 'cafe',          name: 'Кафе',        type: 'expense', icon: '☕️', color: '#C66B63', iconKey: 'cafe-restaurants',       order: 1 },
  { key: 'transport',     name: 'Транспорт',   type: 'expense', icon: '🚕', color: '#568C82', iconKey: 'public-transport',       order: 2 },
  { key: 'housing',       name: 'Жильё',       type: 'expense', icon: '🏠', color: '#A78360', iconKey: 'rent-mortgage',          order: 3 },
  { key: 'health',        name: 'Здоровье',    type: 'expense', icon: '💊', color: '#538F9B', iconKey: 'doctors-diagnostics',    order: 4 },
  { key: 'entertainment', name: 'Развлечения', type: 'expense', icon: '🎬', color: '#A98034', iconKey: 'cinema-theatre-concerts', order: 5 },
  { key: 'shopping',      name: 'Покупки',     type: 'expense', icon: '🛍', color: '#A36D91', iconKey: 'clothing-shoes',         order: 6 },
  // slot 7 — пустая ячейка «+»
  { key: 'communication', name: 'Связь',       type: 'expense', icon: '📱', color: '#5889AC', iconKey: 'internet-tv',            order: 8 },
  { key: 'other',         name: 'Прочее',      type: 'expense', icon: '🔖', color: '#818995', iconKey: 'miscellaneous',          order: 9 },
  // Доходы (эмодзи, цвета из палитры)
  { key: 'salary',        name: 'Зарплата',    type: 'income',  icon: '💼', color: '#5A9667', order: 0 },
  { key: 'sidejob',       name: 'Подработка',  type: 'income',  icon: '🧾', color: '#728A55', order: 1 },
  { key: 'gift',          name: 'Подарок',     type: 'income',  icon: '🎁', color: '#BC7F55', order: 2 },
  { key: 'investments',   name: 'Инвестиции',  type: 'income',  icon: '📈', color: '#4B9094', order: 3 },
  { key: 'other_income',  name: 'Прочее',      type: 'income',  icon: '💰', color: '#818995', order: 4 },
];

export function makeCategory({ name, type, icon, color, order, key, image, currency, iconKey, iconColor, noBg }) {
  const c = { id: uid(), name, type, icon: icon || '🔖', color: color || '#818995', order: order || 0 };
  if (key) c.key = key;
  if (image) c.image = image;
  if (iconKey) c.iconKey = iconKey;
  if (currency) c.currency = currency;
  if (iconColor) c.iconColor = iconColor;   // цвет иконки (по умолчанию белый)
  if (noBg) c.noBg = true;                   // «без фона»: показывать только иконку
  return c;
}

export function makeTransaction({ type, amount, currency, rate, categoryId, date, note }) {
  return {
    id: uid(),
    type,                       // 'income' | 'expense'
    amount: Number(amount),     // в валюте операции
    currency: currency || 'RUB',
    rate: Number(rate) || 1,    // курс к базовой валюте
    categoryId: categoryId || null,
    date,                       // YYYY-MM-DD
    note: note || '',
    createdAt: Date.now(),
  };
}

export function makePlanned({ type, amount, currency, rate, categoryId, note, recurrence, startDate, endDate }) {
  return {
    id: uid(),
    type,
    amount: Number(amount),
    currency: currency || 'RUB',
    rate: Number(rate) || 1,
    categoryId: categoryId || null,
    note: note || '',
    recurrence: recurrence || 'monthly', // once|daily|weekly|monthly|yearly
    startDate,                           // YYYY-MM-DD
    endDate: endDate || null,
    active: true,
  };
}

export function makeBudget({ categoryId, limit, currency }) {
  return { id: uid(), categoryId, limit: Number(limit), currency: currency || 'RUB', period: 'month' };
}

export function makeGoal({ name, amount, currency }) {
  return { id: uid(), name: name || '', amount: Number(amount) || 0, currency: currency || 'RUB', createdAt: Date.now() };
}

// Настройки по умолчанию.
export const DEFAULT_SETTINGS = {
  baseCurrency: 'RUB',
  currentCurrency: null,  // «ходовая» валюта (null = следует за основной)
  convertAll: false,      // false — сценарий 1 (у каждой операции своя валюта);
                          // true — сценарий 2 (вся история в текущей валюте)
  language: 'ru',
  theme: 'system',      // 'system' — служебное значение первого запуска: store
                        // приведёт его к light/dark по системной теме. Далее — только light | dark.
  splitHistory: true,   // раздельная история по типу в окнах Расходы/Доходы
  fitHistory: true,     // подгонять число строк истории под размер экрана (v1.4)
  maxRows: 10,          // лимит строк истории, когда fitHistory выключен
  sumPlusLeft: false,   // режим для левши: «+», колёсико валюты и переключатель валют истории — слева
  forecastUnlockedShown: false, // сообщение «прогноз и планирование доступны» уже показано
  budgetNoFav: false, // лимиты: не учитывать операции со звёздочкой
  histDayBars: false, // история: шкалы сумм по дням
  histNoFav: false,   // история и итог месяца: не учитывать избранное
  confirmTrxDelete: true, // спрашивать перед удалением операции (выкл. — сразу, с «Отменить»)
  soundFeedback: false, // звуковой сигнал при записи операции (вибро — всегда)
  pendingVisual: 'wave', // вид напоминания о наступивших запланированных: 'wave' (волна) | 'glow' (подсветка)
  pendingSound: true,
  analyticsRolling: false, // аналитика: false — календарный период (с понедельника/1-го числа), true — последние 7 дней/месяц/год   // звуковой сигнал, когда приложение спрашивает «Записать?»
  langChosen: false,    // выбран ли язык при первом запуске
  onboarded: false,     // показан ли вводный тур
  background: 'none',   // фоновый паттерн ('none' | id | 'custom')
  bgCustom: null,       // свой фон (dataURL)
  cardFee: null,        // надбавка «Карта»: { on, kind: 'pct' | 'sum', value, cur } (см. store.cardFor)
  budgetTotal: 0,       // общий месячный лимит (0 = не задан)
  budgetDetailed: false,// детализировать лимиты по категориям
  budgetMutedMonth: '', // месяц (YYYY-MM), в котором уведомление о лимите отключено
  rates: {},            // курсы валют к основной: 1 <code> = rates[code] базовой
  ratesUpdatedAt: 0,    // когда курсы последний раз загружены онлайн (мс)
  convCurrencies: null, // список валют конвертера (null = все по умолчанию)
  lastBackupAt: 0,      // время последней резервной копии (Экспорт)
  backupSnoozeUntil: 0, // до какого времени отложено напоминание о копии
  seeded: false,        // созданы ли дефолтные категории
};
