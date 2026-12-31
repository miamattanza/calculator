// views/cards.js — «Комиссии» (до v3.05 — «Карты»): список до пяти карт, сайтов или
// банкоматов и окно — название, валюта карты и ставки. Название в комментарии к
// расходу прибавляет к нему комиссию (расчёт — в store.js, «Комиссии»).

import * as store from '../store.js';
import { t } from '../i18n.js';
import { el, clear, sheet, field, segmented, confirmDialog, toggle, catIcon, rowCols } from '../dom.js';
import { money, locale, CURRENCIES } from '../format.js';
import { trxAmountNode } from './transactions.js';

export function renderCards(root) {
  clear(root);
  root.appendChild(el('.screen-title', { text: t('tab_cards') }));
  const list = store.cards();
  if (list.length) {
    root.appendChild(el('.setting-hint.rec-hint', { text: t('cards_d') }));
    root.appendChild(el('.settings-group', {}, list.map(cardRow)));
  } else {
    root.appendChild(el('.rec-empty', {}, [el('.rec-empty-ic.card-empty', { text: '💳' }), el('div', { text: t('cards_empty') })]));
  }
  root.appendChild(list.length < store.CARD_MAX
    ? el('button.rec-add', { type: 'button', onClick: () => openCardForm(null) }, [el('span', { text: '+ ' + t('card_add') })])
    : el('.setting-hint.rec-hint', { text: t('cards_max') }));
}

// Строка: имя, валюта и тариф; тап — окно карты, переключатель — считать ли комиссию.
function cardRow(c) {
  const sw = toggle(c.on, (on) => store.saveCard({ id: c.id, on }));
  sw.addEventListener('click', (e) => e.stopPropagation());
  return el('.nav-row.card-row' + (c.on ? '' : '.off'), { role: 'button', tabindex: '0', onClick: () => openCardForm(c) }, [
    el('.nav-icon', { text: '💳' }),
    el('.nav-label', {}, [el('div', { text: c.name }), el('.nav-sub', { text: `${c.cur} · ${ruleText(c)}` })]),
    sw,
  ]);
}

// Готовые тарифы банков — заполняют окно одним нажатием. ANOR BLACK Mastercard:
// тарифы Анорбанка для физических лиц от 24.04.2026, оплата за рубежом — до 50 $
// включительно 0,50 $, свыше — 0,5% от суммы; карта в сумах.
const PRESETS = [
  { name: 'ANOR BLACK', cur: 'UZS', tcur: 'USD', limit: 50, low: { v: 0.5, pct: false }, high: { v: 0.5, pct: true } },
];

const sym = (c) => (CURRENCIES[c] && CURRENCIES[c].symbol) || c;
// «0,5 $» или «0,5%».
const rateText = (r, cur) => (r.pct ? r.v.toLocaleString(locale(), { maximumFractionDigits: 2 }) + '%' : money(r.v, cur));
// Тариф одной строкой: «0,5 $, свыше 50 $ — 0,5%» или «3% с каждой покупки».
const ruleText = (c) => (c.high
  ? t('card_two', { a: rateText(c.low, c.tcur), lim: money(c.limit, c.tcur), b: rateText(c.high, c.tcur) })
  : t('card_each', { v: rateText(c.low, c.tcur) }));

// Примеры строками истории в текущей валюте: покупка до порога («обед, Сбер») и,
// если ставок две, — свыше него. Суммы — круглые: пятая часть порога и два порога.
export function cardExamples(card) {
  const cur = store.currentCurrency(), rate = store.rateToBase(cur) || 1, rt = store.rateToBase(card.tcur);
  const round = (v) => { const p = 10 ** Math.floor(Math.log10(v)); return Math.round(v / p) * p; };
  const cats = store.categoriesByType('expense'), name = card.name.trim() || t('card_w');
  return [[0.2, 1, t('card_ex', { card: name })], [2, 6, name]].slice(0, card.high ? 2 : 1).map(([k, i, note]) => {
    const cat = cats[i] || cats[0];
    const trx = store.putAmount({ type: 'expense', currency: cur, rate }, rt ? round(card.limit * k * rt / rate) : 1000, null, card);
    return el('.trx-row', {}, [
      cat ? catIcon(cat, 'trx-icon') : null,
      el('.trx-main', {}, [el('.trx-title', { text: cat ? store.categoryName(cat) : '—' }), el('.trx-note', { text: note })]),
      trxAmountNode(trx),
    ]);
  });
}

