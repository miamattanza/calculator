// rates.js — курсы валют: автообновление онлайн и «гарантия курса».
//
// Курсы хранятся в settings.rates как «1 <code> = rates[code] основной валюты»,
// с полной точностью (6 значащих цифр); округление — только при показе.
// Источники (по очереди, до первого успешного):
//   1) open.er-api.com — рыночные курсы, все валюты;
//   2) jsDelivr-зеркало fawazahmed0/currency-api — рыночные, все валюты;
//   3) cbr-xml-daily.ru — официальные курсы ЦБ РФ (резерв).
// Вручную введённые курсы не затираются, если источник валюту не отдал.

import * as store from './store.js';
import { CURRENCIES } from './format.js';

const STALE_MS = 6 * 3600 * 1000;   // старше 6 часов — обновляем автоматически

// Точный курс: 6 значащих цифр (без «хвостов» и без потери точности).
export function preciseRate(r) {
  r = Number(r) || 0;
  return r > 0 ? Number(r.toPrecision(6)) : 0;
}

async function getJSON(url) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 9000) : null;
  try {
    const res = await fetch(url, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined });
    if (!res.ok) throw new Error('http ' + res.status);
    return await res.json();
  } finally { if (timer) clearTimeout(timer); }
}

// perBase[code] = сколько <code> за 1 основную → наш формат 1 <code> = 1/perBase основной.
function fromPerBase(base, perBase) {
  const out = {};
  for (const code of Object.keys(CURRENCIES)) {
    if (code === base) continue;
    const v = Number(perBase[code]);
    if (v > 0) out[code] = preciseRate(1 / v);
  }
  return out;
}

async function srcErApi(base) {
  const j = await getJSON(`https://open.er-api.com/v6/latest/${base}`);
  if (!j || j.result !== 'success' || !j.rates) throw new Error('bad');
  return fromPerBase(base, j.rates);
}

async function srcJsDelivr(base) {
  const b = base.toLowerCase();
  const j = await getJSON(`https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${b}.json`);
  const m = j && j[b];
  if (!m) throw new Error('bad');
  const up = {};
  for (const k of Object.keys(m)) up[k.toUpperCase()] = m[k];
  return fromPerBase(base, up);
}

async function srcCBR(base) {
  const j = await getJSON('https://www.cbr-xml-daily.ru/daily_json.js');
  if (!j || !j.Valute) throw new Error('bad');
  const rubPer = (code) => {
    if (code === 'RUB') return 1;
    const v = j.Valute[code];
    return v && v.Value > 0 && v.Nominal > 0 ? v.Value / v.Nominal : null;
  };
  const baseRub = rubPer(base);
  if (!baseRub) throw new Error('no base');
  const out = {};
  for (const code of Object.keys(CURRENCIES)) {
    if (code === base) continue;
    const cr = rubPer(code);
    if (cr) out[code] = preciseRate(cr / baseRub);
  }
  return out;
}

// Загрузить курсы к основной валюте `base` (без записи). null — все источники недоступны.
export async function fetchRatesFor(base) {
  for (const src of [srcErApi, srcJsDelivr, srcCBR]) {
    try {
      const r = await src(base);
      if (r && Object.keys(r).length) return r;
    } catch (e) { /* следующий источник */ }
  }
  return null;
}

let inflight = null;

// Обновить курсы. force=false — только если устарели (или их нет). Возвращает
// true, если курсы свежие (обновлены сейчас или раньше), false — офлайн/ошибка.
export function updateRates({ force = false } = {}) {
  const s = store.getState().settings;
  const fresh = s.ratesUpdatedAt && Date.now() - s.ratesUpdatedAt < STALE_MS && Object.keys(s.rates || {}).length;
  if (!force && fresh) return Promise.resolve(true);
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
      const base = store.baseCurrency();
      const got = await fetchRatesFor(base);
      if (!got || store.baseCurrency() !== base) return false;
      const rates = { ...(store.getState().settings.rates || {}), ...got };
      delete rates[base];
      await store.setSetting('rates', rates);
      await store.setSetting('ratesUpdatedAt', Date.now());
      await store.repairRates();     // починить операции с неверным курсом
      return true;
    } finally { inflight = null; }
  })();
  return inflight;
}

// Гарантировать курс валюты к основной: если его нет — пробуем загрузить.
// true — курс есть; false — нет (офлайн) и его нужно ввести вручную.
export async function ensureRate(code) {
  if (!code || store.rateToBase(code) != null) return true;
  await updateRates({ force: true });
  return store.rateToBase(code) != null;
}

