// views/recurring.js — «Регулярные платежи»: все повторяющиеся операции
// (связь, аренда, подписки, зарплата…) с правилом повтора и следующей датой,
// итог в месяц, пауза, добавление и правка. За день до даты платёж появляется
// в истории запланированной операцией (см. store.syncSeries).

import * as store from '../store.js';
import { t } from '../i18n.js';
import { el, clear, sheet, field, segmented, toast, confirmDialog, toggle, catIcon } from '../dom.js';
import { money, formatDate, dateISO, CURRENCIES } from '../format.js';
import { recBadge, seriesRule, REC_SVG, REC_PERIODS, openTransactionForm, catPickerPager, cardHint, cardText } from './transactions.js';

const fmtShort = (iso) => formatDate(iso, { day: 'numeric', month: 'short' });

export function renderRecurring(root) {
  clear(root);
  root.appendChild(el('.screen-title', { text: t('tab_recurring') }));
  // Скрывать запланированные: в истории не видны платежи, до которых больше
  // суток (накануне и в день платежа — видны и мигают, как обычно).
  const hideToggle = toggle(!!store.getState().settings.hidePlanned, (v) => { store.setSetting('hidePlanned', v); });
  root.appendChild(el('.settings-group', {}, [
    el('.setting-row', {}, [el('.setting-label', { text: t('hide_planned') }), hideToggle]),
  ]));
  root.appendChild(el('.setting-hint.rec-hint', { text: t('hide_planned_hint') }));
  const list = store.seriesList();
  if (!list.length) {
    root.appendChild(el('.rec-empty', {}, [
      el('.rec-empty-ic', { html: REC_SVG.replace('width="12" height="12"', 'width="34" height="34"') }),
      el('div', { text: t('rec_empty') }),
    ]));
  } else {
    root.appendChild(el('.setting-hint.rec-hint', { text: t('rec_hint_list') }));
    const sortKey = (x) => (store.seriesEnded(x) ? '2' : x.paused ? '1' : '0') + (x.nextDate || '');
    for (const type of ['expense', 'income']) {
      const items = list.filter((x) => x.type === type).sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
      if (!items.length) continue;
      root.appendChild(el('.group-caption', { text: t(type === 'income' ? 'income' : 'expense') }));
      const group = el('.trx-group.rec-list');
      for (const sr of items) group.appendChild(seriesRow(sr));
      root.appendChild(group);
      const base = store.baseCurrency();
      root.appendChild(el('.rec-total', {}, [
        el('span', { text: t(type === 'income' ? 'rec_total_inc' : 'rec_total_exp') }),
        el('span', { class: type === 'income' ? 'income' : '', text: (type === 'income' ? '+' : '−') + money(Math.round(store.seriesMonthly(type)), base) }),
      ]));
    }
  }
  // Разовые запланированные (операции на будущую дату без повтора).
  const once = store.oneOffPlanned();
  if (once.length) {
    root.appendChild(el('.group-caption', { text: t('planned_once') }));
    const g = el('.trx-group.rec-list');
    for (const x of once) g.appendChild(oneOffRow(x));
    root.appendChild(g);
  }
  root.appendChild(el('button.rec-add', { type: 'button', onClick: () => openSeriesForm(null) }, [
    el('span', { text: '+ ' + t('rec_add') }),
  ]));
}

// Глаз: открыт — платёж виден в истории заранее; зачёркнут — скрыт до
// накануне / дня платежа. Тап — переключить (при включённой галочке
// «Скрывать запланированные» открытый глаз = исключение из неё).
const EYE_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1"/><path d="M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M3 3l18 18"/></svg>';
function eyeBtn(hidden, onToggle) {
  return el('button.rec-eye' + (hidden ? '.off' : ''), {
    type: 'button', html: hidden ? EYE_OFF_SVG : EYE_SVG,
    'aria-label': hidden ? t('rec_show_btn') : t('hide_planned_btn'), 'aria-pressed': String(hidden),
    onClick: (e) => { e.stopPropagation(); onToggle(!hidden); },
  });
}

