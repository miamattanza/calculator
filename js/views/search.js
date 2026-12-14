// views/search.js — поиск по истории операций с фильтрами:
// текст (заметка/категория), категория, диапазон дат, диапазон сумм.

import * as store from '../store.js';
import { t } from '../i18n.js';
import { el, clear, sheet, field, rowCols, catIcon, toggle } from '../dom.js';
import { money, signedMoney, CURRENCIES, dateISO, daysBetween } from '../format.js';
import { daysWord } from './forecast.js';
import { openTransactionForm, wrapSwipeRow, dayHeader, dayTotals, trxAmountNode, pendingNode, pendingClass } from './transactions.js';

export function openSearch(initial = {}) {
  const base = store.baseCurrency();
  const f = {
    query: '', categoryId: initial.categoryId || '', currency: '',
    dateFrom: initial.dateFrom || '', dateTo: initial.dateTo || '', amountMin: '', amountMax: '',
    type: initial.type || '',
  };

  // Строка поиска: слева — живой текстовый поиск, справа — квадратная кнопка
  // «Фильтр», которая раскрывает дополнительные фильтры (не покидая экран).
  const queryInput = el('input.hist-search', { type: 'search', placeholder: t('search_hint') });
  const filterBtn = el('button.filter-btn', { type: 'button', 'aria-label': t('filters') }, [filterIcon()]);
  const searchRow = el('.search-row', {}, [queryInput, filterBtn]);

  // Категория: не системный список (он умеет только текст/эмодзи), а кнопка с
  // настоящей иконкой категории; тап открывает сетку категорий с их иконками.
  const cats = initial.type ? store.categoriesByType(initial.type) : store.getState().categories;
  const catBtnIcon = el('span.cat-pick-icon');
  const catBtnName = el('span.cat-pick-name');
  const catSelect = el('button.select.cat-pick', { type: 'button' },
    [catBtnIcon, catBtnName, el('span.cat-pick-caret', { 'aria-hidden': 'true', text: '▾' })]);
  const allIcon = () => el('.cat-pick-tile.cat-pick-all', { 'aria-hidden': 'true', html:
    '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/></svg>' });
  const renderCatBtn = () => {
    const c = f.categoryId ? store.categoryById(f.categoryId) : null;
    clear(catBtnIcon);
    catBtnIcon.appendChild(c ? catIcon(c, 'cat-pick-tile') : allIcon());
    catBtnName.textContent = c ? store.categoryName(c) : t('all_categories');
  };
  catSelect.addEventListener('click', () => {
    const grid = el('.cat-grid');
    const pick = (id) => { f.categoryId = id; renderCatBtn(); run(); modal.close(); };
    grid.appendChild(el('button.cat-chip', { type: 'button', class: !f.categoryId ? 'active' : '', onClick: () => pick('') },
      [el('.cat-emoji.cat-pick-all-big', { html: allIcon().innerHTML }), el('.cat-name', { text: t('all_categories') })]));
    for (const c of cats) {
      grid.appendChild(el('button.cat-chip', {
        type: 'button', class: c.id === f.categoryId ? 'active' : '', style: { '--chip': c.color },
        onClick: () => pick(c.id),
      }, [catIcon(c), el('.cat-name', { text: store.categoryName(c) })]));
    }
    const modal = sheet(t('category'), el('.form', {}, [grid]));
  });
  renderCatBtn();
  // Фильтр по валюте — только среди валют, реально встречавшихся в операциях.
  const usedCur = store.usedCurrencies();
  const currencySelect = usedCur.length > 1
    ? el('select.select', {}, [
        el('option', { value: '' }, t('all_currencies')),
        ...usedCur.map((c) => el('option', { value: c }, `${c} · ${(CURRENCIES[c] && CURRENCIES[c].symbol) || c}`)),
      ])
    : null;
  const dateFrom = el('input.select', { type: 'date', value: f.dateFrom });
  const dateTo = el('input.select', { type: 'date', value: f.dateTo });
  const amtMin = el('input.select', { type: 'number', inputmode: 'decimal', placeholder: '0' });
  const amtMax = el('input.select', { type: 'number', inputmode: 'decimal', placeholder: '∞' });

  const bind = (node, key, evt = 'input') =>
    node.addEventListener(evt, () => { f[key] = node.value; run(); });
  bind(queryInput, 'query');
  if (currencySelect) bind(currencySelect, 'currency', 'change');
  bind(dateFrom, 'dateFrom', 'change');
  bind(dateTo, 'dateTo', 'change');
  bind(amtMin, 'amountMin');
  bind(amtMax, 'amountMax');

  const resetBtn = el('button.btn-danger', {
    type: 'button', text: t('reset_filters'),
    onClick: () => {
      Object.keys(f).forEach((k) => { f[k] = ''; });
      f.type = initial.type || '';
      f.noFav = false; favToggle.querySelector('input').checked = false;
      renderCatBtn(); if (currencySelect) currencySelect.value = '';
      dateFrom.value = ''; dateTo.value = ''; amtMin.value = ''; amtMax.value = '';
      run();
    },
  });

  // Категория + валюта — в одну строку. Дата и Сумма — каждая отдельным блоком
  // («кубиком») с заголовком, внутри одна строка: «от» слева, «до» справа.
  const catCurRow = currencySelect
    ? rowCols(field(t('category'), catSelect).row, field(t('currency'), currencySelect).row)
    : field(t('category'), catSelect).row;
  const rangeGroup = (title, iconSvg, fromNode, toNode) => el('.filter-group', {}, [
    el('.filter-group-title', {}, [el('span.filter-group-icon', { 'aria-hidden': 'true', html: iconSvg }), el('span', { text: title })]),
    el('.filter-range', {}, [
      el('label.range-side', {}, [el('span.range-lbl', { text: t('from') }), fromNode]),
      el('label.range-side', {}, [el('span.range-lbl', { text: t('to') }), toNode]),
    ]),
  ]);
  const dateCol = rangeGroup(t('date'),
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
    dateFrom, dateTo);
  const amtCol = rangeGroup(t('amount'),
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="12" rx="3"/><circle cx="12" cy="12" r="2.6"/></svg>',
    amtMin, amtMax);

  // «Не учитывать избранное» — операции со звёздочкой (двойной тап по строке)
  // не попадают в результаты и в сумму «Найдено».
  const favToggle = toggle(false, (v) => { f.noFav = v; run(); });
  const favRow = el('.filter-group.filter-fav', {}, [
    el('.filter-group-title', {}, [
      el('span.filter-group-icon.fav', { 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24"><defs><linearGradient id="favStarF" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE27A"/><stop offset="1" stop-color="#FFB300"/></linearGradient></defs><path d="M12.00 1.90 L14.47 9.50 L22.46 9.50 L16.00 14.20 L18.47 21.80 L12.00 17.10 L5.53 21.80 L8.00 14.20 L1.54 9.50 L9.53 9.50Z" fill="url(#favStarF)" stroke="#D08A00" stroke-width="1" stroke-linejoin="round"/></svg>' }),
      el('span.filter-fav-text', {}, [
        el('span', { text: t('fav_exclude') }),
        el('span.filter-fav-hint', { text: t('fav_hint') }),
      ]),
      favToggle,
    ]),
  ]);

  // Панель фильтров — скрыта по умолчанию, раскрывается кнопкой «Фильтр».
  const filterPanel = el('.filter-panel', {}, [
    catCurRow,
    dateCol,
    amtCol,
    favRow,
    resetBtn,
  ]);
  let filtersOpen = false;
  filterBtn.addEventListener('click', () => {
    filtersOpen = !filtersOpen;
    filterPanel.classList.toggle('open', filtersOpen);
    filterBtn.classList.toggle('active', filtersOpen);
  });

  const summary = el('.search-summary');
  const results = el('.search-results');

  const body = el('.form', {}, [
    searchRow,
    filterPanel,
    summary,
    results,
  ]);

  function run() {
    const list = store.searchTransactions(f);
    // Запланированные (ещё не подтверждённые) операции видны в списке, но в
    // итог и среднее за день не входят — как и в балансе.
    const net = list.reduce((s, trx) => s + (trx.pending ? 0 : store.baseAmount(trx) * (trx.type === 'income' ? 1 : -1)), 0);
    // Итог без копеек; ниже — в среднем за день: сумма найденного / дни
    // использования приложения (с первой записи по сегодня; если задан период
    // в фильтре — по нему, но не раньше первой записи и не позже сегодня).
    const today = dateISO();
    const own = store.getState().transactions.filter((x) => !x.sample);
    const firstUse = own.length ? own.reduce((m, x) => (x.date < m ? x.date : m), today) : today;
    let from = f.dateFrom && f.dateFrom > firstUse ? f.dateFrom : firstUse;
    let to = f.dateTo && f.dateTo < today ? f.dateTo : today;
    if (to < from) to = from;
    const days = Math.max(1, daysBetween(from, to) + 1);
    const avg = net / days;
    const avgTxt = Math.abs(avg) > 0 && Math.abs(avg) < 1 ? signedMoney(Math.round(avg * 100) / 100, base) : signedMoney(Math.round(avg), base);
    clear(summary);
    summary.append(
      // Открыто из аналитики — какой период показан (пока даты в фильтре не меняли).
      initial.period && f.dateFrom === initial.dateFrom && f.dateTo === initial.dateTo
        ? el('.search-summary-period', { text: initial.period }) : null,
      el('.search-summary-main', { text: t('found_sum', { n: list.length, sum: signedMoney(Math.round(net), base) }) }),
      list.length ? el('.search-summary-avg', {}, [
        el('span', { text: t('avg_per_day', { sum: avgTxt }) }),
        el('span.search-summary-days', { text: ' (' + t('avg_days', { n: days, d: daysWord(days) }) + ')' }),
      ]) : null,
    );
    // Отметка на кнопке, если задан хотя бы один дополнительный фильтр.
    const adv = !!(f.categoryId || f.dateFrom || f.dateTo || f.amountMin || f.amountMax || f.noFav);
    filterBtn.classList.toggle('has-filters', adv);
    clear(results);
    if (!list.length) {
      results.appendChild(el('.empty-inline', { text: t('nothing_found') }));
      return;
    }
    // Группировка по дням: заголовок дня (сегодня / вчера / «25 июля 2026»)
    // + карточка-группа. Соседние дни чуть отличаются оттенком.
    let last = null, group = null, alt = false;
    const totals = dayTotals(list);
    for (const trx of list) {
      if (trx.date !== last) {
        results.appendChild(dayHeader(trx.date, totals.get(trx.date), base));
        last = trx.date; alt = !alt;
        group = el('.trx-group' + (alt ? '.alt' : ''));
        results.appendChild(group);
      }
      group.appendChild(row(trx));
    }
  }

  function row(trx) {
    const cat = store.categoryById(trx.categoryId);
    const row = el('.trx-row' + pendingClass(trx), {}, [
      catIcon(cat, 'trx-icon'),
      el('.trx-main', {}, [
        el('.trx-title', { text: cat ? store.categoryName(cat) : '—' }),
        trx.note ? el('.trx-note', { text: trx.note }) : null,
        pendingNode(trx),
      ]),
      trxAmountNode(trx),
    ]);
    return wrapSwipeRow(row, trx);
  }

  run();
  // Список обновляется сразу после любого изменения данных (правка суммы,
  // категории, даты, удаление, избранное) — без закрытия и повторного
  // открытия истории. Позиция прокрутки сохраняется.
  let pending = false;
  const unsub = store.subscribe(() => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (!body.isConnected) return;
      const scroller = body.closest('.sheet-body');
      const top = scroller ? scroller.scrollTop : 0;
      run();
      if (scroller) scroller.scrollTop = top;
    });
  });
  const modal = sheet(initial.title || t('search'), body, { full: true, onClose: unsub });
  // Открыли уже с фильтром (из аналитики) — клавиатуру не поднимаем, сразу список.
  if (!initial.categoryId) setTimeout(() => queryInput.focus(), 300);
}

// Иконка «Фильтр» (три сужающиеся линии — стандартный значок фильтра).
function filterIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '22'); svg.setAttribute('height', '22');
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2'); svg.setAttribute('stroke-linecap', 'round');
  for (const d of ['M4 7h16', 'M7 12h10', 'M10 17h4']) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}
