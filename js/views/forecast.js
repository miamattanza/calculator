// views/forecast.js — прогноз остатка к выбранной дате.
// Основной метод: текущий баланс + регулярные и запланированные платежи до целевой даты.
// Дополнительно: оценка по средним тратам за 30 дней.

import * as store from '../store.js';
import { t, getLang } from '../i18n.js';
import { el, clear, field } from '../dom.js';
import { money, formatDate, dateISO, addDays } from '../format.js';

// целевая дата по умолчанию — конец текущего месяца
let targetDate = defaultTarget();
function defaultTarget() {
  const d = new Date();
  return dateISO(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}

export function renderForecast(root) {
  clear(root);
  const base = store.baseCurrency();
  root.appendChild(el('.screen-title', { text: t('forecast_title') }));

  // Выбор целевой даты + быстрые пресеты
  const dateInput = el('input.select', { type: 'date', value: targetDate, min: dateISO() });
  dateInput.addEventListener('change', () => { targetDate = dateInput.value; renderForecast(root); });

  const presets = el('.preset-row', {}, [
    presetBtn('+7', () => addDays(dateISO(), 7), root),
    presetBtn('+30', () => addDays(dateISO(), 30), root),
    presetBtn(t('period_month'), () => defaultTarget(), root),
    presetBtn('+90', () => addDays(dateISO(), 90), root),
  ]);

  // Прогноз только при наличии тренда (≥30 дней, доход и расходы). Пока его нет —
  // вместо сумм показываем понятный экран ожидания с обратным отсчётом.
  const rd = store.forecastReadiness();
  if (!rd.ready) {
    root.appendChild(forecastWaitCard(rd));
    return;
  }

  const card = el('.card', {}, [
    field(t('target_date'), dateInput).row,
    presets,
  ]);
  root.appendChild(card);

  const f = store.forecast(targetDate);

  // Главная цифра — прогнозируемый остаток
  const hero = el('.forecast-hero', { class: f.projected < 0 ? 'negative' : '' }, [
    el('.forecast-hero-label', { text: t('projected_balance') }),
    el('.forecast-hero-value', { text: money(f.projected, base) }),
    el('.forecast-hero-sub', { text: formatDate(targetDate) + ' · +' + f.daysAhead + (t('app_name') ? ' дн.' : '') }),
  ]);
  root.appendChild(hero);

  if (!f.enoughData) {
    root.appendChild(el('.data-note', { text: t('not_enough_data') }));
  }

  // Расшифровка: текущий баланс + плановые + тренд.
  const breakdown = el('.card', {}, [
    lineRow(t('current_balance'), money(f.balance, base)),
    lineRow(t('planned_in'), '+' + money(f.plannedIn, base), 'income'),
    lineRow(t('planned_out'), '−' + money(f.plannedOut, base), 'expense'),
    lineRow(t('trend'), (f.trendDelta >= 0 ? '+' : '−') + money(Math.abs(f.trendDelta), base), f.trendDelta >= 0 ? 'income' : 'expense'),
  ]);
  root.appendChild(breakdown);
}

// Склонение «день/дня/дней» (рус.): 1, 21 → день; 2–4, 22–24 → дня; иначе дней.
export function daysWord(n) {
  if (getLang() === 'ru') {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return 'день';
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'дня';
    return 'дней';
  }
  return n === 1 ? t('day_one') : t('day_many');
}

// Экран ожидания прогноза: кольцо «день N из 30», крупное «осталось N дней» и
// объяснение, зачем ждать. Без первой записи — без счётчика. После 30 дней,
// если не хватает дохода или расходов, — объяснение, чего не хватает.
// p — префикс текстов: 'fc' (прогноз) или 'pl' (планирование). Счётчик и
// условия готовности общие — store.forecastReadiness().
export function forecastWaitCard(rd, p = 'fc') {
  const card = el('.card.fc-wait');
  card.appendChild(el('.fc-wait-title', { text: t(p + '_wait_title') }));
  if (rd.first && rd.left > 0) {
    const R = 52, C = 2 * Math.PI * R;
    const frac = Math.min(1, rd.passed / store.FORECAST_DAYS);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 120 120');
    svg.setAttribute('class', 'fc-ring');
    svg.innerHTML =
      `<circle cx="60" cy="60" r="${R}" class="fc-ring-bg"/>` +
      `<circle cx="60" cy="60" r="${R}" class="fc-ring-fg" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - frac)}" transform="rotate(-90 60 60)"/>`;
    card.appendChild(el('.fc-ring-wrap', {}, [
      svg,
      el('.fc-ring-center', {}, [
        el('.fc-left-num', { text: String(rd.left) }),
        el('.fc-left-word', { text: daysWord(rd.left) + ' ' + t('fc_left_label') }),
      ]),
    ]));
    card.appendChild(el('.fc-day-of', { text: t('fc_day_of', { n: rd.passed }) }));
    card.appendChild(el('.fc-msg', { text: t(p + '_msg') }));
    if (!rd.hasIncome) card.appendChild(el('.fc-hint', { text: t(p + '_hint_income') }));
    card.appendChild(el('.fc-hint', { text: t('fc_backdate') }));
  } else if (!rd.first) {
    card.appendChild(el('.fc-msg', { text: t(p + '_msg') }));
    card.appendChild(el('.fc-hint', { text: t('fc_no_records') }));
  } else {
    // 30 дней прошло, но не хватает данных.
    const key = !rd.hasIncome && !rd.hasExpense ? '_need_both' : !rd.hasIncome ? '_need_income' : '_need_expense';
    card.appendChild(el('.fc-hint.strong', { text: t(p + key) }));
    card.appendChild(el('.fc-msg', { text: t(p + '_msg') }));
  }
  return card;
}

function presetBtn(label, compute, root) {
  return el('button.preset', {
    type: 'button', text: label,
    onClick: () => { targetDate = compute(); renderForecast(root); },
  });
}

function lineRow(label, value, cls) {
  return el('.line-row', {}, [
    el('.line-label', { text: label }),
    el('.line-value', { class: cls || '', text: value }),
  ]);
}