// Сумма в строке; с комиссией карты — ниже мелко «500 ₽ + 6 150 сум».
function amountCell(type, x) {
  const fee = cardText(x);
  return el('.trx-amount' + (type === 'income' ? '.income' : ''), {}, [
    el('div', { text: (type === 'income' ? '+' : '−') + money(Number(x.amount) || 0, x.currency) }),
    fee ? el('.trx-amount-orig', { text: fee }) : null,
  ]);
}

function seriesRow(sr) {
  const cat = store.categoryById(sr.categoryId);
  const icon = el('.trx-icon-wrap', {}, [catIcon(cat, 'trx-icon'), recBadge()]);
  const title = (cat ? store.categoryName(cat) : '—') + (sr.note ? ' · ' + sr.note : '');
  const ended = store.seriesEnded(sr);
  const hidden = !sr.paused && !ended && store.seriesHidden(sr);
  const rem = store.seriesRemaining(sr);
  // Ближайший платёж: ждущий подтверждения (если есть) или следующая дата.
  const pend = store.seriesPending(sr.id).map((x) => x.date).sort();
  const nextD = pend.length ? pend[0] : sr.nextDate;
  const when = ended ? t('rec_done')
    : sr.paused ? t('rec_paused')
      : t('rec_next', { date: fmtShort(nextD) }) + (rem != null ? ' · ' + t('rec_left', { n: rem }) : '') + (hidden ? ' · ' + t('rec_hidden') : '');
  return el('.trx-row.rec-row' + (sr.paused || ended ? '.paused' : ''), { role: 'button', tabindex: '0', onClick: () => openSeriesForm(sr) }, [
    icon,
    el('.trx-main', {}, [
      el('.trx-title', { text: title }),
      el('.trx-note', { text: seriesRule(sr) + ' · ' + when }),
    ]),
    amountCell(sr.type, store.seriesSum(sr)),
    sr.paused || ended ? null : eyeBtn(hidden, (h) => store.setSeriesHidden(sr.id, h)),
  ]);
}

// Разовая запланированная операция (не регулярная): тап — редактор операции.
function oneOffRow(x) {
  const cat = store.categoryById(x.categoryId);
  const title = (cat ? store.categoryName(cat) : '—') + (x.note ? ' · ' + x.note : '');
  const future = x.date > dateISO();
  const hidden = future && store.plannedHiddenRule(x);
  return el('.trx-row.rec-row', { role: 'button', tabindex: '0', onClick: () => openTransactionForm(x) }, [
    el('.trx-icon-wrap', {}, [catIcon(cat, 'trx-icon')]),
    el('.trx-main', {}, [
      el('.trx-title', { text: title }),
      el('.trx-note', { text: formatDate(x.date, { day: 'numeric', month: 'long' }) + (hidden ? ' · ' + t('rec_hidden') : '') }),
    ]),
    amountCell(x.type, x),
    future ? eyeBtn(hidden, (h) => store.setPlannedHidden(x.id, h)) : null,
  ]);
}

