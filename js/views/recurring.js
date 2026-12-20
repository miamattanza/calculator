// views/recurring.js — «Регулярные платежи»: все повторяющиеся операции
// (связь, аренда, подписки, зарплата…) с правилом повтора и следующей датой,
// итог в месяц, пауза, добавление и правка. За день до даты платёж появляется
// в истории запланированной операцией (см. store.syncSeries).

import * as store from '../store.js';
import { t } from '../i18n.js';
import { el, clear, sheet, field, segmented, toast, confirmDialog, toggle, catIcon } from '../dom.js';
import { money, formatDate, dateISO, CURRENCIES } from '../format.js';
import { recBadge, seriesRule, REC_SVG, REC_PERIODS } from './transactions.js';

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
    const sortKey = (x) => (x.paused ? '1' : '0') + (x.nextDate || '');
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
  root.appendChild(el('button.rec-add', { type: 'button', onClick: () => openSeriesForm(null) }, [
    el('span', { text: '+ ' + t('rec_add') }),
  ]));
}

function seriesRow(sr) {
  const cat = store.categoryById(sr.categoryId);
  const icon = el('.trx-icon-wrap', {}, [catIcon(cat, 'trx-icon'), recBadge()]);
  const title = (cat ? store.categoryName(cat) : '—') + (sr.note ? ' · ' + sr.note : '');
  const when = sr.paused ? t('rec_paused') : t('rec_next', { date: fmtShort(sr.nextDate) });
  const sign = sr.type === 'income' ? '+' : '−';
  return el('button.trx-row.rec-row' + (sr.paused ? '.paused' : ''), { type: 'button', onClick: () => openSeriesForm(sr) }, [
    icon,
    el('.trx-main', {}, [
      el('.trx-title', { text: title }),
      el('.trx-note', { text: seriesRule(sr) + ' · ' + when }),
    ]),
    el('.trx-amount' + (sr.type === 'income' ? '.income' : ''), { text: sign + money(Number(sr.amount) || 0, sr.currency || store.baseCurrency()) }),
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
  const body = el('.form');

  const typeSeg = segmented([
    { value: 'expense', label: t('expense') },
    { value: 'income', label: t('income') },
  ], model.type, (v) => { model.type = v; renderCats(); });

  const sym = (c) => (CURRENCIES[c] && CURRENCIES[c].symbol) || c;
  const amountInput = el('input.amount-input', { type: 'text', inputmode: 'decimal', placeholder: '0', value: model.amount || '' });
  const amountCur = el('.amount-cur', { text: sym(model.currency || base) });
  amountInput.addEventListener('input', () => {
    amountInput.value = amountInput.value.replace(/[^\d.,]/g, '').replace(',', '.');
    model.amount = amountInput.value;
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
      }, [catIcon(c), el('.cat-name', { text: store.categoryName(c) })]);
      catGrid.appendChild(chip);
    }
  }
  renderCats();

  // Повтор: Неделя / Месяц / Год + дата следующего платежа.
  const ruleText = el('.rec-sub-line');
  const renderRule = () => { ruleText.textContent = seriesRule({ period: model.period, anchor: model.nextDate }); };
  const periodChips = el('.rec-chips.always');
  const renderChips = () => {
    clear(periodChips);
    for (const [v, key] of REC_PERIODS) {
      periodChips.appendChild(el('button.rec-chip' + (v === model.period ? '.on' : ''), {
        type: 'button', text: t(key), onClick: () => { model.period = v; renderChips(); renderRule(); },
      }));
    }
  };
  renderChips();
  const dateInput = el('input.select', { type: 'date', value: model.nextDate, min: dateISO() });
  const onDate = () => { if (dateInput.value) { model.nextDate = dateInput.value; renderRule(); } };
  dateInput.addEventListener('input', onDate);
  dateInput.addEventListener('change', onDate);
  renderRule();

  const currencySelect = el('select.select', {}, Object.keys(CURRENCIES).map((code) =>
    el('option', { value: code, selected: code === (model.currency || base) }, `${code} ${CURRENCIES[code].symbol}`)));
  currencySelect.addEventListener('change', () => { model.currency = currencySelect.value; amountCur.textContent = sym(model.currency); });

  const noteInput = el('input.select', { type: 'text', placeholder: t('rec_note_ph'), value: model.note || '' });
  noteInput.addEventListener('input', () => { model.note = noteInput.value; });

  const pauseToggle = toggle(!!model.paused, (v) => { model.paused = v; });

  const error = el('.form-error');
  const saveBtn = el('button.btn-primary', { type: 'button', text: t('save') });

  body.append(
    ...(existing ? [] : [field(t('type'), typeSeg).row]),
    el('.amount-wrap', {}, [amountInput, amountCur]),
    field(t('category'), catGrid).row,
    field(t('rec_repeat'), el('div', {}, [periodChips, ruleText])).row,
    field(t('rec_next_date'), dateInput).row,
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
    const currency = model.currency || base;
    const rate = currency === base ? 1 : (store.rateToBase(currency) || 1);
    const scheduleChanged = !existing || existing.nextDate !== model.nextDate || existing.period !== model.period;
    await store.saveSeries({
      id: existing ? existing.id : undefined,
      type: model.type, categoryId: model.categoryId, amount: amt, currency, rate, note: model.note || '',
      period: model.period, nextDate: model.nextDate, paused: !!model.paused,
      ...(scheduleChanged ? { anchor: model.nextDate } : {}),
    });
    modal.close();
    if (!existing) toast(t('rec_on_toast', { date: fmtShort(model.nextDate) }));
  });

  if (!existing) setTimeout(() => amountInput.focus(), 300);
}