// Окно карты: имя, валюта карты, валюта тарифа и две ставки — до порога и свыше.
// Вторая пустая — ставка одна, на любую покупку.
export function openCardForm(existing) {
  const copy = (x) => JSON.parse(JSON.stringify(x));
  const card = existing ? copy(existing) : { name: '', cur: store.baseCurrency(), tcur: 'USD', limit: 50, low: { v: 0, pct: false }, high: null };
  const point = (1.5).toLocaleString(locale()).includes(',') ? ',' : '.';
  // Автозамена выключена: имя бывает выдуманным, и «исправлять» его нельзя.
  const nameInput = el('input.select.card-name', { type: 'text', maxlength: '30', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', placeholder: t('card_name_ph'), 'aria-label': t('card_name'), value: card.name });
  nameInput.addEventListener('input', () => { card.name = nameInput.value; update(); });
  const curSelect = (key) => {
    const node = el('select.select', { 'aria-label': t(key === 'cur' ? 'card_cur' : 'card_tcur') }, Object.keys(CURRENCIES).map((c) =>
      el('option', { value: c, selected: c === card[key] }, `${c} ${sym(c)}`)));
    node.addEventListener('change', () => { card[key] = node.value; drawRates(); });
    return node;
  };
  const cur = curSelect('cur'), tcur = curSelect('tcur');
  // Поле с числом: «0,5» и «0.5» — одно и то же; пустое — null.
  const num = (value, label, onValue, holder = '') => {
    const node = el('input.select.fee-num', { type: 'text', inputmode: 'decimal', placeholder: holder, 'aria-label': label, value: value == null ? '' : String(value).replace('.', point) });
    node.addEventListener('input', () => {
      const v = node.value.replace(/[^\d.,]/g, '');
      if (v !== node.value) node.value = v;
      fit();
      onValue(v === '' ? null : parseFloat(v.replace(',', '.')) || 0);
      update();
    });
    const fit = () => node.classList.toggle('long', node.value.length > 5);   // порог в сумах: 600 000
    fit();
    return node;
  };
  const upto = el('.fee-when'), rates = el('.fee-table'), presets = el('.fee-presets'), example = el('.trx-group'), err = el('.form-error');
  // Ставка: число и в чём оно — в валюте тарифа или в процентах.
  const rate = (key, label) => {
    const r = card[key] || { v: null, pct: true };
    return [
      num(key === 'low' ? r.v || null : r.v, label, (v) => { r.v = v || 0; card[key] = v == null && key === 'high' ? null : r; }, key === 'low' ? '0' : ''),
      segmented([{ value: false, label: sym(card.tcur) }, { value: true, label: '%' }], r.pct, (pct) => { r.pct = pct; update(); }),
    ];
  };
  // Меняется на ходу, пока вводят: первая строка («До 50 $» или «Любая покупка»),
  // примеры и отметка готового тарифа.
  function update() {
    upto.textContent = card.high ? t('card_upto', { sum: money(card.limit, card.tcur) }) : t('card_any');
    rates.classList.toggle('single', !card.high);
    err.textContent = store.rateToBase(card.tcur) && store.rateToBase(card.cur) ? '' : t('rate_unknown');
    clear(example); example.append(...cardExamples(card));
    presets.querySelectorAll('.rec-chip').forEach((b, i) => {
      const { name, ...p } = PRESETS[i];
      b.classList.toggle('on', Object.keys(p).every((k) => JSON.stringify(p[k]) === JSON.stringify(card[k])));
    });
  }
  function drawRates() {
    clear(rates);
    rates.append(
      el('.fee-row', {}, [upto, ...rate('low', t('card_fee_t'))]),
      el('.fee-row', {}, [
        el('.fee-when', {}, [
          el('span', { text: t('card_over') }),
          el('.fee-limit', {}, [num(card.limit, t('card_over'), (v) => { card.limit = v || 50; }), el('span', { text: sym(card.tcur) })]),
        ]),
        ...rate('high', `${t('card_over')} ${money(card.limit, card.tcur)}`),
      ]));
    update();
  }
  presets.append(el('span', { text: t('card_preset') }), ...PRESETS.map(({ name, ...p }) => el('button.rec-chip', {
    type: 'button', text: name, onClick: () => { Object.assign(card, copy(p)); cur.value = card.cur; tcur.value = card.tcur; drawRates(); },
  })));
  const save = async () => {
    const badName = store.cardNameError(card.name, card.id), all = [card.low, card.high].filter(Boolean);
    if (badName) { err.textContent = t('card_name_' + badName); return; }
    if (!all.some((r) => r.v > 0) || all.some((r) => r.pct && r.v > 100)) { err.textContent = t('card_err'); return; }
    modal.close();
    await store.saveCard({ ...card, name: card.name.trim().replace(/\s+/g, ' ') });
  };
  drawRates();
  const modal = sheet(t(existing ? 'card_t' : 'card_new'), el('.form.fee-form', {}, [
    el('.field', {}, [el('.field-label', { text: t('card_name') }), nameInput, el('.fee-one', { text: t('card_name_d') })]),
    presets,
    rowCols(field(t('card_cur'), cur).row, field(t('card_tcur'), tcur).row),
    el('.field', {}, [el('.field-label', { text: t('card_fee_t') }), rates, el('.fee-one', { text: t('card_one') })]),
    example, err,
    el('button.btn-primary', { type: 'button', text: t('save'), onClick: save }),
    existing ? el('button.btn-danger', {
      type: 'button', text: t('card_delete'),
      onClick: async () => {
        if (!(await confirmDialog(t('card_delete_q', { card: existing.name })))) return;
        modal.close();
        await store.removeCard(existing.id);
      },
    }) : null,
    el('.setting-hint', { text: t('card_hint') }),
  ]));
  if (!existing) setTimeout(() => nameInput.focus(), 300);
}