// Форма регулярного платежа: новый (с выбором типа) или правка существующего.
export function openSeriesForm(existing) {
  const base = store.baseCurrency();
  const cur0 = store.currentCurrency();
  const model = existing ? { ...existing } : {
    type: 'expense', amount: '', currency: cur0, categoryId: null, note: '',
    period: 'month', nextDate: dateISO(), paused: false,
  };
  // Комиссия карты — строкой под суммой, как в форме операции.
  const hint = cardHint(() => {
    const currency = model.currency || base;
    return { type: model.type, amount: parseFloat(model.amount) || 0, currency, rate: store.rateToBase(currency) || 1, note: model.note };
  });
  const body = el('.form');

  const typeSeg = segmented([
    { value: 'expense', label: t('expense') },
    { value: 'income', label: t('income') },
  ], model.type, (v) => {
    model.type = v;
    if (model.categoryId && !store.categoriesByType(v).some((c) => c.id === model.categoryId)) model.categoryId = null;
    picker.setType(v);
    hint.render();
  });

  const sym = (c) => (CURRENCIES[c] && CURRENCIES[c].symbol) || c;
  const amountInput = el('input.amount-input', { type: 'text', inputmode: 'decimal', placeholder: '0', value: model.amount || '' });
  const amountCur = el('.amount-cur', { text: sym(model.currency || base) });
  amountInput.addEventListener('input', () => {
    amountInput.value = amountInput.value.replace(/[^\d.,]/g, '').replace(',', '.');
    model.amount = amountInput.value;
    hint.render();
  });

  // Категории — карусель по 8, как на главном, с «+» в свободных ячейках.
  const picker = catPickerPager({ type: model.type, selectedId: model.categoryId, onSelect: (id) => { model.categoryId = id; } });

  // Повтор: Неделя / Месяц / Год + дата следующего платежа.
  const ruleText = el('.rec-sub-line');
  const renderRule = () => { ruleText.textContent = seriesRule({ period: model.period, anchor: model.nextDate }); };
  const periodChips = el('.rec-chips.always');
  const renderChips = () => {
    clear(periodChips);
    for (const [v, key] of REC_PERIODS) {
      periodChips.appendChild(el('button.rec-chip' + (v === model.period ? '.on' : ''), {
        type: 'button', text: t(key), onClick: () => { model.period = v; renderChips(); renderRule(); renderCount(); },
      }));
    }
  };
  renderChips();
  const dateInput = el('input.select', { type: 'date', value: model.nextDate, min: dateISO() });
  const onDate = () => { if (dateInput.value) { model.nextDate = dateInput.value; renderRule(); renderCount(); } };
  dateInput.addEventListener('input', onDate);
  dateInput.addEventListener('change', onDate);

  // Количество платежей: ∞ (по умолчанию) или число — «− 12 +». У уже
  // действующего платежа показываем, сколько осталось (вместе с ждущими
  // подтверждения). Под ним — дата последнего платежа.
  const DEF_COUNT = { day: 30, week: 4, month: 12, year: 3 };
  model.remaining = existing ? store.seriesRemaining(existing) : null;
  const countInf = el('button.rec-chip.rec-inf', { type: 'button', text: '∞', 'aria-label': t('rec_unlimited') });
  const countInput = el('input.rec-count-num', { type: 'text', inputmode: 'numeric', 'aria-label': t('rec_count') });
  const stepBtn = (d, txt) => el('button.rec-step', { type: 'button', text: txt, 'aria-label': txt, onClick: () => {
    const n = model.remaining == null ? (d > 0 ? DEF_COUNT[model.period] || 12 : 1) : Math.max(1, model.remaining + d);
    model.remaining = Math.min(999, n); renderCount();
  } });
  const minusBtn = stepBtn(-1, '−');
  const plusBtn = stepBtn(1, '+');
  const stepper = el('.rec-stepper', {}, [minusBtn, countInput, plusBtn]);
  const countLine = el('.rec-sub-line');
  countInf.addEventListener('click', () => { model.remaining = null; renderCount(); });
  countInput.addEventListener('focus', () => { if (model.remaining == null) { model.remaining = DEF_COUNT[model.period] || 12; renderCount(); } countInput.select(); });
  countInput.addEventListener('input', () => {
    const v = countInput.value.replace(/\D/g, '').slice(0, 3);
    countInput.value = v;
    if (v) { model.remaining = Math.max(0, parseInt(v, 10)); renderCount(true); }
  });
  countInput.addEventListener('blur', () => { if (!countInput.value) { model.remaining = null; } renderCount(); });
  function renderCount(typing) {
    const inf = model.remaining == null;
    countInf.classList.toggle('on', inf);
    stepper.classList.toggle('on', !inf);
    if (!typing) countInput.value = inf ? '' : String(model.remaining);
    countInput.placeholder = inf ? String(DEF_COUNT[model.period] || 12) : '';
    if (inf) { countLine.textContent = t('rec_unlimited'); return; }
    if (!model.remaining) { countLine.textContent = t('rec_done'); return; }
    let d = model.nextDate;
    // Ждущие подтверждения идут первыми — последний платёж считаем от них.
    const pend = existing ? store.seriesPending(existing.id).length : 0;
    const keepPend = existing && existing.nextDate === model.nextDate && existing.period === model.period;
    const ahead = keepPend ? Math.max(0, model.remaining - pend) : model.remaining;
    if (keepPend && !ahead) { const p = store.seriesPending(existing.id).map((x) => x.date).sort(); d = p[p.length - 1] || d; }
    else for (let i = 1; i < ahead; i++) d = store.stepSeriesDate(d, model.period, keepPend ? existing.anchor : model.nextDate);
    countLine.textContent = t('rec_last', { date: formatDate(d, { day: 'numeric', month: 'long', year: 'numeric' }) });
  }
  renderRule();
  renderCount();

  const currencySelect = el('select.select', {}, Object.keys(CURRENCIES).map((code) =>
    el('option', { value: code, selected: code === (model.currency || base) }, `${code} ${CURRENCIES[code].symbol}`)));
  currencySelect.addEventListener('change', () => { model.currency = currencySelect.value; amountCur.textContent = sym(model.currency); hint.render(); });

  const noteInput = el('input.select', { type: 'text', placeholder: t('rec_note_ph'), value: model.note || '' });
  noteInput.addEventListener('input', () => { model.note = noteInput.value; hint.render(); });

  const pauseToggle = toggle(!!model.paused, (v) => { model.paused = v; });

  const error = el('.form-error');
  const saveBtn = el('button.btn-primary', { type: 'button', text: t('save') });

  body.append(
    ...(existing ? [] : [field(t('type'), typeSeg).row]),
    el('.amount-wrap', {}, [amountInput, amountCur, hint.node]),
    field(t('category'), picker.el).row,
    field(t('rec_repeat'), el('div', {}, [periodChips, ruleText])).row,
    field(t('rec_next_date'), dateInput).row,
    field(existing ? t('rec_count_left') : t('rec_count'), el('div', {}, [el('.rec-count', {}, [countInf, stepper]), countLine])).row,
    field(t('note'), noteInput).row,
    field(t('currency'), currencySelect).row,
    ...(existing ? [el('.setting-row.rec-pause-row', {}, [el('.setting-label', { text: t('rec_pause') }), pauseToggle])] : []),
    error, saveBtn,
  );

  if (existing) {
    body.appendChild(el('button.btn-danger', {
      type: 'button', text: t('rec_delete'),
      onClick: async () => {
        const cat = store.categoryById(existing.categoryId);
        if (!(await confirmDialog(t('rec_delete_q', { what: cat ? store.categoryName(cat) : '—' })))) return;
        await store.removeSeries(existing.id);
        modal.close();
      },
    }));
  }

  const modal = sheet(existing ? t('rec_edit') : t('rec_new'), body);

  saveBtn.addEventListener('click', async () => {
    const amt = parseFloat(model.amount);
    if (!amt || amt <= 0) { error.textContent = t('invalid_amount'); return; }
    if (!model.categoryId) { error.textContent = t('required'); return; }
    if (!model.nextDate) { error.textContent = t('required'); return; }
    if (!existing && model.remaining === 0) { error.textContent = t('rec_count_err'); return; }
    const currency = model.currency || base;
    const rate = currency === base ? 1 : (store.rateToBase(currency) || 1);
    const scheduleChanged = !existing || existing.nextDate !== model.nextDate || existing.period !== model.period;
    await store.saveSeries({
      id: existing ? existing.id : undefined,
      type: model.type, categoryId: model.categoryId, amount: amt, currency, rate, note: model.note || '',
      period: model.period, nextDate: model.nextDate, paused: !!model.paused,
      remaining: model.remaining == null ? null : model.remaining,
      ...(scheduleChanged ? { anchor: model.nextDate } : {}),
    });
    modal.close();
    if (!existing) toast(t('rec_on_toast', { date: fmtShort(model.nextDate) }));
  });

  if (!existing) setTimeout(() => amountInput.focus(), 300);
}

