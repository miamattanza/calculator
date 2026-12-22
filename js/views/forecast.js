// views/forecast.js — прогноз остатка к выбранной дате.
// Основной метод: текущий баланс + плановые платежи до целевой даты.
// Дополнительно: оценка по средним тратам за 30 дней.

import * as store from '../store.js';
import { t, getLang } from '../i18n.js';
import { el, clear, sheet, field, segmented, toast, confirmDialog, catIcon } from '../dom.js';
import { money, formatDate, dateISO, addDays, CURRENCIES } from '../format.js';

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
    renderPlannedList(root, base);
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
  renderPlannedList(root, base);
}

// Список плановых платежей (показывается и до готовности прогноза — это данные
// пользователя, а не прогнозные суммы).
function renderPlannedList(root, base) {
  const header = el('.list-header', {}, [
    el('.list-header-title', { text: t('planned_payments') }),
    el('button.list-add', { type: 'button', text: '+', onClick: () => openPlannedForm(null, root) }),
  ]);
  root.appendChild(header);

  const planned = store.getState().planned;
  if (!planned.length) {
    root.appendChild(el('.empty-inline', { text: t('no_planned') }));
  } else {
    const list = el('.trx-group');
    const recLabel = {
      once: t('rec_once'), daily: t('rec_daily'), weekly: t('rec_weekly'),
      monthly: t('rec_monthly'), yearly: t('rec_yearly'),
    };
    for (const p of [...planned].sort((a, b) => (a.startDate < b.startDate ? -1 : 1))) {
      const cat = store.categoryById(p.categoryId);
      list.appendChild(el('.trx-row', { onClick: () => openPlannedForm(p, root) }, [
        cat ? catIcon(cat, 'trx-icon')
            : el('.trx-icon', { style: { '--chip': '#818995' }, text: (p.type === 'income' ? '💰' : '🧾') }),
        el('.trx-main', {}, [
          el('.trx-title', { text: p.note || (cat ? store.categoryName(cat) : (p.type === 'income' ? t('income') : t('expense'))) }),
          el('.trx-note', { text: `${recLabel[p.recurrence]} · ${t('start_date')}: ${formatDate(p.startDate, { day: 'numeric', month: 'short' })}` }),
        ]),
        el('.trx-amount', {}, [
          el('.trx-amount-main', { class: p.type, text: (p.type === 'income' ? '+' : '−') + money(store.baseAmount(p), base) }),
        ]),
      ]));
    }
    root.appendChild(list);
  }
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

// ---- Форма планового платежа ----

function openPlannedForm(existing, root) {
  const base = store.baseCurrency();
  const model = existing ? { ...existing } : {
    type: 'expense', amount: '', currency: base, rate: 1, categoryId: null,
    note: '', recurrence: 'monthly', startDate: dateISO(), endDate: null,
  };
  const body = el('.form');

  const typeSeg = segmented([
    { value: 'expense', label: t('expense') },
    { value: 'income', label: t('income') },
  ], model.type, (v) => { model.type = v; renderCats(); });

  const amountInput = el('input.amount-input', { type: 'text', inputmode: 'decimal', placeholder: '0', value: model.amount || '' });
  amountInput.addEventListener('input', () => {
    amountInput.value = amountInput.value.replace(/[^\d.,]/g, '').replace(',', '.');
    model.amount = amountInput.value;
  });

  const currencySelect = el('select.select', {}, Object.keys(CURRENCIES).map((code) =>
    el('option', { value: code, selected: code === model.currency }, `${code} ${CURRENCIES[code].symbol}`)));
  const rateField = field(t('rate_to_base', { base }), el('input.select', { type: 'text', inputmode: 'decimal', value: model.rate }));
  rateField.input.addEventListener('input', () => {
    rateField.input.value = rateField.input.value.replace(/[^\d.,]/g, '').replace(',', '.');
    model.rate = rateField.input.value;
  });
  const syncRate = () => { rateField.row.style.display = model.currency === base ? 'none' : ''; };
  currencySelect.addEventListener('change', () => {
    model.currency = currencySelect.value;
    if (model.currency === base) { model.rate = 1; rateField.input.value = 1; }
    syncRate();
  });

  const catGrid = el('.cat-grid');
  function renderCats() {
    clear(catGrid);
    const cats = store.categoriesByType(model.type);
    if (model.categoryId && !cats.some((c) => c.id === model.categoryId)) model.categoryId = null;
    for (const c of cats) {
      const chip = el('button.cat-chip', {
        type: 'button', class: c.id === model.categoryId ? 'active' : '', style: { '--chip': c.color },
        onClick: () => {
          model.categoryId = c.id;
          catGrid.querySelectorAll('.cat-chip').forEach((x) => x.classList.remove('active'));
          chip.classList.add('active');
        },
      }, [el('.cat-emoji', { text: c.icon }), el('.cat-name', { text: store.categoryName(c) })]);
      catGrid.appendChild(chip);
    }
  }
  renderCats();

  const recSelect = el('select.select', {}, [
    ['once', t('rec_once')], ['daily', t('rec_daily')], ['weekly', t('rec_weekly')],
    ['monthly', t('rec_monthly')], ['yearly', t('rec_yearly')],
  ].map(([v, l]) => el('option', { value: v, selected: v === model.recurrence }, l)));
  recSelect.addEventListener('change', () => { model.recurrence = recSelect.value; });

  const startInput = el('input.select', { type: 'date', value: model.startDate });
  startInput.addEventListener('change', () => { model.startDate = startInput.value; });

  const endInput = el('input.select', { type: 'date', value: model.endDate || '' });
  endInput.addEventListener('change', () => { model.endDate = endInput.value || null; });

  const noteInput = el('input.select', { type: 'text', placeholder: t('note_ph'), value: model.note });
  noteInput.addEventListener('input', () => { model.note = noteInput.value; });

  const error = el('.form-error');
  const saveBtn = el('button.btn-primary', { type: 'button', text: t('save') });

  body.append(
    field(t('type'), typeSeg).row,
    el('.amount-wrap', {}, [amountInput, el('.amount-cur', { text: CURRENCIES[base].symbol })]),
    field(t('category'), catGrid).row,
    field(t('currency'), currencySelect).row,
    rateField.row,
    field(t('recurrence'), recSelect).row,
    field(t('start_date'), startInput).row,
    field(t('end_date'), endInput).row,
    field(t('note'), noteInput).row,
    error, saveBtn,
  );

  if (existing) {
    body.appendChild(el('button.btn-danger', {
      type: 'button', text: t('delete'),
      onClick: async () => {
        if (await confirmDialog(t('confirm_delete'))) {
          await store.deletePlanned(existing.id); modal.close(); toast(t('delete'));
        }
      },
    }));
  }

  syncRate();
  const modal = sheet(existing ? t('add_planned') : t('add_planned'), body);

  saveBtn.addEventListener('click', async () => {
    const amt = parseFloat(model.amount);
    if (!amt || amt <= 0) { error.textContent = t('invalid_amount'); return; }
    await store.savePlanned({
      id: existing ? existing.id : undefined,
      type: model.type, amount: amt, currency: model.currency, rate: parseFloat(model.rate) || 1,
      categoryId: model.categoryId, note: model.note, recurrence: model.recurrence,
      startDate: model.startDate, endDate: model.endDate,
    });
    modal.close();
  });
}