// Валюта страны, где находится пользователь: по часовому поясу (точнее отражает
// место), затем по региону языка системы. null — не определили.
const TZ_CUR = {
  'Europe/Moscow': 'RUB', 'Europe/Kaliningrad': 'RUB', 'Europe/Samara': 'RUB', 'Europe/Volgograd': 'RUB',
  'Asia/Yekaterinburg': 'RUB', 'Asia/Omsk': 'RUB', 'Asia/Novosibirsk': 'RUB', 'Asia/Krasnoyarsk': 'RUB',
  'Asia/Irkutsk': 'RUB', 'Asia/Yakutsk': 'RUB', 'Asia/Vladivostok': 'RUB', 'Asia/Magadan': 'RUB', 'Asia/Kamchatka': 'RUB',
  'Europe/Kiev': 'UAH', 'Europe/Kyiv': 'UAH', 'Europe/Minsk': 'BYN', 'Asia/Tbilisi': 'GEL', 'Asia/Yerevan': 'AMD',
  'Asia/Baku': 'AZN', 'Asia/Bishkek': 'KGS', 'Asia/Dushanbe': 'TJS', 'Asia/Tashkent': 'UZS', 'Asia/Samarkand': 'UZS',
  'Europe/Chisinau': 'MDL', 'Asia/Ashgabat': 'TMT', 'Asia/Almaty': 'KZT', 'Asia/Qyzylorda': 'KZT', 'Asia/Aqtobe': 'KZT',
  'Asia/Aqtau': 'KZT', 'Asia/Atyrau': 'KZT', 'Asia/Oral': 'KZT', 'Asia/Qostanay': 'KZT',
  'Europe/Istanbul': 'TRY', 'Asia/Dubai': 'AED', 'Asia/Kolkata': 'INR', 'Asia/Calcutta': 'INR',
  'Asia/Jakarta': 'IDR', 'Asia/Makassar': 'IDR', 'Asia/Jayapura': 'IDR', 'Asia/Pontianak': 'IDR',
  'Asia/Bangkok': 'THB', 'Asia/Ho_Chi_Minh': 'VND', 'Asia/Saigon': 'VND', 'Asia/Seoul': 'KRW', 'Asia/Hong_Kong': 'HKD',
  'Asia/Singapore': 'SGD', 'Asia/Kuala_Lumpur': 'MYR', 'Asia/Manila': 'PHP', 'Asia/Jerusalem': 'ILS', 'Asia/Tel_Aviv': 'ILS',
  'Africa/Cairo': 'EGP', 'Europe/Warsaw': 'PLN', 'Europe/Prague': 'CZK', 'Europe/Belgrade': 'RSD',
  'Asia/Shanghai': 'CNY', 'Asia/Tokyo': 'JPY', 'Europe/Zurich': 'CHF', 'Europe/London': 'GBP',
  'Australia/Sydney': 'AUD', 'Australia/Melbourne': 'AUD', 'Australia/Brisbane': 'AUD', 'Australia/Perth': 'AUD',
  'America/Toronto': 'CAD', 'America/Vancouver': 'CAD',
};
const REGION_CUR = {
  RU: 'RUB', US: 'USD', GB: 'GBP', CN: 'CNY', JP: 'JPY', CH: 'CHF', KZ: 'KZT', UA: 'UAH', BY: 'BYN', GE: 'GEL',
  AM: 'AMD', AZ: 'AZN', KG: 'KGS', TJ: 'TJS', UZ: 'UZS', MD: 'MDL', TM: 'TMT', TR: 'TRY', AE: 'AED', IN: 'INR',
  ID: 'IDR', TH: 'THB', VN: 'VND', KR: 'KRW', HK: 'HKD', SG: 'SGD', MY: 'MYR', PH: 'PHP', IL: 'ILS', EG: 'EGP',
  PL: 'PLN', CZ: 'CZK', RS: 'RSD', CA: 'CAD', AU: 'AUD',
  DE: 'EUR', FR: 'EUR', IT: 'EUR', ES: 'EUR', NL: 'EUR', BE: 'EUR', AT: 'EUR', PT: 'EUR', FI: 'EUR', IE: 'EUR',
  GR: 'EUR', SK: 'EUR', SI: 'EUR', EE: 'EUR', LV: 'EUR', LT: 'EUR', CY: 'EUR', MT: 'EUR', LU: 'EUR', HR: 'EUR',
};
export function localCurrency() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (TZ_CUR[tz]) return TZ_CUR[tz];
    if (/^Europe\//.test(tz) && ['Berlin', 'Paris', 'Rome', 'Madrid', 'Amsterdam', 'Brussels', 'Vienna', 'Lisbon', 'Helsinki',
      'Dublin', 'Athens', 'Bratislava', 'Ljubljana', 'Tallinn', 'Riga', 'Vilnius', 'Nicosia', 'Malta', 'Luxembourg', 'Zagreb']
      .includes(tz.split('/')[1])) return 'EUR';
    if (/^America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Detroit)/.test(tz)) return 'USD';
  } catch (e) { /* нет Intl */ }
  const langs = (typeof navigator !== 'undefined' && (navigator.languages || [navigator.language])) || [];
  for (const l of langs) {
    const m = /[-_]([A-Za-z]{2})$/.exec(l || '');
    if (m && REGION_CUR[m[1].toUpperCase()]) return REGION_CUR[m[1].toUpperCase()];
  }
  return null;
}

// Валюты барабана рядом с суммой на главном экране: первой — текущая (по
// умолчанию), затем основная, затем валюты конвертера (или местная/доллар/евро).
// Только валюты с известным курсом; до 6 штук.
export function wheelCurrencies() {
  const s = store.getState().settings;
  const base = store.baseCurrency();
  const extra = Array.isArray(s.convCurrencies) ? s.convCurrencies : [localCurrency(), 'USD', 'EUR'];
  return [...new Set([store.currentCurrency(), base, ...extra])]
    .filter((c) => c && CURRENCIES[c] && (c === base || store.rateToBase(c) != null))
    .slice(0, 6);
}
