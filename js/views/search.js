// views/search.js — поиск по истории операций с фильтрами:
// текст (заметка/категория), категория, диапазон дат, диапазон сумм.

import * as store from '../store.js';
import { t } from '../i18n.js';
import { el, clear, sheet, field, rowCols, catIcon, toast } from '../dom.js';
import { money, signedMoney, CURRENCIES, dateISO, daysBetween } from '../format.js';
import { daysWord } from './forecast.js';
import { openTransactionForm, wrapSwipeRow, dayHeader, dayTotals, trxAmountNode, pendingNode, noteAndPending, pendingClass, FOLD_CHEVRON } from './transactions.js';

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

  // Сброс — маленькая красная ссылка справа от «Дата и сумма»; видна, только
  // когда задан хоть один фильтр.
  const resetBtn = el('button.filter-reset', {
    type: 'button', text: t('reset_filters'),
    onClick: () => {
      Object.keys(f).forEach((k) => { f[k] = ''; });
      f.type = initial.type || '';
      f.noFav = false; syncFavInputs(); saveNoFav();
      renderCatBtn(); if (currencySelect) currencySelect.value = '';
      dateFrom.value = ''; dateTo.value = ''; amtMin.value = ''; amtMax.value = '';
      run();
    },
  });

  // Компактная панель: сверху категория (+ валюта), ниже — ссылка «▸ Дата и
  // сумма», которая отдельно раскрывает поля дат и сумм (каждое — одна строка:
  // значок, «от» — «до»). Так открытые фильтры занимают немного места.
  const catCurRow = currencySelect
    ? rowCols(field(t('category'), catSelect).row, field(t('currency'), currencySelect).row)
    : field(t('category'), catSelect).row;
  const rangeLine = (title, iconSvg, fromNode, toNode) => el('.filter-line', { title }, [
    el('span.filter-group-icon', { 'aria-hidden': 'true', html: iconSvg }),
    el('span.filter-line-lbl', { text: title }),
    fromNode, el('span.range-dash', { 'aria-hidden': 'true', text: '—' }), toNode,
  ]);
  const dateLine = rangeLine(t('date'),
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
    dateFrom, dateTo);
  const amtLine = rangeLine(t('amount'),
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="12" rx="3"/><circle cx="12" cy="12" r="2.6"/></svg>',
    amtMin, amtMax);
  const extra = el('.filter-extra', {}, [dateLine, amtLine]);
  const moreBtn = el('button.filter-more', { type: 'button', 'aria-expanded': 'false' }, [
    el('span.filter-more-chev', { 'aria-hidden': 'true', html: FOLD_CHEVRON }),
    el('span', { text: t('more_filters') }),
  ]);
  const setExtra = (open) => {
    extra.classList.toggle('open', open);
    moreBtn.classList.toggle('open', open);
    moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  moreBtn.addEventListener('click', () => setExtra(!extra.classList.contains('open')));
  // Открыли с периодом (из аналитики) — поля дат сразу видны.
  setExtra(!!(f.dateFrom || f.dateTo));

  // «Не учитывать избранное» — над списком, рядом со «Свернуть» (в панели
  // фильтров его больше нет). Избранные остаются в списке полупрозрачными.
  // Состояние общее с главным экраном (звёздочка у итога месяца): настройка histNoFav.
  f.noFav = !!store.getState().settings.histNoFav;
  const saveNoFav = () => { if (!!store.getState().settings.histNoFav !== f.noFav) store.setSetting('histNoFav', f.noFav); };
  const setNoFav = (v) => { f.noFav = !!v; syncFavInputs(); run(); saveNoFav(); };
  const syncFavInputs = () => {
    favBtn.classList.toggle('on', !!f.noFav);
    favBtn.setAttribute('aria-pressed', f.noFav ? 'true' : 'false');
  };
  // «Сплит»: суммы операций с числом в комментарии («/2», «2», «3»…) делятся на
  // это число — в строках, итогах дней и общем итоге. Настройка histSplit.
  f.split = !!store.getState().settings.histSplit;

  // Панель фильтров — скрыта по умолчанию, раскрывается кнопкой «Фильтр».
  const filterPanel = el('.filter-panel', {}, [
    catCurRow,
    el('.filter-more-row', {}, [moreBtn, resetBtn]),
    extra,
  ]);
  let filtersOpen = false;
  filterBtn.addEventListener('click', () => {
    filtersOpen = !filtersOpen;
    filterPanel.classList.toggle('open', filtersOpen);
    filterBtn.classList.toggle('active', filtersOpen);
  });

  const summary = el('.search-summary');
  const results = el('.search-results');

  // Сворачивание дней: свёрнутые даты живут, пока открыта история (переживают
  // перерисовку списка после правок/удаления). Над списком — «Свернуть все» /
  // «Развернуть все» (одна кнопка, надпись по состоянию).
  const folded = new Set();
  let dayList = [];   // [{ iso, header, group }] текущего списка
  const foldAllLbl = el('span');
  const foldAllBtn = el('button.fold-all', { type: 'button' }, [
    el('span.fold-all-icon', { 'aria-hidden': 'true', html: FOLD_CHEVRON }), foldAllLbl,
  ]);
  // Шкалы дней: полоса длиной по сумме дня (самый «дорогой»
  // день — вся ширина), как в аналитике; при включении — у всех дней.
  const barsBtn = el('button.day-bars-btn', { type: 'button', 'aria-label': t('day_bars'), title: t('day_bars'), html:
    '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="4.5" width="16" height="3.6" rx="1.8"/><rect x="3" y="10.2" width="9" height="3.6" rx="1.8"/><rect x="3" y="15.9" width="13" height="3.6" rx="1.8"/></svg>' });
  const applyBars = (on, animate) => {
    results.classList.toggle('day-bars', on);
    barsBtn.classList.toggle('on', on);
    barsBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on && animate && !reduced()) {
      results.classList.add('bars-enter');
      void results.offsetWidth;
      requestAnimationFrame(() => results.classList.remove('bars-enter'));
    }
  };
  barsBtn.addEventListener('click', () => {
    const on = !results.classList.contains('day-bars');
    if (navigator.vibrate) { try { navigator.vibrate(6); } catch (e) {} }
    applyBars(on, true);
    syncFoldAll();
    clearTimeout(barsBtn._t);
    barsBtn._t = setTimeout(() => store.setSetting('histDayBars', on), 450);
  });
  // Избранное: кнопка-звезда без подписи. Нажата — звезда перечёркнута
  // («без избранного»: избранные не входят в суммы), при нажатии — подсказка.
  const favBtn = el('button.day-bars-btn.fav-btn', { type: 'button', 'aria-label': t('fav_exclude'), title: t('fav_exclude'), html:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="favStarH" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE27A"/><stop offset="1" stop-color="#FFB300"/></linearGradient></defs><path d="M12.00 1.90 L14.47 9.50 L22.46 9.50 L16.00 14.20 L18.47 21.80 L12.00 17.10 L5.53 21.80 L8.00 14.20 L1.54 9.50 L9.53 9.50Z" fill="url(#favStarH)" stroke="#D08A00" stroke-width="1" stroke-linejoin="round"/><path class="fav-slash" d="M4 20 L20 4" stroke-width="2.6" stroke-linecap="round"/></svg>' });
  favBtn.addEventListener('click', () => {
    if (navigator.vibrate) { try { navigator.vibrate(6); } catch (e) {} }
    setNoFav(!f.noFav);
    toast(t(f.noFav ? 'fav_excl_on' : 'fav_excl_off'));
  });
  // Круглая кнопка «½» (как соседние); при нажатии — подсказка, что она делает.
  const splitBtn = el('button.day-bars-btn.split-btn', { type: 'button', 'aria-label': t('split_btn'), title: t('split_btn') }, [
    el('span.split-ic', { 'aria-hidden': 'true', html: '<sup>1</sup>⁄<sub>2</sub>' }),
  ]);
  const syncSplit = () => { splitBtn.classList.toggle('on', f.split); splitBtn.setAttribute('aria-pressed', f.split ? 'true' : 'false'); };
  splitBtn.addEventListener('click', () => {
    if (navigator.vibrate) { try { navigator.vibrate(6); } catch (e) {} }
    f.split = !f.split; syncSplit(); run();
    toast(t(f.split ? 'split_on' : 'split_off'));
    clearTimeout(splitBtn._t);
    splitBtn._t = setTimeout(() => store.setSetting('histSplit', f.split), 400);
  });
  syncSplit();
  syncFavInputs();
  const foldBar = el('.fold-bar', {}, [
    el('.fold-fav-wrap', {}, [favBtn, splitBtn]),
    el('.fold-actions', {}, [barsBtn, foldAllBtn]),
  ]);
  const syncFoldAll = () => {
    const allFolded = dayList.length > 0 && dayList.every((d) => folded.has(d.iso));
    foldAllLbl.textContent = t(allFolded ? 'unfold_all' : 'fold_all');
    foldAllBtn.classList.toggle('is-folded', allFolded);
    foldAllBtn.hidden = dayList.length < 2;
    // Кнопка шкал видна всегда (и при развёрнутых днях), если дней хотя бы два —
    // при одном дне сравнивать не с чем.
    barsBtn.hidden = dayList.length < 2;
  };
  foldAllBtn.addEventListener('click', () => {
    const fold = !dayList.every((d) => folded.has(d.iso));
    foldAllMode = fold;
    const todo = dayList.filter((d) => folded.has(d.iso) !== fold);
    if (fold) todo.forEach((d) => folded.add(d.iso)); else todo.forEach((d) => folded.delete(d.iso));
    setFolded(todo, fold, true);
    syncFoldAll();
  });
  const reduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  // Плавно схлопывает/раскрывает карточки дней по высоте. Сначала все замеры,
  // потом все записи — без лишних пересчётов раскладки при «Свернуть все».
  function setFolded(list, fold, animate) {
    const anim = animate && !reduced();
    list.forEach((d) => { d.header.classList.toggle('folded', fold); d.header.setAttribute('aria-expanded', fold ? 'false' : 'true'); });
    if (!anim) { list.forEach((d) => { d.group.classList.toggle('folded', fold); }); return; }
    const EASE = 'height .28s cubic-bezier(.3,.7,.4,1), opacity .22s ease';
    if (fold) {
      const hs = list.map((d) => d.group.offsetHeight);
      list.forEach((d, i) => {
        const g = d.group;
        clearTimeout(g._foldT);
        g.style.transition = 'none'; g.style.height = hs[i] + 'px'; g.style.overflow = 'hidden';
      });
      void results.offsetHeight;
      list.forEach((d) => {
        const g = d.group;
        g.style.transition = EASE; g.style.height = '0px'; g.style.opacity = '0';
        g._foldT = setTimeout(() => { g.classList.add('folded'); g.style.cssText = ''; }, 300);
      });
    } else {
      list.forEach((d) => { const g = d.group; clearTimeout(g._foldT); g.style.cssText = ''; g.classList.remove('folded'); });
      const hs = list.map((d) => d.group.offsetHeight);
      list.forEach((d) => { const g = d.group; g.style.transition = 'none'; g.style.height = '0px'; g.style.opacity = '0'; g.style.overflow = 'hidden'; });
      void results.offsetHeight;
      list.forEach((d, i) => {
        const g = d.group;
        g.style.transition = EASE; g.style.height = hs[i] + 'px'; g.style.opacity = '1';
        g._foldT = setTimeout(() => { g.style.cssText = ''; }, 300);
      });
    }
  }

  applyBars(!!store.getState().settings.histDayBars, false);

  // Закреплены сверху только строка поиска и строка «Свернуть» (она прилипает
  // под поиском). Фильтры и «Найдено…» уезжают вверх вместе со списком —
  // под историю остаётся почти весь экран.
  const head = el('.search-head', {}, [searchRow]);
  const body = el('.form.search-form', {}, [head, filterPanel, summary, foldBar, results]);

  // Поколение отрисовки: порции списка от устаревшего run() отбрасываются.
  let renderGen = 0;
  // «Свернуть все» нажато, пока список ещё догружается, — новые дни тоже свёрнуты.
  let foldAllMode = false;
  function run(opts = {}) {
    // «Не учитывать избранное» не прячет операции: они остаются в списке
    // полупрозрачными, но в итог, счётчик и суммы дней не входят.
    // Скрытые запланированные («Скрыть» / «Скрывать запланированные») — не показываем.
    const list = store.searchTransactions({ ...f, noFav: false }).filter((x) => !store.isPlannedHidden(x));
    const counted = f.noFav ? list.filter((x) => !x.fav) : list;
    // Запланированные (ещё не подтверждённые) операции видны в списке, но в
    // итог и среднее за день не входят — как и в балансе.
    const sumOf = (split) => counted.reduce((s, trx) => s + (trx.pending ? 0 : store.baseAmount(trx) / (split ? store.splitDivisor(trx) : 1) * (trx.type === 'income' ? 1 : -1)), 0);
    const net = sumOf(f.split);
    // Сплит включён и что-то поделено — рядом полная сумма (без деления).
    const full = f.split ? sumOf(false) : net;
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
    summary.append(...[
      // Открыто из аналитики — какой период показан (пока даты в фильтре не меняли).
      initial.period && f.dateFrom === initial.dateFrom && f.dateTo === initial.dateTo
        ? el('.search-summary-period', { text: initial.period }) : null,
      el('.search-summary-main', { text: t('found_sum', { n: counted.length, sum: signedMoney(Math.round(net), base) }) }),
      // Вторая строка — та же высота при любом режиме: со сплитом (если что-то
      // поделено) — «+ сплит …» (потрачено на других) и среднее в день, иначе —
      // среднее за период.
      !counted.length ? null
        : Math.round(full) !== Math.round(net)
          ? el('.search-summary-avg', {}, [
            // Сколько потрачено на других: полная сумма минус своя доля.
            el('span.search-summary-full', { text: t('split_others', { sum: money(Math.abs(Math.round(full - net)), base) }) }),
            el('span', { text: ' · ' + t('per_day_short', { sum: avgTxt }) }),
          ])
          : el('.search-summary-avg', {}, [
            el('span', { text: t('avg_per_day', { sum: avgTxt }) }),
            el('span.search-summary-days', { text: ' (' + t('avg_days', { n: days, d: daysWord(days) }) + ')' }),
          ]),
    ].filter(Boolean));
    // Отметка на кнопке, если задан хотя бы один дополнительный фильтр.
    const adv = !!(f.categoryId || f.dateFrom || f.dateTo || f.amountMin || f.amountMax || f.noFav);
    filterBtn.classList.toggle('has-filters', adv);
    resetBtn.hidden = !adv;
    moreBtn.classList.toggle('has-values', !!(f.dateFrom || f.dateTo || f.amountMin || f.amountMax));
    clear(results);
    dayList = [];
    if (!list.length) {
      results.appendChild(el('.empty-inline', { text: t('nothing_found') }));
      syncFoldAll();
      return;
    }
    // Группировка по дням: заголовок дня (сегодня / вчера / «25 июля 2026»)
    // + карточка-группа. Соседние дни чуть отличаются оттенком. Тап по строке
    // дня (стрелка в её конце) сворачивает/разворачивает этот день.
    let last = null, group = null, alt = false;
    const totals = dayTotals(list, { skipFav: f.noFav, split: f.split });
    const maxDay = Math.max(1e-9, ...[...totals.values()].map((x) => Math.abs(x.net)));
    const gen = ++renderGen;
    let i = 0;
    // Строит строки списка порцией примерно в count операций (день не рвём:
    // дорисовываем его до конца).
    const step = (count, appended) => {
      const firstNew = dayList.length;
      const end = Math.min(list.length, i + count);
      for (; i < list.length && (i < end || list[i].date === last); i++) {
        const trx = list[i];
        if (trx.date !== last) {
          const header = dayHeader(trx.date, totals.get(trx.date), base, { foldable: true });
          // Шкала дня (режим шкал, любой день): подложка под строкой дня —
          // дата и сумма остаются на своих местах, вместо линий видна полоса.
          const tot = totals.get(trx.date);
          const amt = Math.abs(tot ? tot.net : 0);
          const len = amt > 0 ? Math.max(3, Math.round(amt / maxDay * 100)) : 0;
          header.insertBefore(el('span.trx-day-track', {}, [
            el('span.trx-day-fill', { class: (tot && tot.net > 0) ? 'income' : '', style: { '--bar': len + '%' } }),
          ]), header.firstChild);
          last = trx.date; alt = !alt;
          group = el('.trx-group' + (alt ? '.alt' : ''));
          const d = { iso: trx.date, header, group };
          header.setAttribute('role', 'button');
          header.addEventListener('click', () => {
            const fold = !folded.has(d.iso);
            if (fold) folded.add(d.iso); else folded.delete(d.iso);
            if (navigator.vibrate) { try { navigator.vibrate(6); } catch (e) {} }
            setFolded([d], fold, true);
            syncFoldAll();
          });
          if (appended && foldAllMode) folded.add(d.iso);
          dayList.push(d);
          results.append(header, group);
        }
        group.appendChild(row(trx));
      }
      setFolded(dayList.slice(firstNew).filter((d) => folded.has(d.iso)), true, false);
      syncFoldAll();
      fitSumColumn();
    };
    // Первое открытие: сразу рисуем только начало списка — лист плавно выезжает,
    // а не «выпрыгивает» после долгой отрисовки всей истории. Остальное
    // дорисовывается порциями после анимации (лист уже на месте).
    step(opts.initial ? 40 : list.length, false);
    if (i < list.length) {
      const more = () => {
        if (gen !== renderGen || !results.isConnected) return;
        step(50, true);
        if (i < list.length) setTimeout(more, 16);
      };
      setTimeout(more, opts.delay || 0);
    }
    requestAnimationFrame(fitSumColumn);   // первый показ: лист ещё не в DOM
  }

  // Полосы шкал у всех дней одной длины: заканчиваются перед самой широкой
  // суммой списка (суммы прижаты к правому краю и не сдвигаются).
  function fitSumColumn() {
    let w = 0;
    for (const n of results.querySelectorAll('.trx-day-sum')) w = Math.max(w, n.offsetWidth);
    if (w) results.style.setProperty('--sumw', w + 'px');
  }

  function row(trx) {
    const cat = store.categoryById(trx.categoryId);
    const row = el('.trx-row' + pendingClass(trx), {}, [
      catIcon(cat, 'trx-icon'),
      el('.trx-main', {}, [
        el('.trx-title', { text: cat ? store.categoryName(cat) : '—' }),
        ...noteAndPending(trx),
      ]),
      trxAmountNode(trx, { split: f.split }),
    ]);
    const wrap = wrapSwipeRow(row, trx);
    wrap.classList.toggle('fav-excluded', !!(f.noFav && trx.fav));
    return wrap;
  }

  run({ initial: true, delay: 450 });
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
  // Строка «Свернуть» прилипает сразу под поиском: её отступ = высота шапки
  // (−8px, как у самой шапки; липкость считается от внутреннего отступа листа).
  // Тень — у нижней из закреплённых строк, когда список уехал под неё.
  const scroller = body.closest('.sheet-body');
  const fitHead = () => body.style.setProperty('--sh', head.offsetHeight + 'px');
  fitHead();
  if (window.ResizeObserver) new ResizeObserver(fitHead).observe(head);
  const onScroll = () => {
    if (!scroller) return;
    const foldStuck = foldBar.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      <= (parseFloat(getComputedStyle(foldBar).top) || 0) + (parseFloat(getComputedStyle(scroller).paddingTop) || 0) + 1;
    head.classList.toggle('stuck', scroller.scrollTop > 4 && !foldStuck);
    foldBar.classList.toggle('stuck', foldStuck && scroller.scrollTop > 4);
  };
  if (scroller) scroller.addEventListener('scroll', onScroll, { passive: true });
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
