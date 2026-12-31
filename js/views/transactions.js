// views/transactions.js — экран «Обзор»: баланс, период, список операций,
// а также форма создания/редактирования операции (используется и на других экранах).

import * as store from '../store.js';
import { t } from '../i18n.js';
import { el, clear, sheet, field, segmented, toast, confirmDialog, actionToast, choiceDialog, catIcon, fromTouch, attachLongPress, inputCaretFromX, toggle, holdScreen } from '../dom.js';
import { money, compactMoney, signedMoney, formatDate, dateISO, addDays, daysBetween, CURRENCIES, roundRate, locale } from '../format.js';
import { openSearch } from './search.js';
import { openCategoryEditor, openConverter, openRateDialog } from './settings.js';
import { ensureRate, wheelCurrencies } from '../rates.js';
import { daysWord } from './forecast.js';

// ---- Регулярные платежи: значок и подписи ----
export const REC_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>';
export const recBadge = () => el('span.rec-badge', { html: REC_SVG, title: t('rec_badge') });
export const recIcon = (size = 13) => el('span.rec-ic', { html: REC_SVG.replace('width="12" height="12"', `width="${size}" height="${size}"`) });
// «Каждый месяц», «Каждую неделю», «Каждый год».
export const recEvery = (period) => t(period === 'day' ? 'rec_every_day' : period === 'week' ? 'rec_every_week' : period === 'year' ? 'rec_every_year' : 'rec_every_month');
export const REC_PERIODS = [['day', 'rec_day'], ['week', 'rec_week'], ['month', 'rec_month'], ['year', 'rec_year']];
// Правило серии: «Каждый месяц, 21-го» / «Каждую неделю, пятница» / «Каждый год, 21 дек.».
export function seriesRule(sr, iso = sr.anchor || sr.nextDate) {
  if (sr.period === 'day') return recEvery('day');
  if (sr.period === 'week') return recEvery('week') + ', ' + new Date(iso + 'T00:00:00').toLocaleDateString(locale(), { weekday: 'long' });
  if (sr.period === 'year') return recEvery('year') + ', ' + formatDate(iso, { day: 'numeric', month: 'short' });
  return recEvery('month') + ', ' + t('rec_on_day', { d: Number(String(iso).slice(8, 10)) });
}
// Ответ на «Сделать ежемесячным?» после записи похожего на прошломесячный платежа.
async function maybeSuggestSeries(trx) {
  const prev = store.seriesSuggestion(trx);
  if (!prev) return;
  if (document.querySelector('.alert-backdrop, .sheet-backdrop, .tour-overlay, .onboard-backdrop')) return;
  const cat = store.categoryById(trx.categoryId);
  const name = cat ? store.categoryName(cat) : '—';
  const next = store.stepSeriesDate(trx.date, 'month', trx.date);
  const v = await choiceDialog(t('rec_suggest', {
    what: name + ' — ' + money(Number(trx.amount) || 0, trx.currency),
    date: formatDate(prev.date, { day: 'numeric', month: 'long' }),
    next: formatDate(next, { day: 'numeric', month: 'short' }),
  }), [
    { label: '🔁 ' + t('rec_yes_monthly'), value: 'yes', primary: true },
    { label: t('rec_no_now'), value: 'no' },
    { label: t('rec_never_for', { cat: name }), value: 'never' },
  ]);
  await store.markSuggestAsked(trx, v === 'never');
  if (v === 'yes') {
    await store.makeSeriesFromTrx(trx, 'month');
    toast(t('rec_on_toast', { date: formatDate(next, { day: 'numeric', month: 'short' }) }));
  }
}

// Удаление операции регулярного платежа: только эта запись или вместе с
// повтором. Возвращает 'one' | 'all' | null (отмена).
async function askSeriesDelete(trx) {
  const cat = store.categoryById(trx.categoryId);
  const what = (cat ? store.categoryName(cat) : '—') + ' — ' + money(Number(trx.amount) || 0, trx.currency);
  return choiceDialog(t('rec_del_q', { what }), [
    { label: t('rec_del_one'), value: 'one' },
    { label: t('rec_del_all'), value: 'all', danger: true },
    { label: t('cancel'), value: null },
  ]);
}

// ---- Комиссия карты (см. store.cards) ----
// «150 000 Rp + 6 150 сум» — сколько ввели и комиссия в валюте карты; '' — комиссии
// нет. Перенести можно только перед «+» (остальные пробелы неразрывные); в арабском
// знак \u200f держит порядок «справа налево» после валюты.
export const cardText = (trx) => {
  const c = store.cardPart(trx), rtl = document.documentElement.dir === 'rtl' ? '\u200f' : '';
  return c ? `${money(trx.card.base, trx.currency)}${rtl} + ${money(c.sum, c.cur)}`.replace(/ (?!\+)/g, '\u00a0') : '';
};
// Под суммой в формах: «Сбер: +50 ₽ = 1 050 ₽», пока в комментарии имя карты.
// draft() — что сейчас в форме (amount — введённая сумма), prev — запись до правки.
export function cardHint(draft, prev = null) {
  const node = el('.fee-line');
  const render = () => {
    const d = draft(), x = store.putAmount(d, d.amount, prev), c = store.cardPart(x);
    node.textContent = c ? t('card_line', { card: x.card.name || t('card_t'), v: `\u2066+${money(c.sum, c.cur)} = ${money(x.amount, x.currency)}\u2069` }) : '';
  };
  render();
  return { node, render };
}
// Комиссия появилась, снята или теперь по другой карте — сумма в строке истории
// коротко подсвечивается. Без сообщения внизу: оно закрывало бы как раз эту строку.
function cardPulse(prev, trx) {
  const from = (x) => (store.cardPart(x) ? x.card.name || '—' : '');
  if (from(prev) === from(trx)) return;
  document.querySelectorAll(`[data-trx-id="${trx.id}"] .trx-amount`).forEach((n) => n.classList.add('fee-pop'));
}

// ---- Форма операции (переиспользуемая) ----

// Ближайшая дата серии после iso, не раньше сегодняшней (включив повтор у
// старой операции, не создаём «пропущенные» платежи за прошлые месяцы).
export function seriesNextFrom(iso, period) {
  let n = store.stepSeriesDate(iso, period, iso), guard = 0;
  while (n < dateISO() && guard++ < 600) n = store.stepSeriesDate(n, period, iso);
  return n;
}

export function openTransactionForm(existing, opts = {}) {
  let afterDate = () => {};   // перерисовка блока «Повторять» при смене даты
  const base = store.baseCurrency();
  const startCur = store.currentCurrency();
  // Сумма в форме — как её ввели; комиссия карты видна строкой ниже.
  const model = existing ? { ...existing, amount: store.typedAmount(existing) } : {
    type: 'expense', amount: '', currency: startCur, rate: store.rateToBase(startCur) || 1,
    categoryId: null, date: dateISO(), note: '',
  };
  const rateNow = () => (model.currency === base ? 1 : parseFloat(model.rate) || store.rateToBase(model.currency) || 1);
  const hint = cardHint(() => ({ type: model.type, amount: parseFloat(model.amount) || 0, currency: model.currency, rate: rateNow(), note: model.note }), existing);

  const body = el('.form');

  // Тип
  const typeSeg = segmented([
    { value: 'expense', label: t('expense') },
    { value: 'income', label: t('income') },
  ], model.type, (v) => {
    model.type = v;
    if (model.categoryId && !store.categoriesByType(v).some((c) => c.id === model.categoryId)) model.categoryId = null;
    picker.setType(v);
    hint.render();
  });

  // Сумма
  const amountInput = el('input.amount-input', {
    type: 'text', inputmode: 'decimal', placeholder: '0', value: model.amount || '',
  });
  // Чистим ввод, не сбрасывая курсор в конец (иначе цифра, вставленная в
  // середину, «выталкивала» курсор и следующая уходила в конец числа).
  amountInput.addEventListener('input', () => {
    const v = amountInput.value;
    const clean = v.replace(/[^\d.,]/g, '').replace(',', '.');
    if (clean !== v) {
      const pos = amountInput.selectionStart;
      const left = v.slice(0, pos).replace(/[^\d.,]/g, '').length;
      amountInput.value = clean;
      try { amountInput.setSelectionRange(left, left); } catch (e) {}
    }
    model.amount = amountInput.value;
    hint.render();
  });
  // Курсор в поле суммы — как на iPhone, но точнее: короткий тап — курсор в
  // конец числа (и клавиатура); долгое касание (≈0,35 с) — курсор ровно под
  // пальцем, дальше его можно вести влево-вправо. Системная лупа iOS внутри
  // одного «слова» (числа) курсор между цифрами не ставила.
  const placeInputCaret = (x) => {
    const i = inputCaretFromX(amountInput, x);
    try { amountInput.setSelectionRange(i, i); } catch (e) {}
    return i;
  };
  let heldCaret = null;
  attachLongPress(amountInput, {
    blockNative: true,
    onFire: (x) => { amountInput.focus(); heldCaret = placeInputCaret(x); amountInput.classList.add('caret-hold'); },
    onMove: (x) => { heldCaret = placeInputCaret(x); },
    onEnd: () => {
      amountInput.classList.remove('caret-hold');
      amountInput.focus();
      if (heldCaret != null) { try { amountInput.setSelectionRange(heldCaret, heldCaret); } catch (e) {} }
    },
    onTap: () => {
      amountInput.focus();
      const n = amountInput.value.length;
      try { amountInput.setSelectionRange(n, n); } catch (e) {}
    },
  });

  // Символ валюты рядом с суммой — валюты операции (не основной).
  const curSymbol = (code) => (CURRENCIES[code] && CURRENCIES[code].symbol) || code;
  const amountCur = el('.amount-cur', { text: curSymbol(model.currency) });

  // Валюта + курс
  const currencySelect = el('select.select', {}, Object.keys(CURRENCIES).map((code) =>
    el('option', { value: code, selected: code === model.currency }, `${code} ${CURRENCIES[code].symbol}`)));
  const rateField = field(t('rate_to_base', { base }), el('input.select', {
    type: 'text', inputmode: 'decimal', value: model.currency === base ? '' : roundRate(model.rate),
  }));
  rateField.input.addEventListener('input', () => {
    rateField.input.value = rateField.input.value.replace(/[^\d.,]/g, '').replace(',', '.');
    model.rate = rateField.input.value;
  });
  function syncRateVisibility() {
    rateField.row.style.display = model.currency === base ? 'none' : '';
  }
  // Смена валюты операции: курс берём актуальный (при необходимости загружаем
  // онлайн, вручную — только офлайн). Старый курс НЕ оставляем: иначе сумма в
  // новой валюте считалась бы по курсу прежней (100 000 сумов = 100 000 ₽).
  let prevCurrency = model.currency;
  const applyCurrency = (code) => {
    model.currency = code; prevCurrency = code;
    amountCur.textContent = curSymbol(code);
    model.rate = code === base ? 1 : store.rateToBase(code);
    rateField.input.value = code === base ? 1 : roundRate(model.rate);
    syncRateVisibility();
    hint.render();
  };
  currencySelect.addEventListener('change', async () => {
    const code = currencySelect.value;
    if (await ensureRate(code)) { applyCurrency(code); return; }
    openRateDialog(code, (ok) => { if (ok) applyCurrency(code); else currencySelect.value = prevCurrency; });
  });

  // Категории — карусель по 8, как на главном (и в регулярных платежах).
  // Операция архивной категории: показываем её в первой свободной ячейке,
  // чтобы при правке не потерять привязку.
  const curCat0 = model.categoryId ? store.categoryById(model.categoryId) : null;
  const picker = catPickerPager({
    type: model.type, selectedId: model.categoryId, include: curCat0,
    onSelect: (id) => { model.categoryId = id; },
  });

  // Дата: посередине — ВЫБРАННАЯ дата (тап открывает календарь; не сегодня —
  // с подсветкой). По бокам — кнопки следующего шага: слева «Вчера» →
  // «Позавчера» → … → «Неделю назад» → «Сегодня», справа «Завтра» →
  // «Послезавтра» → … → «Через неделю» → «Сегодня». Подпись кнопки — то, что
  // произойдёт при нажатии; дата посередине сразу меняется и «подпрыгивает».
  const offsetOf = (iso) => daysBetween(iso, dateISO());   // >0 — прошлое, <0 — будущее
  const dayText = el('span.date-day');
  const restText = el('span.date-rest');
  const dateCaret = el('span.date-caret', { 'aria-hidden': 'true', text: '▾' });
  const nativeDate = el('input.date-native', { type: 'date', value: model.date, 'aria-label': t('date') });
  const dateDisp = el('.date-disp', {}, [dayText, restText, dateCaret]);
  const relBtn = el('button.date-rel', { type: 'button' });
  const futBtn = el('button.date-rel.date-rel-fut', { type: 'button' });
  const futureHint = el('.date-future-hint', { text: t('pending_hint') });
  // Одно длинное слово («Послезавтра», «Aujourd’hui») не переносится — плавно
  // уменьшаем шрифт, пока подпись не уляжется в кнопку (не меньше 11px).
  const fitBtn = (b) => {
    b.style.fontSize = '';
    if (!b.isConnected || !b.clientWidth) return;
    let fs = parseFloat(getComputedStyle(b).fontSize) || 14;
    while ((b.scrollWidth > b.clientWidth + 0.5 || b.scrollHeight > b.clientHeight + 0.5) && fs > 11) { fs -= 0.5; b.style.fontSize = fs + 'px'; }
  };
  // Следующий шаг назад / вперёд (в днях от сегодня: >0 — назад).
  const nextBack = (n) => (n < 0 ? 0 : n < 7 ? n + 1 : n === 7 ? 0 : 1);
  const nextFwd = (n) => (n > 0 ? 0 : -n < 7 ? n - 1 : -n === 7 ? 0 : -1);
  const renderDate = (bump) => {
    const n = offsetOf(model.date);
    const iso = model.date;
    const d = new Date(iso + 'T00:00:00');
    dayText.textContent = String(d.getDate());
    // Год — только если не текущий: дата между двумя кнопками должна умещаться
    // в одну строку даже на узком экране.
    const sameYear = iso.slice(0, 4) === dateISO().slice(0, 4);
    restText.textContent = formatDate(iso, sameYear ? { month: 'short' } : { month: 'short', year: 'numeric' });
    dateDisp.classList.toggle('picked', n !== 0);
    dateDisp.classList.toggle('future', n < 0);
    relBtn.textContent = relDayText(nextBack(n));
    futBtn.textContent = relDayText(nextFwd(n));
    fitBtn(relBtn); fitBtn(futBtn);
    relBtn.classList.add('idle');
    futBtn.classList.add('idle');
    futureHint.style.display = n < 0 ? '' : 'none';
    if (bump) { dayText.classList.remove('bump'); void dayText.offsetWidth; dayText.classList.add('bump'); }
    afterDate();
  };
  // На iPhone выбор в календаре иногда приходит только событием «input»
  // (без «change») — слушаем оба, иначе выбранная дата не сохранялась.
  const onNativeDate = () => {
    if (!nativeDate.value || nativeDate.value === model.date) return;
    model.date = nativeDate.value; renderDate(true);
  };
  nativeDate.addEventListener('input', onNativeDate);
  nativeDate.addEventListener('change', onNativeDate);
  const setOffset = (back) => {
    const iso = addDays(dateISO(), -back);
    model.date = iso; nativeDate.value = iso;
    renderDate(true);
  };
  relBtn.addEventListener('click', () => setOffset(nextBack(offsetOf(model.date))));
  futBtn.addEventListener('click', () => setOffset(nextFwd(offsetOf(model.date))));
  renderDate(false);
  // Подгонка шрифта возможна только когда форма уже на экране.
  requestAnimationFrame(() => { fitBtn(relBtn); fitBtn(futBtn); });
  const dateControl = el('.date-block', {}, [
    el('.date-control', {}, [relBtn, el('.date-field', {}, [dateDisp, nativeDate]), futBtn]),
    futureHint,
  ]);

  // Повтор (регулярный платёж): переключатель + Неделя / Месяц / Год. За день
  // до следующей даты в истории появится запланированная операция.
  const series0 = existing ? store.seriesById(existing.seriesId) : null;
  let repOn = !!series0;
  let repPeriod = series0 ? series0.period : 'month';
  const repSub = el('.rec-sub');
  const repChips = el('.rec-chips');
  const periods = REC_PERIODS;
  const renderRep = () => {
    repBox.classList.toggle('on', repOn);
    clear(repChips);
    for (const [v, key] of periods) {
      repChips.appendChild(el('button.rec-chip' + (v === repPeriod ? '.on' : ''), {
        type: 'button', text: t(key), onClick: () => { repPeriod = v; renderRep(); },
      }));
    }
    const next = seriesNextFrom(model.date, repPeriod);
    clear(repSub);
    repSub.append(
      el('div', { text: seriesRule({ period: repPeriod, anchor: model.date }) + ' · ' + t('rec_next', { date: formatDate(next, { day: 'numeric', month: 'short' }) }) }),
      el('div', { text: t('rec_form_hint') }),
    );
  };
  const repToggle = toggle(repOn, (v) => { repOn = v; renderRep(); });
  const repBox = el('.rec-box', {}, [
    el('.rec-top', {}, [recIcon(18), el('span.rec-title', { text: t('rec_repeat') }), repToggle]),
    repChips, repSub,
  ]);
  renderRep();
  afterDate = renderRep;

  // Заметка
  const noteInput = el('input.select', { type: 'text', placeholder: t('note_ph'), value: model.note });
  noteInput.addEventListener('input', () => { model.note = noteInput.value; hint.render(); });

  const error = el('.form-error');

  const saveBtn = el('button.btn-primary', { type: 'button', text: t('save') });

  body.append(
    // Тип показываем только при создании; при редактировании тип операции
    // фиксирован (расход остаётся расходом, доход — доходом).
    ...(existing ? [] : [field(t('type'), typeSeg).row]),
    // Дата — над суммой (частое редактирование). Курс здесь не показываем —
    // он берётся из конвертера автоматически.
    field(t('date'), dateControl).row,
    repBox,
    el('.amount-wrap', {}, [amountInput, amountCur, hint.node]),
    field(t('category'), picker.el).row,
    field(t('currency'), currencySelect).row,
    field(t('note'), noteInput).row,
    error,
    saveBtn,
  );

  if (existing) {
    const delBtn = el('button.btn-danger', {
      type: 'button', text: t('delete'),
      onClick: async () => {
        // Форма закрывается сразу после подтверждения, затем на открывшемся
        // списке видно, как строка улетает и схлопывается.
        await deleteTrxFlow(existing, { before: () => { modal.close(); return new Promise((r) => setTimeout(r, 300)); } });
      },
    });
    body.appendChild(delBtn);
  }

  syncRateVisibility();

  const modal = sheet(opts.confirmPending ? t('rec_other_sum') : existing ? t('edit_transaction') : t('add_transaction'), body);

  saveBtn.addEventListener('click', async () => {
    const amt = parseFloat(model.amount);
    if (!amt || amt <= 0) { error.textContent = t('invalid_amount'); return; }
    if (!model.categoryId) { error.textContent = t('required'); return; }
    // Курс: для основной валюты — 1; для другой — снимок курса (без «1:1»).
    const rate = model.currency === base ? 1 : (parseFloat(model.rate) || store.rateToBase(model.currency));
    if (!(rate > 0)) { error.textContent = t('rate_unknown'); return; }
    const saved = await store.saveTransaction({
      id: existing ? existing.id : undefined,
      type: model.type, amount: amt,
      currency: model.currency, rate,
      categoryId: model.categoryId, date: model.date, note: model.note,
    });
    // Регулярный платёж: включить / обновить шаблон / отключить.
    if (repOn && !series0) {
      const sr = await store.makeSeriesFromTrx(saved, repPeriod);
      toast(t('rec_on_toast', { date: formatDate(sr.nextDate, { day: 'numeric', month: 'short' }) }));
    } else if (repOn && series0) {
      const patch = { id: series0.id, type: model.type, categoryId: model.categoryId, amount: amt, currency: model.currency, rate, note: model.note };
      // Сменили период или дату — расписание отсчитывается от этой операции.
      if (series0.period !== repPeriod || existing.date !== model.date) {
        Object.assign(patch, { period: repPeriod, anchor: model.date, nextDate: seriesNextFrom(model.date, repPeriod) });
      }
      await store.saveSeries(patch, { keepTrxId: saved.id });
    } else if (!repOn && series0) {
      await store.removeSeries(series0.id, { keepTrxId: saved.id });
    }
    modal.close();
    cardPulse(existing, saved);
  });

  setTimeout(() => amountInput.focus(), 300);
}

// Барабан валюты рядом с суммой: вертикальная «лента» символов в окошке высотой
// в одну строку. Свайп вверх — следующая валюта, вниз — предыдущая (по кругу),
// тап — следующая. Щелчок-вибро на каждом переключении. Первая валюта списка —
// по умолчанию (текущая); любая другая подсвечивается «таблеткой».
// Над и под плиткой — серые «бусины» на невидимой цепочке, которая проходит ЗА
// плиткой. При прокрутке цепочка едет вместе с барабаном: верхняя бусина
// уезжает и гаснет, из-под плитки выезжает следующая; снизу — наоборот
// (эффект колёсика). Видно по одной бусине с каждой стороны.
const BEAD_VIS = 30;    // видимые бусины — на ±30 px от центра плитки
const BEAD_STEP = 20;   // шаг цепочки (60 кратно 20 — видимые места на цепочке)
function buildCurrencyDrum(list, selected, onChange) {
  const sym = (c) => (CURRENCIES[c] && CURRENCIES[c].symbol) || c;
  const holder = el('span.cur-drum-holder');
  const beadsLayer = el('span.cur-beads', { 'aria-hidden': 'true' });
  const beads = [0, 1, 2, 3, 4, 5, 6, 7].map(() => el('span.cur-bead'));
  beads.forEach((b) => beadsLayer.appendChild(b));
  const box = el('span.cur-drum-box');
  holder.append(beadsLayer, box);
  let phase = 0, beadRaf = 0;
  const drawBeads = () => {
    beads.forEach((b, k) => {
      const y = (k - 3.5) * BEAD_STEP + phase;
      // За видимым местом бусина уменьшается и гаснет; ближе к центру — она за плиткой.
      const out = Math.min(1, Math.max(0, (Math.abs(y) - BEAD_VIS) / BEAD_STEP));
      b.style.transform = `translate(-50%, -50%) translateY(${y.toFixed(2)}px) scale(${(1 - out * 0.5).toFixed(3)})`;
      b.style.opacity = (1 - out).toFixed(3);
    });
  };
  // Лента бусин: плавно в target (с лёгким «перелётом», как у барабана), по
  // окончании — в rest (лента периодична: −STEP выглядит так же, как 0).
  const beadsTo = (target, rest = target) => {
    cancelAnimationFrame(beadRaf);
    const from = phase, t0 = performance.now(), DUR = 380;
    const ease = (x) => { const c1 = 1.4, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
    const step = (now) => {
      const p = Math.min(1, (now - t0) / DUR);
      phase = from + (target - from) * ease(p);
      if (p >= 1) phase = rest;
      drawBeads();
      if (p < 1) beadRaf = requestAnimationFrame(step);
    };
    beadRaf = requestAnimationFrame(step);
  };
  const wrap = el('span.cur-drum', { role: 'button', 'aria-label': t('currency') });
  const track = el('span.cur-drum-track');
  const items = list.map((c) => el('span.cur-drum-item', { title: c }, [el('span.cur-sym', { text: sym(c) })]));
  items.forEach((i) => track.appendChild(i));
  wrap.appendChild(track);
  box.appendChild(wrap);
  const single = list.length < 2;
  box.classList.toggle('single', single);
  let idx = Math.max(0, list.indexOf(selected));
  const H = () => (items[0] && items[0].offsetHeight) || 1;
  let animUntil = 0;
  const layout = (anim, dragPx = 0, dir = 0) => {
    if (!items.length) return;
    // Перерисовка табло (renderAmount) зовёт layout(false) сразу после смены
    // валюты — не обрываем идущую анимацию барабана и бусин.
    const settling = !anim && !dragPx && performance.now() < animUntil;
    if (!settling) {
      track.style.transition = anim ? 'transform .34s cubic-bezier(.34,1.4,.5,1)' : 'none';
      track.style.transform = `translateY(${-idx * H() + dragPx}px)`;
      animUntil = anim ? performance.now() + 400 : 0;
      if (!single) {
        if (anim) beadsTo(dir * BEAD_STEP, 0);
        else { cancelAnimationFrame(beadRaf); phase = dragPx / H() * BEAD_STEP; drawBeads(); }
      }
    }
    // Плитка постоянного размера: длинные знаки («Rp», «CHF») уменьшаем, чтобы
    // поместились; высота строки барабана при этом не меняется.
    const inner = wrap.clientWidth;
    if (inner) items.forEach((i) => {
      const sp = i.firstChild;
      if (sp.dataset.fit) return;
      const w = sp.scrollWidth;
      if (!w) return;
      sp.dataset.fit = '1';
      if (w > inner) sp.style.fontSize = Math.max(0.5, inner / w).toFixed(3) + 'em';
    });
    box.classList.toggle('alt', idx !== 0);
    holder.classList.toggle('alt', idx !== 0);
  };
  holder.classList.toggle('single', single);
  requestAnimationFrame(() => layout(false));
  // Демо-хук для обучения: прокрутить барабан на off px (без смены валюты) и вернуть.
  box.__swipeDemo = {
    move: (off) => layout(false, Math.max(-H(), Math.min(H(), off))),
    reset: () => layout(true),
    height: () => H(),
  };
  // dir: −1 — лента едет вверх (следующая валюта), +1 — вниз (предыдущая).
  const set = (n, dir) => {
    idx = ((n % list.length) + list.length) % list.length;
    layout(true, 0, dir);
    if (navigator.vibrate) { try { navigator.vibrate(8); } catch (e) {} }
    onChange(list[idx]);
  };
  let y0 = null, dy = 0, moved = false;
  // Долгое нажатие — вернуть барабан к текущей валюте (она в списке первая):
  // лента прокручивается назад к ней. Уже на текущей — короткий «кивок».
  let holdT = 0, held = false;
  const start = (y) => {
    if (single) return; y0 = y; dy = 0; moved = false; held = false; animUntil = 0;
    clearTimeout(holdT);
    holdT = setTimeout(() => {
      if (y0 == null || moved) return;
      held = true;
      if (idx !== 0) set(0, 1);
      else { layout(true, 0, 1); if (navigator.vibrate) { try { navigator.vibrate(8); } catch (e) {} } }
    }, 450);
  };
  const mv = (y, e) => {
    if (y0 == null) return;
    dy = y - y0;
    if (Math.abs(dy) > 4) { moved = true; clearTimeout(holdT); }
    if (moved) { if (e && e.cancelable) e.preventDefault(); layout(false, Math.max(-H(), Math.min(H(), dy * 0.7))); }
  };
  const end = () => {
    if (y0 == null) return;
    y0 = null;
    clearTimeout(holdT);
    if (held) { held = false; return; }   // долгое нажатие уже сработало
    if (!moved) { set(idx + 1, -1); return; }
    if (dy < -H() * 0.22) set(idx + 1, -1);
    else if (dy > H() * 0.22) set(idx - 1, 1);
    else layout(true);
  };
  // Жесты барабана не должны листать окна Расходы/Доходы и прокручивать экран.
  box.addEventListener('touchstart', (e) => { e.stopPropagation(); start(e.touches[0].clientY); }, { passive: true });
  box.addEventListener('touchmove', (e) => { e.stopPropagation(); mv(e.touches[0].clientY, e); }, { passive: false });
  box.addEventListener('touchend', (e) => { e.stopPropagation(); end(); });
  box.addEventListener('mousedown', (e) => {
    if (fromTouch()) return;
    e.stopPropagation(); e.preventDefault();
    start(e.clientY);
    const mm = (ev) => mv(ev.clientY, ev);
    const mu = () => { end(); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
  });
  return { el: holder, layout };
}

// ---- Экран «Обзор» ----
// Два окна со свайпом: «Расходы» (синее) и «Доходы» (зелёное).
// В окне «Расходы» главное число — расходы, ниже доходы и общий баланс;
// в окне «Доходы» — наоборот. Тип быстрой операции берётся из активного окна.

let homeMode = 'expense'; // 'expense' | 'income'
let entryDigits = '';     // набираемая сумма (целое, в основной валюте)
let entryCaret = null;    // курсор внутри числа: позиция в entryDigits (null — в конце)
let sumParts = [];        // «лента» калькулятора: [{v, op}] — op ('+'/'×') связывает v со следующим числом
let opMode = '+';         // текущий оператор кнопки: '+' или '×' (переключается долгим нажатием)
let entryCurOverride = null; // валюта, выбранная барабаном для ЭТОЙ записи (null — текущая)
let paintEntry = null;    // нарисовать сумму на том табло, которое сейчас на экране
let catPage = 0;          // текущая страница категорий
const CATS_PER_PAGE = 8;
// Зазор между страницами категорий (должен совпадать с gap в CSS .cat-track и
// с шагом сетки .cat-page), чтобы промежуток на стыке страниц был как между
// соседними кнопками. Шаг прокрутки карусели = ширина окна + этот зазор.
const CAT_PAGE_GAP = 8;

// Выбор категории в формах — такая же карусель, как на главном: 2 ряда по 4,
// те же места (slot = order), пустые ячейки «+» добавляют категорию прямо в эту
// ячейку (новая сразу выбирается). Листается пальцем, точки внизу.
// Возвращает { el, setType(type) }.
export function catPickerPager({ type, selectedId = null, onSelect = () => {}, include = null }) {
  let curType = type, sel = selectedId, page = null;
  const root = el('.cat-pager.cat-picker');
  const viewport = el('.cat-viewport');
  const track = el('.cat-track');
  const dots = el('.cat-dots');
  viewport.appendChild(track);
  root.append(viewport, dots);
  let pages = 1;
  const apply = (animate) => {
    const w = track.offsetWidth;
    track.style.transition = animate ? 'transform .26s cubic-bezier(.32,.72,0,1)' : 'none';
    track.style.transform = `translateX(${-page * (w + CAT_PAGE_GAP)}px)`;
    clear(dots);
    if (pages > 1) for (let i = 0; i < pages; i++) dots.appendChild(el('.cat-dot', { class: i === page ? 'active' : '', onClick: () => { page = i; apply(true); } }));
  };
  const render = () => {
    clear(track);
    const cats = store.categoriesByType(curType);
    const bySlot = new Map();
    let maxSlot = -1;
    for (const c of cats) { const s = c.order || 0; bySlot.set(s, c); if (s > maxSlot) maxSlot = s; }
    let incSlot = -1;
    if (include && include.type === curType && !cats.some((c) => c.id === include.id)) {
      incSlot = 0; while (bySlot.has(incSlot)) incSlot++;
      bySlot.set(incSlot, include); if (incSlot > maxSlot) maxSlot = incSlot;
    }
    pages = Math.max(1, Math.ceil((maxSlot + 2) / CATS_PER_PAGE));
    if (page == null) {
      const c = sel && cats.find((x) => x.id === sel);
      page = c ? Math.floor((c.order || 0) / CATS_PER_PAGE) : (sel && incSlot >= 0 && include.id === sel ? Math.floor(incSlot / CATS_PER_PAGE) : 0);
    }
    if (page >= pages) page = pages - 1;
    for (let p = 0; p < pages; p++) {
      const grid = el('.cat-page');
      for (let i = 0; i < CATS_PER_PAGE; i++) {
        const slot = p * CATS_PER_PAGE + i;
        const c = bySlot.get(slot);
        if (c) {
          const chip = el('button.cat-chip', {
            type: 'button', class: c.id === sel ? 'active' : '', style: { '--chip': c.color }, dataset: { catId: c.id },
            onClick: () => {
              if (moved) return;
              sel = c.id;
              track.querySelectorAll('.cat-chip.active').forEach((x) => x.classList.remove('active'));
              chip.classList.add('active');
              onSelect(c.id);
            },
          }, [catIcon(c), el('.cat-name', { text: store.categoryName(c) }), store.categoryHasSeries(c.id) ? recBadge() : null]);
          grid.appendChild(chip);
        } else {
          grid.appendChild(el('button.cat-chip.cat-add', {
            type: 'button', 'aria-label': t('add_category'), dataset: { slot: String(slot) },
            onClick: () => {
              if (moved) return;
              openCategoryEditor(null, (saved) => {
                if (saved && saved.type === curType) { sel = saved.id; onSelect(saved.id); }
                render();
              }, curType, slot);
            },
          }, [el('.cat-add-plus', { text: '+' })]));
        }
      }
      track.appendChild(grid);
    }
    requestAnimationFrame(() => apply(false));
  };
  // Листание пальцем / мышью.
  let sx = 0, sy = 0, dir = null, drag = false, moved = false;
  const start = (x, y) => { sx = x; sy = y; dir = null; drag = true; moved = false; track.style.transition = 'none'; };
  const move = (x, y, e) => {
    if (!drag) return;
    const dx = x - sx, dy = y - sy;
    if (dir === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) { dir = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v'; moved = dir === 'h'; }
    if (dir !== 'h') return;
    if (e && e.cancelable) e.preventDefault();
    const w = track.offsetWidth;
    let pos = -page * (w + CAT_PAGE_GAP) + dx;
    const min = -(pages - 1) * (w + CAT_PAGE_GAP);
    if (pos > 0) pos *= 0.3; else if (pos < min) pos = min + (pos - min) * 0.3;
    track.style.transform = `translateX(${pos}px)`;
  };
  const end = (x) => {
    if (!drag) return; drag = false;
    if (dir !== 'h') return;
    const w = track.offsetWidth, dx = x - sx;
    if (dx < -w * 0.2 && page < pages - 1) page++;
    else if (dx > w * 0.2 && page > 0) page--;
    apply(true);
    setTimeout(() => { moved = false; }, 0);
  };
  root.addEventListener('touchstart', (e) => { const p = e.changedTouches[0]; start(p.clientX, p.clientY); }, { passive: true });
  root.addEventListener('touchmove', (e) => { const p = e.changedTouches[0]; move(p.clientX, p.clientY, e); }, { passive: false });
  root.addEventListener('touchend', (e) => { const p = e.changedTouches[0]; end(p.clientX); }, { passive: true });
  root.addEventListener('mousedown', (e) => {
    if (fromTouch()) return;
    start(e.clientX, e.clientY);
    const mm = (ev) => move(ev.clientX, ev.clientY, ev);
    const mu = (ev) => { end(ev.clientX); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
  });
  render();
  return {
    el: root,
    setType(tp) { if (tp === curType) return; curType = tp; page = null; render(); },
  };
}
// Просвет между окнами «Расходы»/«Доходы» при свайпе — доля от ширины окна
// (~50%). Задаётся инлайн на .pager-slide; шаг ленты = W + gap.
const PAGE_GAP_RATIO = 0.5;
// Пока строим «встречную» страницу для живого свайпа Расходы/Доходы, шапку
// (метка окна, баланс, кольцо лимита) не обновляем — она переключится по факту.
let suppressHeader = false;

// Строит «встречную» страницу (для окна mode) в отдельном узле, не трогая шапку
// и не очищая реальный #content. Возвращает готовый .pager (открепляем от tmp).
function buildIncoming(mode) {
  const tmp = document.createElement('div');
  const savedMode = homeMode, savedPage = catPage;
  suppressHeader = true;
  homeMode = mode; catPage = 0;
  try { renderHome(tmp); } finally { homeMode = savedMode; catPage = savedPage; suppressHeader = false; }
  const p = tmp.querySelector('.pager');
  if (p) p.remove();
  return p;
}

// Живой свайп-карусель между окнами «Расходы»/«Доходы»: обе страницы лежат в
// общей flex-ленте и едут за пальцем одновременно (встречная въезжает по мере
// ухода текущей). Свайпы, начатые в зоне категорий/истории, пропускаются.
let sliding = false;
function attachPagerSwipe(pager, root) {
  let sx = 0, sy = 0, dir = null, dragging = false, skip = false, w = window.innerWidth;
  // Состояние ленты: slide — контейнер, incoming — встречная страница, base —
  // смещение ленты, при котором видна текущая страница; toIncome — направление.
  let slide = null, incoming = null, base = 0, toIncome = false, W = 0, gap = 0;
  const inCat = (target) => !!(target && target.closest && target.closest('.cat-pager, .swipe-wrap'));
  const rubber = (over) => over * 0.3;   // сопротивление за пределами диапазона
  // Кроссфейд названия окна (Расходы/Доходы) синхронно со свайпом. Одно поле:
  // текущее гаснет на 0.5→0.75 прогресса, встречное проявляется на 0.75→1.0.
  const modeLabel = document.getElementById('mode-label');
  const showLabel = (mode, opacity) => {
    if (!modeLabel) return;
    modeLabel.textContent = mode === 'expense' ? t('expense') : t('income');
    modeLabel.className = mode === 'expense' ? 'expense' : 'income';
    modeLabel.style.opacity = String(opacity);
  };
  const labelForProgress = (p) => {
    const tgt = toIncome ? 'income' : 'expense';
    if (p < 0.75) showLabel(homeMode, p <= 0.5 ? 1 : (0.75 - p) / 0.25);
    else showLabel(tgt, Math.min(1, (p - 0.75) / 0.25));
  };
  const resetLabel = () => { if (modeLabel) { modeLabel.style.opacity = ''; modeLabel.style.transition = ''; } };
  const teardown = (keepCurrent) => {
    // keepCurrent — вернуть текущую страницу в root (отмена свайпа).
    if (!slide) return;
    if (keepCurrent && slide.isConnected) {   // экран уже перерисован — возвращать нечего
      incoming && incoming.remove();
      pager.style.transform = ''; pager.style.transition = '';
      slide.remove(); root.appendChild(pager);
    }
    root.style.overflowX = '';
    slide = null; incoming = null;
  };
  const start = (x, y) => { if (sliding) { dragging = false; return; } sx = x; sy = y; dir = null; dragging = true; w = window.innerWidth || pager.offsetWidth; };
  const buildSlide = (target) => {
    W = pager.offsetWidth || w;
    toIncome = target === 'income';
    incoming = buildIncoming(target);
    if (!incoming) return false;
    gap = Math.round(W * PAGE_GAP_RATIO);    // просвет между окнами ~50% ширины
    slide = el('.pager-slide');
    slide.style.gap = gap + 'px';
    (toIncome ? [pager, incoming] : [incoming, pager]).forEach((p) => slide.appendChild(p));
    base = toIncome ? 0 : -(W + gap);        // так, что видна текущая страница
    slide.style.transition = 'none';
    slide.style.transform = `translateX(${base}px)`;
    pager.style.transform = ''; pager.style.transition = '';
    root.style.overflowX = 'hidden';
    root.appendChild(slide);
    return true;
  };
  const move = (x, y, e) => {
    if (!dragging || skip || sliding) return;
    const dx = x - sx, dy = y - sy;
    if (dir === null && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) dir = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
    if (dir !== 'h') return;
    if (e && e.cancelable) e.preventDefault();
    const target = dx < 0 ? 'income' : 'expense'; // влево → доходы, вправо → расходы
    if (target === homeMode && !slide) {
      // В эту сторону страницы нет: тугая резинка (без встречной страницы).
      pager.style.transition = 'none';
      pager.style.transform = `translateX(${Math.sign(dx) * Math.min(Math.abs(dx) * 0.35, w * 0.4)}px)`;
      return;
    }
    if (!slide && !buildSlide(target)) return;
    // Двигаем ленту за пальцем в диапазоне [base-(W+gap) .. base]; за пределами —
    // сопротивление. Прогресс p (0 — текущее окно, 1 — встречное) — для названия.
    const span = W + gap;
    let t = base + dx;
    const lo = -span, hi = 0;
    if (t > hi) t = hi + rubber(t - hi);
    else if (t < lo) t = lo + rubber(t - lo);
    slide.style.transition = 'none';
    slide.style.transform = `translateX(${t}px)`;
    labelForProgress(Math.max(0, Math.min(1, Math.abs(t - base) / span)));
  };
  const finishSlide = (targetT, commit, targetMode) => {
    sliding = true; holdScreen(290);
    slide.style.transition = 'transform .28s cubic-bezier(.32,.72,0,1)';
    slide.style.transform = `translateX(${targetT}px)`;
    // Доводим название синхронно с доводкой ленты.
    if (modeLabel) modeLabel.style.transition = 'opacity .2s ease';
    showLabel(commit ? targetMode : homeMode, 1);
    setTimeout(() => {
      if (commit) {
        homeMode = targetMode; catPage = 0;
        renderHome(root);            // свежая страница (правильная шапка и слушатели); очистит ленту
        root.style.overflowX = '';
        slide = null; incoming = null;
      } else {
        teardown(true);
      }
      resetLabel();
      sliding = false;
    }, 290);
  };
  const end = (x) => {
    if (!dragging) return;
    dragging = false;
    if (skip) return;
    if (dir !== 'h') { pager.style.transform = ''; return; }
    const dx = x - sx;
    if (!slide) { pager.style.transition = 'transform .24s ease'; pager.style.transform = 'translateX(0)'; return; }
    const commit = toIncome ? (dx < -W * 0.25) : (dx > W * 0.25);
    const targetMode = toIncome ? 'income' : 'expense';
    if (commit) finishSlide(toIncome ? -(W + gap) : 0, true, targetMode);
    else finishSlide(base, false, null);
  };
  // Переключение окна из меню заголовка «Расходы ⌄» — та же анимация, что у свайпа.
  root._switchMode = (target) => {
    if (sliding || slide || target === homeMode) return;
    if (!buildSlide(target)) return;
    void slide.offsetWidth;
    finishSlide(toIncome ? -(W + gap) : 0, true, target);
  };
  pager.addEventListener('touchstart', (e) => { skip = inCat(e.target); const p = e.changedTouches[0]; start(p.clientX, p.clientY); }, { passive: true });
  pager.addEventListener('touchmove', (e) => { const p = e.changedTouches[0]; move(p.clientX, p.clientY, e); }, { passive: false });
  pager.addEventListener('touchend', (e) => { const p = e.changedTouches[0]; end(p.clientX, p.clientY); }, { passive: true });
  pager.addEventListener('mousedown', (e) => {
    if (fromTouch()) return;
    skip = inCat(e.target);
    start(e.clientX, e.clientY);
    const mm = (ev) => move(ev.clientX, ev.clientY, ev);
    const mu = (ev) => { end(ev.clientX, ev.clientY); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
    window.addEventListener('mousemove', mm);
    window.addEventListener('mouseup', mu);
  });
}

// Свайп внутри зоны категорий — листание страниц категорий.
function attachCatSwipe(node, onPrev, onNext) {
  let sx = 0, sy = 0, tracking = false;
  const begin = (x, y) => { sx = x; sy = y; tracking = true; };
  const finish = (x, y) => {
    if (!tracking) return;
    tracking = false;
    const dx = x - sx, dy = y - sy;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) { if (dx < 0) onNext(); else onPrev(); }
  };
  node.addEventListener('touchstart', (e) => { const p = e.changedTouches[0]; begin(p.clientX, p.clientY); }, { passive: true });
  node.addEventListener('touchend', (e) => { const p = e.changedTouches[0]; finish(p.clientX, p.clientY); }, { passive: true });
  node.addEventListener('mousedown', (e) => { if (!fromTouch()) begin(e.clientX, e.clientY); });
  node.addEventListener('mouseup', (e) => finish(e.clientX, e.clientY));
}

// Зачёркнутый колокольчик (24×24): уведомление о лимите отключено. Просвет под
// черту уже вырезан в контуре — без маски, поэтому знак чёткий на любом фоне.
const BELL_OFF = '<path fill="currentColor" d="M12 2.2C11.1 2.2 10.4 2.9 10.4 3.8L10.4 4.3C9.76 4.46 9.18 4.71 8.64 5.03L19.79 16.57L18.3 14.2L18.3 10.3C18.3 7.4 16.4 5 13.6 4.3L13.6 3.8C13.6 2.9 12.9 2.2 12 2.2ZM5.78 9.26C5.73 9.6 5.7 9.95 5.7 10.3L5.7 14.2L4 16.9C3.5 17.7 4.1 18.7 5 18.7L14.9 18.7ZM9.5 19.9L14.5 19.9C14.5 21.17 13.38 22.2 12 22.2C10.62 22.2 9.5 21.17 9.5 19.9Z"/>' +
  '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M3.6 3.4L20.4 20.8"/>';

// Кольцо-индикатор лимита для шапки. muted=true — уведомление отключено до конца
// месяца: кольцо серое и не мигает, в центре вместо процента — зачёркнутый
// колокольчик (и до превышения лимита, и после).
function budgetRingSvg(ratio, muted) {
  const NS = 'http://www.w3.org/2000/svg';
  const size = 30, sw = 3, r = (size - sw) / 2, cx = size / 2, c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, ratio));
  // Цвет плавно «краснеет» по мере приближения к лимиту: спокойный зелёный →
  // жёлтый → оранжевый → красный (90%) → бордовый при превышении (мигает).
  let color = 'var(--text-3)';
  if (muted) color = 'var(--text-3)';
  else if (ratio >= 1) color = '#8E2224';
  else {
    const k = Math.min(1, clamped / 0.9);              // 0 … 1 к 90% лимита
    const hue = Math.round(140 * (1 - k));             // 140 (зелёный) → 0 (красный)
    const sat = Math.round(42 + 38 * k);               // ярче по мере приближения
    color = `hsl(${hue} ${sat}% 44%)`;
  }
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`); svg.setAttribute('width', size); svg.setAttribute('height', size);
  svg.setAttribute('class', 'budget-ring-svg' + (muted ? ' muted' : (ratio >= 1 ? ' over' : '')));
  const mk = (stroke, dash) => {
    const el2 = document.createElementNS(NS, 'circle');
    el2.setAttribute('cx', cx); el2.setAttribute('cy', cx); el2.setAttribute('r', r);
    el2.setAttribute('fill', 'none'); el2.setAttribute('stroke', stroke); el2.setAttribute('stroke-width', sw);
    if (dash) { el2.setAttribute('stroke-dasharray', dash); el2.setAttribute('stroke-linecap', 'round'); el2.setAttribute('transform', `rotate(-90 ${cx} ${cx})`); }
    return el2;
  };
  svg.appendChild(mk('var(--sep)'));
  svg.appendChild(mk(color, `${clamped * c} ${c}`));
  // В центре: уведомление отключено — зачёркнутый колокольчик, иначе процент
  // заполнения числом (без «%», чтобы помещалось): «75». Только до 99: с
  // превышением лимита числа нет — кольцо бордовое и мигает. 99,6% не округляем
  // до «100», чтобы не путать с превышением.
  if (muted) {
    const bell = document.createElementNS(NS, 'g');
    bell.setAttribute('class', 'ring-bell-off');
    bell.setAttribute('transform', 'translate(6.6 6.5) scale(.7)');
    bell.innerHTML = BELL_OFF;
    svg.appendChild(bell);
  } else if (ratio < 1) {
    const label = String(Math.min(99, Math.round(Math.max(0, ratio) * 100)));
    const txt = document.createElementNS(NS, 'text');
    txt.setAttribute('x', cx); txt.setAttribute('y', cx);
    txt.setAttribute('text-anchor', 'middle'); txt.setAttribute('dominant-baseline', 'central');
    txt.setAttribute('class', 'budget-ring-pct');
    txt.setAttribute('font-size', 11);
    txt.setAttribute('fill', color);
    txt.textContent = label;
    svg.appendChild(txt);
    svg.setAttribute('aria-label', label + '%');
  }
  return svg;
}

// Кружок без лимита: серый пунктир с «+» внутри — видно, что функция есть и на
// него можно нажать, чтобы задать лимит.
function budgetRingEmptySvg() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 26 26'); svg.setAttribute('width', 26); svg.setAttribute('height', 26);
  svg.setAttribute('class', 'budget-ring-svg ring-nolimit');
  svg.innerHTML = '<circle cx="13" cy="13" r="11.25" fill="none" stroke="var(--text-3)" stroke-width="2" stroke-dasharray="3.2 2.6"/>' +
    '<path d="M13 8.5v9M8.5 13h9" stroke="var(--text-3)" stroke-width="2.2" stroke-linecap="round"/>';
  return svg;
}

// SVG мусорной корзины с крышкой на «тыльной» стороне клавиши «0». Крышка
// (.trash-lid) открывается, когда плитку подносят к корзине (класс .trash-over).
const TRASH_CAN_SVG = `<svg class="trashcan" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 19 L16.5 38 Q16.7 40.5 19.2 40.5 L28.8 40.5 Q31.3 40.5 31.5 38 L33 19"/><path d="M21 24 V35" stroke-width="2"/><path d="M27 24 V35" stroke-width="2"/><g class="trash-lid"><path d="M12.5 19 H35.5"/><path d="M20.5 19 L21.5 15.5 H26.5 L27.5 19"/></g></svg>`;

// SVG карандаша на «тыльной» стороне клавиши «⌫»: после переворота карандаш
// «проводит» черту (.pencil-line). Плитка, брошенная сюда, открывает редактор.
const EDIT_PENCIL_SVG = `<svg class="pencil-ic" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g class="pencil-body"><path d="M29 12.5 L35.5 19 L20 34.5 L12.5 35.5 L13.5 28 Z"/><path d="M26 15.5 L32.5 22" stroke-width="2.2"/><path d="M13.5 28 L20 34.5" stroke-width="2"/></g><path class="pencil-line" d="M24 39 H37" pathLength="1"/></svg>`;

// Долгое нажатие (hold) на кнопку: короткий тап → onTap, удержание → onHold.
// Порог 350 мс; сдвиг пальца отменяет. Используется на клавише «.» (конвертер).
function attachHold(btn, onTap, onHold, delay = 350) {
  let timer = null, held = false, sx = 0, sy = 0, moved = false;
  const begin = (x, y) => {
    sx = x; sy = y; moved = false; held = false;
    timer = setTimeout(() => {
      held = true;
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch (e) {} }
      onHold();
    }, delay);
  };
  const track = (x, y) => { if (!moved && (Math.abs(x - sx) > 10 || Math.abs(y - sy) > 10)) { moved = true; clearTimeout(timer); } };
  const finish = () => { clearTimeout(timer); if (!held && !moved) onTap(); };
  btn.addEventListener('touchstart', (e) => { const p = e.changedTouches[0]; begin(p.clientX, p.clientY); }, { passive: true });
  btn.addEventListener('touchmove', (e) => { const p = e.changedTouches[0]; track(p.clientX, p.clientY); }, { passive: true });
  btn.addEventListener('touchend', finish, { passive: true });
  btn.addEventListener('touchcancel', () => clearTimeout(timer), { passive: true });
  btn.addEventListener('mousedown', (e) => {
    if (fromTouch()) return;
    begin(e.clientX, e.clientY);
    const mm = (ev) => track(ev.clientX, ev.clientY);
    const mu = () => { finish(); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
  });
}

// Короткий приятный сигнал подтверждения записи (два тона), только по настройке.
let _audioCtx = null;
function playSaveSound() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    _audioCtx = _audioCtx || new AC();
    const ctx = _audioCtx;
    if (ctx.state === 'suspended') ctx.resume();
    const now = ctx.currentTime;
    for (const [f, dt] of [[880, 0], [1320, 0.075]]) {  // A5 → E6
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      const t0 = now + dt;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.13, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      o.start(t0); o.stop(t0 + 0.18);
    }
  } catch (e) { /* звук недоступен — не критично */ }
}

// Короткий сигнал отказа (низкий «бип»), когда ввод отклонён (лимит цифр).
// Мягкий двухтоновый «динь-дон» — напоминание о запланированной операции.
// На iPhone звук возможен только после первого касания экрана в этом сеансе
// (ограничение iOS); вибрацию Safari на iPhone не поддерживает.
export function playReminderSound() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    _audioCtx = _audioCtx || new AC();
    const ctx = _audioCtx;
    if (ctx.state === 'suspended') ctx.resume();
    const now = ctx.currentTime;
    [[880, 0], [660, 0.18]].forEach(([f, dt]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(f, now + dt);
      o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.0001, now + dt);
      g.gain.exponentialRampToValueAtTime(0.16, now + dt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dt + 0.55);
      o.start(now + dt); o.stop(now + dt + 0.6);
    });
  } catch (e) { /* звук недоступен — не критично */ }
  if (navigator.vibrate) { try { navigator.vibrate([12, 60, 12]); } catch (e) {} }
}

function playRejectSound() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    _audioCtx = _audioCtx || new AC();
    const ctx = _audioCtx;
    if (ctx.state === 'suspended') ctx.resume();
    const now = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'square'; o.frequency.setValueAtTime(220, now); o.frequency.exponentialRampToValueAtTime(140, now + 0.14);
    o.connect(g); g.connect(ctx.destination);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.09, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
    o.start(now); o.stop(now + 0.19);
  } catch (e) { /* звук недоступен — не критично */ }
}

// Удаление операции из истории. По умолчанию спрашиваем подтверждение; если
// в настройках оно выключено — удаляем сразу, а на несколько секунд показываем
// «Удалено · Отменить» (защита от случайного свайпа). true — удалено.
// opts.before — что сделать после подтверждения, но до анимации (например,
// закрыть форму, чтобы строку было видно).
export async function deleteTrxFlow(trx, opts = {}) {
  const series = store.seriesById(trx.seriesId);
  let seriesChoice = null;
  if (series) {
    // Регулярный платёж: вопрос «только эта запись / отключить повтор» заменяет
    // обычное подтверждение.
    seriesChoice = await askSeriesDelete(trx);
    if (!seriesChoice) return false;
  }
  const ask = !series && store.getState().settings.confirmTrxDelete !== false;
  if (ask && !(await confirmDialog(t('confirm_delete')))) return false;
  if (opts.before) await opts.before();
  // Строка «улетает» и схлопывается — и только потом операция удаляется из
  // данных (перерисовка списка совпадает с уже схлопнутым видом, без скачка).
  await Promise.all(rowsOf(trx.id).map(animateRowOut));
  const copy = { ...trx };
  await store.deleteTransaction(trx.id);
  if (seriesChoice === 'all') { await store.removeSeries(series.id); return true; }
  if (!ask && !series) {
    actionToast(t('trx_deleted'), t('undo'), async () => {
      await store.restoreTransaction(copy);
      requestAnimationFrame(() => rowsOf(copy.id).forEach(animateRowIn));
    });
  }
  return true;
}

const rowsOf = (id) => [...document.querySelectorAll('.swipe-wrap[data-trx-id]')].filter((n) => n.dataset.trxId === String(id));
const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

// «Улёт» строки: плашка уходит влево за край с затуханием (красная «Удалить»
// гаснет), затем строка схлопывается по высоте — следующие плавно поднимаются
// и пристыковываются к предыдущей. Если это была единственная операция дня —
// схлопывается вся карточка дня вместе с заголовком.
function animateRowOut(wrap) {
  return new Promise((resolve) => {
    if (!wrap || !wrap.isConnected || !wrap.offsetHeight || reducedMotion()) { resolve(); return; }
    const content = wrap.querySelector('.swipe-content');
    const side = [...wrap.querySelectorAll('.swipe-actions, .swipe-comment')];
    const group = wrap.parentElement;
    const solo = !!(group && group.classList.contains('trx-group') && group.children.length === 1);
    const prev = solo ? group.previousElementSibling : null;
    const header = prev && prev.classList.contains('trx-day') ? prev : null;
    wrap.style.pointerEvents = 'none';
    // 1) улёт влево (быстрый разгон)
    if (content) {
      // Сначала заметно уезжает, гаснет уже «на выходе» (иначе пропадает на месте).
      content.style.transition = 'transform .28s cubic-bezier(.4,0,.7,.55), opacity .14s ease .14s';
      content.style.transform = 'translateX(-105%)';
      content.style.opacity = '0';
    }
    side.forEach((n) => { n.style.transition = 'opacity .16s ease'; n.style.opacity = '0'; });
    // 2) схлопывание по высоте — стартует, пока строка ещё доезжает
    const collapse = (node) => {
      const cs = getComputedStyle(node);
      node.style.height = node.offsetHeight + 'px';
      node.style.marginTop = cs.marginTop; node.style.marginBottom = cs.marginBottom;
      node.style.overflow = 'hidden';
      void node.offsetHeight;
      node.style.transition = 'height .26s cubic-bezier(.3,.7,.4,1), margin .26s cubic-bezier(.3,.7,.4,1), opacity .2s ease, border-width .26s';
      node.style.height = '0px'; node.style.marginTop = '0px'; node.style.marginBottom = '0px';
      node.style.borderBottomWidth = '0px';
      if (node !== wrap) node.style.opacity = '0';
    };
    setTimeout(() => {
      collapse(solo ? group : wrap);
      if (header) collapse(header);
    }, 200);
    setTimeout(resolve, 200 + 270);
  });
}

// Обратное движение для «Отменить»: строка раскрывается по высоте, плашка
// въезжает слева на своё место.
function animateRowIn(wrap) {
  if (!wrap || !wrap.isConnected || reducedMotion()) return;
  const content = wrap.querySelector('.swipe-content');
  const h = wrap.offsetHeight;
  wrap.style.overflow = 'hidden'; wrap.style.height = '0px';
  if (content) { content.style.transition = 'none'; content.style.transform = 'translateX(-105%)'; content.style.opacity = '0'; }
  void wrap.offsetHeight;
  wrap.style.transition = 'height .26s cubic-bezier(.3,.7,.4,1)';
  wrap.style.height = h + 'px';
  setTimeout(() => {
    if (content) {
      content.style.transition = 'transform .3s cubic-bezier(.2,.8,.3,1), opacity .25s ease';
      content.style.transform = ''; content.style.opacity = '';
    }
  }, 120);
  setTimeout(() => { wrap.style.height = ''; wrap.style.transition = ''; wrap.style.overflow = ''; if (content) content.style.transition = ''; }, 480);
}

// Визуальное подтверждение записи: зелёная галочка-пульс в центре нажатой
// плитки (живёт на body, поэтому переживает перерисовку главного экрана).
function flashSaved(rect, catId) {
  // Накрываем саму плитку (без подписи) той же формы — скруглённый квадрат
  // с тем же радиусом — полупрозрачным белым с галочкой по центру; плавно
  // проявляется и чуть дольше затухает.
  const node = el('.save-flash', { 'aria-hidden': 'true', html:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 L9 17 L4 12"/></svg>' });
  node.style.left = Math.round(rect.left) + 'px';
  node.style.top = Math.round(rect.top) + 'px';
  node.style.width = Math.round(rect.width) + 'px';
  node.style.height = Math.round(rect.height) + 'px';
  node.style.borderRadius = Math.round(rect.width * 0.22) + 'px';
  document.body.appendChild(node);
  requestAnimationFrame(() => node.classList.add('on'));
  // Подпись плитки участвует в нажатии тихо: короткий «кивок» — чуть
  // увеличивается и на миг окрашивается в зелёный цвет галочки. Экран к этому
  // моменту уже перерисован, поэтому ищем подпись у новой плитки.
  if (catId) requestAnimationFrame(() => {
    const name = document.querySelector(`.cat-chip[data-cat-id="${CSS.escape(String(catId))}"] .cat-name`);
    if (!name) return;
    name.classList.remove('name-pop'); void name.offsetWidth; name.classList.add('name-pop');
    setTimeout(() => name.classList.remove('name-pop'), 600);
  });
  setTimeout(() => node.remove(), 950);
  if (navigator.vibrate) { try { navigator.vibrate(15); } catch (e) {} }
  if (store.getState().settings.soundFeedback) playSaveSound();
}

// Вычисление «ленты» калькулятора с учётом приоритета умножения над сложением.
// parts: [{v, op}], tail — текущее набираемое число (последний операнд).
// tail — набираемое число; null — его нет (оператор «висит» в конце и игнорируется:
// «2 ×» = 2, а не 2 × 0). Результат округляется до копеек (0.1 + 0.2 = 0.3).
function evalTape(parts, tail) {
  const hasTail = tail != null;
  const values = parts.map((p) => p.v).concat(hasTail ? [tail] : []);
  const ops = parts.map((p) => p.op).slice(0, hasTail ? parts.length : Math.max(0, parts.length - 1));
  if (!values.length) return 0;
  const nums = [values[0]];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i] === '×') nums[nums.length - 1] *= values[i + 1];
    else nums.push(values[i + 1]);
  }
  return Math.round(nums.reduce((a, b) => a + b, 0) * 100) / 100;
}

function fixModeLabelWidth(label) {
  const cs = getComputedStyle(label);
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.font};letter-spacing:${cs.letterSpacing}`;
  document.body.appendChild(probe);
  let w = 0;
  for (const k of ['expense', 'income']) { probe.textContent = t(k); w = Math.max(w, probe.getBoundingClientRect().width); }
  probe.remove();
  const after = getComputedStyle(label, '::after');
  const chip = parseFloat(after.width) || 0;
  const gap = parseFloat(cs.columnGap) || 0;
  label.style.minWidth = Math.ceil(w + gap + chip) + 'px';
}
// Поворот экрана / смена ширины: шрифт заголовка может поменяться (узкий экран).
let modeWidthResizeHooked = false;
function hookModeLabelResize() {
  if (modeWidthResizeHooked) return;
  modeWidthResizeHooked = true;
  window.addEventListener('resize', () => {
    const l = document.getElementById('mode-label');
    if (l && l.textContent) fixModeLabelWidth(l);
  });
}

export function renderHome(root) {
  clear(root);
  root.classList.remove('fit-mode');
  const base = store.baseCurrency();
  const settings = store.getState().settings;
  const isExpense = homeMode === 'expense';
  const split = settings.splitHistory !== false;
  const scope = split ? homeMode : null;

  // Шапка: метка окна (цветом сектора) + компактный баланс. При построении
  // «встречной» страницы для свайпа шапку не трогаем (suppressHeader).
  if (!suppressHeader) {
  const modeLabel = document.getElementById('mode-label');
  if (modeLabel) { modeLabel.textContent = isExpense ? t('expense') : t('income'); modeLabel.className = isExpense ? 'expense' : 'income'; }
  // Ширина заголовка — по более длинному из «Расходы»/«Доходы» (+ стрелка):
  // слово прижато влево, а баланс, кольцо и настройки справа стоят на месте
  // при смене окна (и при свайпе).
  if (modeLabel) { fixModeLabelWidth(modeLabel); hookModeLabelResize(); }
  const headBalance = document.getElementById('head-balance');
  if (headBalance) {
    headBalance.style.display = '';
    clear(headBalance);
    headBalance.append(
      el('.hb-label', { text: t('balance') }),
      el('.hb-value', { text: money(Math.round(store.currentBalance()), base) }),
    );
    // Значок 🕓 с числом наступивших, но не подтверждённых операций (их суммы в
    // балансе ещё нет). Тап — снова спросить «Записать?».
    const due = store.duePending().length;
    if (due) {
      const badge = el('button.hb-due', { type: 'button', 'aria-label': t('pending_badge_t', { n: due }), title: t('pending_badge_t', { n: due }) }, [
        el('span', { 'aria-hidden': 'true', text: '🕓' }), el('span.hb-due-n', { text: String(due) }),
      ]);
      badge.classList.add(store.getState().settings.pendingVisual === 'glow' ? 'rem-glow' : 'rem-wave');
      badge.addEventListener('click', (e) => { e.stopPropagation(); promptDuePending(); });
      headBalance.appendChild(badge);
    }
    // Длинный баланс (миллионы) не помещается в шапку рядом с «Расходы ⌄» —
    // шрифт суммы уменьшается ровно настолько, чтобы всё встало в строку.
    const fitHeadBalance = () => {
      const hdr = document.getElementById('header');
      const v = headBalance.querySelector('.hb-value');
      if (!hdr || !v || !headBalance.isConnected) return;
      v.style.fontSize = '';
      // «Не помещается» — правая кнопка заходит в правый отступ шапки.
      const padR = parseFloat(getComputedStyle(hdr).paddingRight) || 0;
      const lastBtn = document.getElementById('settings-btn');
      const over = () => {
        const edge = hdr.getBoundingClientRect().right - padR + 0.5;
        const r = (lastBtn && lastBtn.offsetParent ? lastBtn : headBalance).getBoundingClientRect().right;
        return r > edge || hdr.scrollWidth > hdr.clientWidth + 0.5;
      };
      const shrink = () => {
        let fs = parseFloat(getComputedStyle(v).fontSize) || 15;
        while (over() && fs > 11) { fs -= 0.5; v.style.fontSize = fs + 'px'; }
      };
      v.textContent = money(Math.round(store.currentBalance()), base);
      shrink();
      // Даже мелким шрифтом не помещается (десятки миллионов) — тысячи с «К».
      if (over()) {
        v.style.fontSize = '';
        v.textContent = compactMoney(Math.round(store.currentBalance()), base, t('thousand_k'));
        shrink();
      }
    };
    fitHeadBalance();
    requestAnimationFrame(fitHeadBalance);
    // Тап по балансу → «Аналитика» (быстрый доступ к статистике из шапки).
    headBalance.classList.add('tappable');
    headBalance.onclick = () => document.dispatchEvent(new CustomEvent('go-section', { detail: 'analytics' }));
  }

  // Сигнал лимита: круг-индикатор между меткой окна и балансом. Оранжевый ≥80%,
  // красный ≥90%, бордовый пульсирующий при превышении. Тап → «Бюджеты».
  const ringHost = document.getElementById('budget-ring');
  if (ringHost) {
    clear(ringHost);
    const bs = store.budgetOverallStatus();
    // Кружок на главном экране всегда: без лимита — серый с «+» (тап →
    // «Бюджеты», где лимит задаётся); с лимитом — цветной с процентом.
    // При отключённом уведомлении — серый с зачёркнутым колокольчиком.
    ringHost.style.display = '';
    ringHost.classList.toggle('no-limit', !bs.has);
    ringHost.setAttribute('aria-label', bs.has ? t('tab_budgets') : t('set_limit'));
    ringHost.title = bs.has ? t('tab_budgets') : t('set_limit');
    ringHost.appendChild(bs.has ? budgetRingSvg(bs.ratio, bs.muted) : budgetRingEmptySvg());
    ringHost.onclick = () => document.dispatchEvent(new CustomEvent('go-section', { detail: 'budgets' }));
  }
  } // /suppressHeader

  const pager = el('.pager.home-pager', { class: isExpense ? 'expense-mode' : 'income-mode' });

  // --- Табло суммы ---
  const amountEl = el('.entry-amount');
  // «Лента» слагаемых (кнопка +): на всю ширину, прижата вправо — конец
  // (набираемое число и итог) виден всегда, начало уходит за левый край.
  const tapeText = el('span.entry-tape-text');
  const tapeEl = el('.entry-tape', { 'aria-hidden': 'true' }, [tapeText]);
  // Валюта ввода — барабан рядом с суммой: по умолчанию текущая («ходовая»);
  // свайп вверх/вниз (или тап) выбирает другую валюту для ЭТОЙ записи. После
  // записи барабан возвращается к текущей валюте.
  const wheel = wheelCurrencies();
  if (entryCurOverride && !wheel.includes(entryCurOverride)) entryCurOverride = null;
  const entryCur = () => entryCurOverride || store.currentCurrency();
  const symOf = (c) => (CURRENCIES[c] && CURRENCIES[c].symbol) || c;
  const numEl = el('span.entry-num');
  const drum = buildCurrencyDrum(wheel, entryCur(), (c) => {
    entryCurOverride = c === store.currentCurrency() ? null : c;
    renderAmount();
  });
  amountEl.append(numEl);
  const decSep = () => (1.1).toLocaleString(locale()).replace(/[0-9]/g, '') || '.';
  const fmtNum = (n) => n.toLocaleString(locale(), { maximumFractionDigits: 2 });
  // Строка выражения: как только есть оператор, показывает всё выражение вживую,
  // включая набираемое число и итог: «2 + 3 = 5».
  const renderTape = () => {
    if (sumParts.length) {
      const expr = sumParts.map((p) => `${fmtNum(p.v)} ${p.op}`).join(' ');
      const tail = entryDigits ? ' ' + dispOf(entryDigits) : '';
      const total = entryDigits && parseFloat(entryDigits) > 0 ? ' = ' + fmtNum(evalTape(sumParts, parseFloat(entryDigits))) : '';
      const full = expr + tail + total;
      tapeText.textContent = full;
      tapeEl.classList.add('show');
      // Не помещается — начало уходит влево под мягкое затухание у края.
      tapeEl.classList.toggle('over', tapeText.offsetWidth > tapeEl.clientWidth);
    } else {
      tapeText.textContent = '';
      tapeEl.classList.remove('show', 'over');
    }
  };
  // Число так, как его набирают: разряды + десятичный разделитель (в т.ч. «2,»).
  const dispOf = (digits) => {
    if (!digits) return '0';
    const [ip, fp] = digits.split('.');
    // Ведущие нули видны, пока число правят курсором («20 000» без двойки —
    // «0 000»): форматируем с «1» впереди и убираем её вместе с разделителем.
    const s = ip.length > 1 && ip[0] === '0'
      ? parseInt('1' + ip, 10).toLocaleString(locale()).slice(1).replace(/^[^\p{Nd}]+/u, '')
      : (parseInt(ip || '0', 10) || 0).toLocaleString(locale());
    return digits.indexOf('.') >= 0 ? s + decSep() + (fp || '') : s;
  };
  // Число рисуем по символам: у каждого — позиция в entryDigits «после него»
  // (для разделителя разрядов — как у предыдущей цифры). По ним тап ставит
  // курсор между цифрами, а мигающая черта рисуется в нужном месте.
  const renderNum = (disp) => {
    clear(numEl);
    if (entryCaret != null && entryCaret >= entryDigits.length) entryCaret = null;
    if (!entryDigits) { numEl.textContent = disp; return; }
    const ds = decSep();
    let raw = 0, caretPlaced = entryCaret === 0;
    if (caretPlaced) numEl.appendChild(el('span.entry-caret', { 'aria-hidden': 'true' }));
    for (const ch of disp) {
      if (/\p{Nd}/u.test(ch)) raw++;
      else if (ch === ds && entryDigits.indexOf('.') >= 0 && raw === entryDigits.indexOf('.')) raw++;
      numEl.appendChild(el('span.entry-ch', { text: ch, 'data-after': raw }));
      if (!caretPlaced && entryCaret != null && raw === entryCaret) {
        numEl.appendChild(el('span.entry-caret', { 'aria-hidden': 'true' }));
        caretPlaced = true;
      }
    }
  };
  // Тап (или ведение пальцем) по числу — курсор в ближайший промежуток между
  // символами. Тап правее последней цифры — курсор снова в конце (скрыт).
  const caretFromX = (x) => {
    const chs = [...numEl.querySelectorAll('.entry-ch')];
    if (!chs.length) return;
    let pos = 0;
    for (const c of chs) {
      const r = c.getBoundingClientRect();
      if (x > r.left + r.width / 2) pos = Number(c.dataset.after); else break;
    }
    const next = pos >= entryDigits.length ? null : pos;
    if (next !== entryCaret) { entryCaret = next; renderAmount(); }
  };
  // Как на iPhone: курсор появляется по чуть более долгому касанию числа
  // (≈0,35 с, лёгкий щелчок-вибро), затем его можно вести пальцем — свайп
  // страниц в это время не срабатывает. Короткий тап убирает курсор в конец.
  // Барабан валюты не затрагивается.
  attachLongPress(amountEl, {
    filter: (tg) => !drum.el.contains(tg),
    onFire: (x) => { if (entryDigits) { amountEl.classList.add('caret-hold'); caretFromX(x); } },
    onMove: (x) => { if (entryDigits) caretFromX(x); },
    onEnd: () => {
      amountEl.classList.remove('caret-hold');
      if (entryCaret == null) { dropLeadingZeros(); renderAmount(); }
    },
    onTap: () => { if (entryCaret != null) { entryCaret = null; dropLeadingZeros(); renderAmount(); } },
  });
  // Сумма занимает место слева от плиток (валюта и «+») и прижата к ним вправо,
  // как на калькуляторе. Длинные числа уменьшаем, чтобы влезали в одну строку.
  const fitAmount = (L) => {
    amountEl.style.fontSize = '';
    if (!amountEl.isConnected || !amountEl.clientWidth) {
      amountEl.style.fontSize = L > 13 ? '28px' : L > 11 ? '32px' : L > 9 ? '37px' : '';
      return;
    }
    let fs = parseFloat(getComputedStyle(amountEl).fontSize) || 42;
    while (numEl.scrollWidth > amountEl.clientWidth - 2 && fs > 22) { fs -= 2; amountEl.style.fontSize = fs + 'px'; }
  };
  const renderAmount = () => {
    // Экран обновился, пока держали кнопку, — это табло уже убрано, рисуем на новом.
    if (!amountEl.isConnected && !suppressHeader && paintEntry && paintEntry !== renderAmount) { paintEntry(); return; }
    const disp = dispOf(entryDigits);
    const full = disp + ' ' + symOf(entryCur());
    renderNum(disp);
    fitAmount(full.length);
    amountEl.classList.toggle('zero', (parseFloat(entryDigits) || 0) <= 0 && !sumParts.length);
    drum.layout(false);
    renderTape();
    applyOpMode();
  };
  // Сигнал отказа ввода (превышен лимит цифр): дрожание + вибро + звук (по настройке).
  const rejectInput = () => {
    amountEl.classList.remove('shake'); void amountEl.offsetWidth; amountEl.classList.add('shake');
    setTimeout(() => amountEl.classList.remove('shake'), 400);
    if (navigator.vibrate) { try { navigator.vibrate([10, 35, 10]); } catch (e) {} }
    if (store.getState().settings.soundFeedback) playRejectSound();
  };

  // --- Клавиатура (без подтверждения — запись по тапу на категорию).
  // Точка «.» слева от нуля — для дробных сумм (до 2 знаков после точки). ---
  const keypad = el('.entry-keypad');
  // Правка закончена (курсор ушёл в конец) — ведущие нули больше не нужны:
  // «0500» → «500», «0 000» → пусто.
  const dropLeadingZeros = () => {
    entryDigits = entryDigits.replace(/^0+(?=\d)/, '');
    if (entryDigits === '0') entryDigits = '';
  };
  // Нормализация после вставки/удаления в середине: «.5» → «0.5», курсор
  // сдвигается вместе с текстом. После вставки убираем ведущие нули СЛЕВА от
  // курсора («0|15»); нули справа от него и после удаления остаются: стёрли
  // двойку в «20 000» — видно «0 000», набрали 1 — «10 000».
  const normalizeEntry = (inserted) => {
    let c = entryCaret;
    while (inserted && c > 0 && entryDigits.length > 1 && entryDigits[0] === '0' && entryDigits[1] !== '.') {
      entryDigits = entryDigits.slice(1); c--;
    }
    if (entryDigits[0] === '.') { entryDigits = '0' + entryDigits; if (c != null) c++; }
    if (entryDigits === '0.' && c === 0) c = null;
    entryCaret = c != null && c < entryDigits.length ? c : null;
  };
  // Если поле суммы ушло за верхний край (экран прокручен вниз, к истории),
  // при нажатии клавиши экран плавно «опускается» ровно настолько, чтобы сумма
  // (и строка выражения над ней) снова была видна. Если видна — ничего не делаем.
  let revealRaf = 0;
  const revealAmount = () => {
    if (!root || !(root.scrollTop > 0)) return;
    const nodes = [tapeEl, amountEl].filter((n) => n && n.isConnected && n.offsetHeight);
    if (!nodes.length) return;
    const top = Math.min(...nodes.map((n) => n.getBoundingClientRect().top));
    const need = (root.getBoundingClientRect().top + 10) - top;   // >0 — сумма скрыта
    if (need <= 0) return;
    cancelAnimationFrame(revealRaf);
    const from = root.scrollTop, to = Math.max(0, from - need), t0 = performance.now(), DUR = 240;
    const ease = (k) => 1 - Math.pow(1 - k, 3);
    const step = (now) => {
      const k = Math.min(1, (now - t0) / DUR);
      root.scrollTop = from + (to - from) * ease(k);
      if (k < 1) revealRaf = requestAnimationFrame(step);
    };
    revealRaf = requestAnimationFrame(step);
  };
  const pressDigit = (d) => {
    revealAmount();
    if (entryDigits.replace('.', '').length >= 8) { rejectInput(); return; }  // не больше 8 цифр
    const dot = entryDigits.indexOf('.');
    if (entryCaret == null) {
      if (dot >= 0 && entryDigits.length - dot - 1 >= 2) return;   // максимум 2 знака после точки
      entryDigits = (entryDigits === '0' ? '' : entryDigits) + d;
    } else {
      // Вставка в позицию курсора (в дробной части — не больше 2 знаков).
      if (dot >= 0 && entryCaret > dot && entryDigits.length - dot - 1 >= 2) { rejectInput(); return; }
      entryDigits = entryDigits.slice(0, entryCaret) + d + entryDigits.slice(entryCaret);
      entryCaret++;
      normalizeEntry(true);
    }
    renderAmount();
  };
  const pressDot = () => {
    revealAmount();
    if (entryDigits.indexOf('.') >= 0) return;
    if (entryCaret == null) {
      entryDigits = (entryDigits === '' ? '0' : entryDigits) + '.';
    } else {
      // Точка в середине: после неё должно остаться не больше 2 цифр.
      if (entryDigits.length - entryCaret > 2) { rejectInput(); return; }
      entryDigits = entryDigits.slice(0, entryCaret) + '.' + entryDigits.slice(entryCaret);
      entryCaret++;
      normalizeEntry(true);
    }
    renderAmount();
  };
  // Кнопка «+»/«×»: складываем/умножаем несколько сумм в одну операцию.
  // Текущее число уходит в «ленту» с текущим оператором, поле обнуляется под
  // следующее. Оператор («+» либо «×») переключается долгим нажатием кнопки.
  const pressOp = () => {
    revealAmount();
    const v = parseFloat(entryDigits);
    if (!(v > 0)) return;
    sumParts.push({ v, op: opMode });
    entryDigits = ''; entryCaret = null;
    renderAmount();
  };
  // Backspace: одно нажатие — один последний элемент. Сперва цифры набираемого
  // числа; если оно пустое — только оператор, а предыдущее число снова становится
  // набираемым (его можно дальше стирать по цифре или дописать).
  const del = () => {
    revealAmount();
    if (entryDigits && entryCaret != null) {
      // Курсор внутри числа: стираем цифру слева от него.
      if (entryCaret === 0) return;
      entryDigits = entryDigits.slice(0, entryCaret - 1) + entryDigits.slice(entryCaret);
      entryCaret--;
      normalizeEntry();
    } else if (entryDigits) entryDigits = entryDigits.slice(0, -1);
    else if (sumParts.length) {
      const last = sumParts.pop();
      entryDigits = String(last.v);
      opMode = last.op;
    }
    renderAmount();
  };
  // Долгое нажатие «⌫» — быстро очистить всё «схлопыванием» (без резкого сброса).
  // Данные стираем сразу, до анимации: если экран в этот момент обновится, на нём
  // будет ноль. Раньше на новом экране оставалось уже стёртое число, и следующие
  // удержания его не убирали — стирать было «нечего».
  const fastDelete = () => {
    const empty = !entryDigits && !sumParts.length;
    entryDigits = ''; entryCaret = null; sumParts = []; opMode = '+';
    if (empty) { renderAmount(); return; }
    amountEl.classList.add('collapsing');
    setTimeout(() => { renderAmount(); amountEl.classList.remove('collapsing'); }, 180);
  };
  // Клавиши 1–3 — двусторонние: если сумма уже набрана и плитку категории
  // «взяли» долгим нажатием, они переворачиваются в «Ежедневно / Еженедельно /
  // Ежемесячно». Плитка, брошенная на одну из них, записывает операцию и сразу
  // включает повтор. (Подпись тыльной стороны — через CSS, textContent = цифра.)
  const REC_KEYS = { 1: 'day', 2: 'week', 3: 'month' };
  const recKeys = [];
  ['1', '2', '3', '4', '5', '6', '7', '8', '9'].forEach((n) => {
    const per = REC_KEYS[n];
    if (!per) { keypad.appendChild(el('button.key', { type: 'button', text: n, onClick: () => pressDigit(n) })); return; }
    const key = el('button.key.key-rec', { type: 'button', 'aria-label': n, dataset: { rec: per }, onClick: () => pressDigit(n) }, [
      el('.key0-inner', {}, [
        el('.key0-front', { text: n }),
        el('.key0-back.key-rec-back', { 'aria-hidden': 'true', dataset: { label: t('rec_lbl_' + per) } }, [recIcon(15)]),
      ]),
    ]);
    recKeys.push(key);
    keypad.appendChild(key);
  });
  // Клавиша «.»: короткий тап — десятичная точка; долгое нажатие — конвертер
  // валют. Значок ⇄ в углу подсказывает, что у кнопки есть второе действие.
  const dotKey = el('button.key.key-dot', { type: 'button', text: '.', 'aria-label': '.' });
  // Вертикальный значок конвертера, одной колонкой: $ сверху, под ним две
  // закруглённые стрелки (вниз $→€ и вверх €→$), € снизу. Крупный, но тусклее точки.
  dotKey.appendChild(el('.key-dot-badge', { 'aria-hidden': 'true', html:
    '<svg viewBox="0 0 26 48" fill="none" aria-hidden="true">' +
    '<text x="13" y="15" text-anchor="middle" font-size="17" font-weight="700" fill="currentColor" font-family="-apple-system,system-ui,sans-serif">$</text>' +
    '<g stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
    '<path d="M10 20 V30"/><path d="M7.4 27.4 L10 30 L12.6 27.4"/>' +
    '<path d="M16 30 V20"/><path d="M13.4 22.6 L16 20 L18.6 22.6"/>' +
    '</g>' +
    '<text x="13" y="45" text-anchor="middle" font-size="17" font-weight="700" fill="currentColor" font-family="-apple-system,system-ui,sans-serif">€</text>' +
    '</svg>' }));
  // Долгое нажатие — конвертер сразу с набранной суммой (итог выражения) и её валютой.
  attachHold(dotKey, pressDot, () => {
    const tail = parseFloat(entryDigits) || 0;
    const v = sumParts.length ? evalTape(sumParts, tail) : tail;
    openConverter(v > 0 ? { amount: v, currency: entryCur() } : {});
  });
  keypad.appendChild(dotKey);
  // Клавиша «0»: в режиме перемещения переворачивается на тыльную сторону —
  // мусорную корзину с крышкой (перетаскивание категории сюда её удаляет).
  const zeroKey = el('button.key.key-zero', { type: 'button', 'aria-label': '0', onClick: () => pressDigit('0') }, [
    el('.key0-inner', {}, [
      el('.key0-front', { text: '0' }),
      el('.key0-back', { 'aria-hidden': 'true', html: TRASH_CAN_SVG }),
    ]),
  ]);
  keypad.appendChild(zeroKey);
  // Клавиша «⌫»: в режиме перемещения переворачивается вместе с «0» — на тыльной
  // стороне карандаш. Перетаскивание категории сюда открывает её редактор.
  const delKey = el('button.key.key-del', { type: 'button', 'aria-label': t('delete') }, [
    el('.key0-inner', {}, [
      el('.key0-front', { text: '⌫' }),
      el('.key0-back', { 'aria-hidden': 'true', html: EDIT_PENCIL_SVG }),
    ]),
  ]);
  attachHold(delKey, del, fastDelete, 400);   // тап — минус цифра; удержание 0.4с — очистить всё
  keypad.appendChild(delKey);

  const commit = async (categoryId, opts = {}) => {
    const tail = entryDigits ? (parseFloat(entryDigits) || 0) : null;
    const v = evalTape(sumParts, tail);   // «лента» с учётом × перед +
    if (v <= 0) { amountEl.classList.add('shake'); setTimeout(() => amountEl.classList.remove('shake'), 400); return false; }
    entryDigits = ''; entryCaret = null; sumParts = []; opMode = '+';
    const cat = store.categoryById(categoryId);
    // Валюта операции: выбранная барабаном (явный выбор важнее всего), иначе —
    // своя у категории, иначе — текущая. Барабан после записи — к текущей.
    let cur = entryCurOverride || (cat && cat.currency) || store.currentCurrency();
    entryCurOverride = null;
    let rate = store.rateToBase(cur);
    // Курса нет — пробуем загрузить онлайн. Если не вышло (офлайн), не пишем в
    // чужой валюте (иначе 1:1 — доллары превратились бы в рубли): пишем в основной.
    if (rate == null && await ensureRate(cur)) rate = store.rateToBase(cur);
    if (rate == null) { cur = base; rate = 1; }
    const saved = await store.saveTransaction({ type: homeMode, amount: v, currency: cur, rate, categoryId, date: dateISO(), note: '' });
    // saveTransaction → подписка → renderHome (табло сбрасывается, история обновляется)
    if (opts.period) {
      // Плитку бросили на «Ежедневно / Еженедельно / Ежемесячно» — сразу повтор.
      const sr = await store.makeSeriesFromTrx(saved, opts.period);
      toast(t('rec_on_toast', { date: formatDate(sr.nextDate, { day: 'numeric', month: 'short' }) }));
    } else {
      // Похоже на ежемесячный платёж (был месяц назад) — предложим повтор.
      setTimeout(() => maybeSuggestSeries(saved), 700);
    }
    return true;
  };

  // --- Категории: 2 ряда по 4 (8 на страницу). Позиции АБСОЛЮТНЫЕ (по slot =
  // order): каждая категория стоит на своём месте, пустые ячейки — «+». Перенос/
  // удаление оставляют пустые места, ничего автоматически не сдвигая. ---
  const cats = store.categoriesByType(homeMode);
  const bySlot = new Map();
  let maxSlot = -1;
  for (const c of cats) { const s = c.order || 0; bySlot.set(s, c); if (s > maxSlot) maxSlot = s; }
  // +1 — чтобы после последней занятой всегда была хотя бы одна пустая ячейка «+».
  const pages = Math.max(1, Math.ceil((maxSlot + 2) / CATS_PER_PAGE));
  if (catPage >= pages) catPage = 0;
  // Добавление новой категории в конкретную (нажатую) свободную ячейку.
  const openAdd = (slot) => openCategoryEditor(null, () => {}, homeMode, slot);

  const catViewport = el('.cat-viewport');
  const catTrack = el('.cat-track');

  // Перетаскивание иконок для смены порядка (долгое нажатие «отрывает» иконку,
  // тащим на место другой — они меняются местами). Пока карточка «взята»,
  // карусель категорий не листается (dragActive). Короткий тап — запись.
  let dragActive = false;
  // Визуальное сопровождение режима перемещения: затемнение экрана (кроме самих
  // категорий) + лёгкая «дрожь» остальных плиток, как в режиме редактирования
  // домашнего экрана iOS. Вибро — при старте (работает на Android; на iOS
  // Vibration API недоступен).
  const reorderDim = el('.reorder-dim');
  pager.appendChild(reorderDim);
  // Корзина живёт на «тыльной» стороне клавиши «0»: при входе в режим клавиша
  // переворачивается (CSS по body.reordering), при наведении плитки крышка
  // открывается (.trash-over), при выходе — крышка захлопывается и клавиша
  // разворачивается обратно.
  const enterReorder = () => {
    // Сумма набрана — клавиши 1–3 станут целями повтора.
    keypad.classList.toggle('rec-drop', !!(entryDigits || sumParts.length));
    document.body.classList.add('reordering');
    requestAnimationFrame(() => reorderDim.classList.add('on'));
  };
  const exitReorder = () => {
    document.body.classList.remove('reordering');
    reorderDim.classList.remove('on');
    zeroKey.classList.remove('trash-over');
    zeroKey.style.removeProperty('--trash-red');
    delKey.classList.remove('edit-over');
    delKey.style.removeProperty('--edit-hot');
    keypad.classList.remove('rec-drop');
    recKeys.forEach((k) => k.classList.remove('rec-over'));
  };
  const overRec = (x, y) => {
    if (!document.body.classList.contains('reordering') || !keypad.classList.contains('rec-drop')) return null;
    const pad = 4;
    return recKeys.find((k) => { const r = k.getBoundingClientRect(); return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad; }) || null;
  };
  const overEdit = (x, y) => {
    if (!document.body.classList.contains('reordering')) return false;
    const r = delKey.getBoundingClientRect();
    const pad = 12;
    return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
  };
  const overTrash = (x, y) => {
    if (!document.body.classList.contains('reordering')) return false;
    const r = zeroKey.getBoundingClientRect();
    const pad = 12;
    return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
  };
  // Плавное «нагревание» целей по расстоянию между плиткой и клавишей: касание
  // (зазор 0) = 100%, 100px и дальше → 0%. Корзина краснеет, карандаш — синеет.
  const heatOf = (key, cr) => {
    const r = key.getBoundingClientRect();
    const dx = Math.max(0, r.left - cr.right, cr.left - r.right);
    const dy = Math.max(0, r.top - cr.bottom, cr.top - r.bottom);
    return Math.max(0, Math.min(1, (100 - Math.hypot(dx, dy)) / 100));
  };
  const paintHeat = (chip) => {
    const cr = chip.getBoundingClientRect();
    zeroKey.style.setProperty('--trash-red', String(heatOf(zeroKey, cr)));
    delKey.style.setProperty('--edit-hot', String(heatOf(delKey, cr)));
  };
  // Демонстрация для вводного тура: та же картина, что при долгом нажатии
  // (режим перемещения, «0» → корзина, «⌫» → карандаш, плитка поднята), но
  // плиткой «водит» тур, а не палец. Ничего не меняет в данных.
  let demoChip = null, demoGhost = null;
  catViewport.__reorderDemo = {
    enter(chip) {
      this.reset();
      demoChip = chip;
      chip.classList.add('dragging');
      demoGhost = el('.cat-chip.cat-add.cat-add-ghost', {}, [el('.cat-add-plus', { text: '+' })]);
      Object.assign(demoGhost.style, { left: chip.offsetLeft + 'px', top: chip.offsetTop + 'px', width: chip.offsetWidth + 'px', height: chip.offsetHeight + 'px', opacity: '0' });
      chip.parentElement.appendChild(demoGhost);
      chip.style.transition = 'transform .2s ease';
      chip.style.transform = 'scale(1.12)';
      enterReorder();
      // Как будто сумма набрана: клавиши 1–3 переворачиваются в «повтор».
      keypad.classList.add('rec-drop');
    },
    // Сдвиг плитки от её ячейки (px). Тур подводит плитку вплотную ПОД клавишу
    // (не накрывая её, чтобы корзину/карандаш было видно), поэтому «цель
    // захвачена» здесь — касание (100% нагрева), а не центр плитки над клавишей.
    move(dx, dy) {
      const chip = demoChip; if (!chip) return;
      chip.style.transition = 'none';
      chip.style.transform = `translate(${dx}px, ${dy}px) scale(1.12)`;
      if (demoGhost) demoGhost.style.opacity = String(Math.min(1, Math.max(Math.abs(dx) / (chip.offsetWidth || 1), Math.abs(dy) / (chip.offsetHeight || 1))));
      paintHeat(chip);
      const cr = chip.getBoundingClientRect();
      zeroKey.classList.toggle('trash-over', heatOf(zeroKey, cr) >= 1);
      delKey.classList.toggle('edit-over', heatOf(delKey, cr) >= 1);
      // Клавиша 1/2/3 под плиткой (касание; из нескольких — ближайшая по x).
      const ccx = cr.left + cr.width / 2;
      let best = null, bd = Infinity;
      for (const k of recKeys) {
        if (heatOf(k, cr) < 1) continue;
        const r = k.getBoundingClientRect(), d = Math.abs(r.left + r.width / 2 - ccx);
        if (d < bd) { bd = d; best = k; }
      }
      recKeys.forEach((k) => k.classList.toggle('rec-over', k === best));
    },
    reset() {
      if (demoChip) { demoChip.classList.remove('dragging'); demoChip.style.transition = ''; demoChip.style.transform = ''; demoChip = null; }
      if (demoGhost) { demoGhost.remove(); demoGhost = null; }
      if (document.body.classList.contains('reordering')) exitReorder();
    },
  };
  // Удаление категории через корзину. Если она занята в операциях — предлагаем
  // выбор: удалить только категорию (историю сохранить) или удалить всё.
  const handleTrash = async (c) => {
    if (store.categoryInUse(c.id)) {
      const choice = await choiceDialog(t('category_in_use'), [
        { label: t('delete_keep_history'), value: 'keep' },
        { label: t('delete_all'), value: 'all', danger: true },
        { label: t('cancel'), value: null },
      ]);
      if (choice === 'keep') await store.archiveCategory(c.id);
      else if (choice === 'all') await store.deleteCategoryWithData(c.id);
      return;
    }
    if (await confirmDialog(t('delete_category_q', { name: store.categoryName(c) }))) {
      await store.deleteCategory(c.id);
    }
  };
  const attachChipDrag = (chip, cat) => {
    chip.dataset.catId = cat.id;
    let timer = null, sx = 0, sy = 0, moved = false, dragging = false, longFired = false;
    let startPage = 0, lastX = 0, lastY = 0, edgeDir = 0, edgeTimer = null;
    // Прокрутка экрана на момент взятия плитки: если экран сдвигается (авто-
    // опускание к корзине), плитку компенсируем на ту же величину — под пальцем.
    let scroll0 = 0, revealRaf = 0;
    const scrollComp = () => scroll0 - (root.scrollTop || 0);
    // «Призрак» пустой ячейки с плюсиком на месте, откуда «взята» плитка.
    let ghost = null;
    const removeGhost = () => { if (ghost) { ghost.remove(); ghost = null; } };
    // Прозрачность контура растёт пропорционально смещению плитки от её ячейки:
    // 1% пути = 1% видимости, 100% — когда плитка полностью покинула ячейку
    // (сместилась на свою ширину по горизонтали или высоту по вертикали).
    const updateGhost = () => {
      if (!ghost) return;
      const w = catViewport.offsetWidth || 1;
      const dx = (lastX - sx) + (catPage - startPage) * (w + CAT_PAGE_GAP);
      const dy = lastY - sy;
      const cw = chip.offsetWidth || 1, ch = chip.offsetHeight || 1;
      const frac = Math.min(1, Math.max(Math.abs(dx) / cw, Math.abs(dy) / ch));
      ghost.style.opacity = String(frac);
    };
    // Плавное покраснение корзины по расстоянию между плиткой и корзиной:
    // касание (зазор 0) = 100%, 10px → 90%, …, 100px и дальше → 0% (белая).
    const updateTrash = () => {
      if (!document.body.classList.contains('reordering')) return;
      paintHeat(chip);
    };
    const clearTargets = () => {
      catViewport.querySelectorAll('.cat-chip.drop-target').forEach((x) => x.classList.remove('drop-target'));
      zeroKey.classList.remove('trash-over');
      delKey.classList.remove('edit-over');
      recKeys.forEach((k) => k.classList.remove('rec-over'));
    };
    // Что под пальцем: корзина / карандаш / повтор (1–3) / другая плитка
    // (обмен) / пустая ячейка (в конец).
    const resolveDrop = (x, y) => {
      if (overTrash(x, y)) return { kind: 'trash' };
      if (overEdit(x, y)) return { kind: 'edit' };
      const rk = overRec(x, y);
      if (rk) return { kind: 'rec', el: rk, period: rk.dataset.rec };
      const e = document.elementFromPoint(x, y);
      const c = e && e.closest && e.closest('.cat-chip');
      if (!c || c === chip) return null;
      if (c.classList.contains('cat-add')) return { kind: 'empty', el: c };
      if (c.dataset.catId) return { kind: 'chip', el: c };
      return null;
    };
    const highlight = (x, y) => {
      clearTargets();
      const d = resolveDrop(x, y);
      if (!d) return null;
      if (d.kind === 'trash') zeroKey.classList.add('trash-over');
      else if (d.kind === 'edit') delKey.classList.add('edit-over');
      else if (d.kind === 'rec') d.el.classList.add('rec-over');
      else d.el.classList.add('drop-target');
      return d;
    };
    // Позиция «взятой» плитки. Смещение (catPage-startPage)*w компенсирует
    // прокрутку карусели при автолистании, чтобы плитка оставалась под пальцем.
    const setPos = (anim) => {
      const w = catViewport.offsetWidth || 1;
      chip.style.transition = anim ? 'transform .26s cubic-bezier(.32,.72,0,1)' : 'none';
      chip.style.transform = `translate(${(lastX - sx) + (catPage - startPage) * (w + CAT_PAGE_GAP)}px, ${lastY - sy - scrollComp()}px) scale(1.12)`;
      updateGhost();
      updateTrash();
    };
    const clearEdge = () => { clearTimeout(edgeTimer); edgeTimer = null; edgeDir = 0; };
    // Насколько плитка «скрылась» за краем зоны категорий (>20% ширины → лист).
    const checkEdge = () => {
      const vp = catViewport.getBoundingClientRect();
      const r = chip.getBoundingClientRect();
      const thr = r.width * 0.2;
      if (vp.left - r.left > thr) return -1;   // за левым краем → предыдущая страница
      if (r.right - vp.right > thr) return 1;   // за правым краем → следующая
      return 0;
    };
    const fireEdge = () => {
      const dir = edgeDir; edgeTimer = null;
      const target = catPage + dir;
      if (dir === 0 || target < 0 || target >= pages) { edgeDir = 0; return; }
      catPage = target;
      applyTrack(true);
      setPos(true);   // синхронно с лентой — плитка визуально «стоит» под пальцем
      highlight(lastX, lastY);
      // Пока палец удерживается у края и есть куда листать — продолжаем.
      if (checkEdge() === dir && catPage + dir >= 0 && catPage + dir < pages) {
        edgeTimer = setTimeout(fireEdge, 450);
      } else { edgeDir = 0; }
    };
    const armEdge = () => {
      const e = pages > 1 ? checkEdge() : 0;
      if (e === edgeDir) return;
      clearTimeout(edgeTimer); edgeTimer = null; edgeDir = e;
      if (e !== 0) edgeTimer = setTimeout(fireEdge, 350);
    };
    const startDrag = () => {
      dragging = true; dragActive = true; longFired = true; startPage = catPage;
      chip.classList.add('dragging'); enterReorder();
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
      // Контур «+» на освобождаемой ячейке (под самой плиткой). Координаты —
      // относительно .cat-page (у неё position: relative), трансформы плитки
      // на offsetLeft/Top не влияют, поэтому это её «родная» позиция.
      removeGhost();
      ghost = el('.cat-chip.cat-add.cat-add-ghost', {}, [el('.cat-add-plus', { text: '+' })]);
      ghost.style.left = chip.offsetLeft + 'px';
      ghost.style.top = chip.offsetTop + 'px';
      ghost.style.width = chip.offsetWidth + 'px';
      ghost.style.height = chip.offsetHeight + 'px';
      chip.parentElement.appendChild(ghost);
      scroll0 = root.scrollTop || 0;
      setPos(false);
      revealTrash();
    };
    // Если клавиша «0» (корзина) скрыта за верхним краем, плавно опускаем экран
    // ровно настолько, чтобы она стала видна (+ небольшой отступ). Плитка при
    // этом остаётся под пальцем (см. scrollComp в setPos).
    const revealTrash = () => {
      cancelAnimationFrame(revealRaf);
      const top = root.getBoundingClientRect().top;
      const need = (top + 10) - zeroKey.getBoundingClientRect().top;   // >0 — скрыта
      if (need <= 0 || !(root.scrollTop > 0)) return;
      const from = root.scrollTop, to = Math.max(0, from - need), t0 = performance.now(), DUR = 260;
      const ease = (k) => 1 - Math.pow(1 - k, 3);
      const step = (now) => {
        if (!dragging) return;
        const k = Math.min(1, (now - t0) / DUR);
        root.scrollTop = from + (to - from) * ease(k);
        setPos(false);
        highlight(lastX, lastY);
        if (k < 1) revealRaf = requestAnimationFrame(step);
      };
      revealRaf = requestAnimationFrame(step);
    };
    const down = (x, y) => { sx = x; sy = y; lastX = x; lastY = y; moved = false; dragging = false; longFired = false; timer = setTimeout(startDrag, 350); };
    const move = (x, y, e) => {
      if (!dragging) { if (Math.abs(x - sx) > 10 || Math.abs(y - sy) > 10) { moved = true; clearTimeout(timer); } return; }
      if (e && e.cancelable) e.preventDefault();
      lastX = x; lastY = y;
      setPos(false);
      const d = highlight(x, y);
      if (d && (d.kind === 'trash' || d.kind === 'edit' || d.kind === 'rec')) clearEdge(); else armEdge();
    };
    const up = (x, y) => {
      clearTimeout(timer); clearEdge(); cancelAnimationFrame(revealRaf);
      if (dragging) {
        const d = resolveDrop(x, y);
        chip.classList.remove('dragging'); chip.style.transition = ''; chip.style.transform = ''; clearTargets();
        removeGhost();
        exitReorder();
        dragging = false; setTimeout(() => { dragActive = false; }, 60);
        if (d && d.kind === 'rec') {
          const r = (chip.querySelector('.cat-emoji') || chip).getBoundingClientRect();
          commit(cat.id, { period: d.period }).then((ok) => { if (ok) flashSaved(r, cat.id); });
        }
        else if (d && d.kind === 'trash') handleTrash(cat);
        else if (d && d.kind === 'edit') openCategoryEditor(cat, () => {});
        else if (d && d.kind === 'chip') store.reorderCategorySwap(homeMode, cat.id, d.el.dataset.catId);
        else if (d && d.kind === 'empty') store.moveCategoryToSlot(homeMode, cat.id, parseInt(d.el.dataset.slot, 10) || 0);
        return;
      }
      if (!moved && !longFired) {
        // Обратная связь об успешной записи — галочка-пульс на нажатой плитке
        // (+ вибро, + звук по настройке). Rect берём до перерисовки.
        // Вспышка — только по самой плитке (без подписи); подпись «кивает» отдельно.
        const r = (chip.querySelector('.cat-emoji') || chip).getBoundingClientRect();
        commit(cat.id).then((ok) => { if (ok) flashSaved(r, cat.id); });
      }
    };
    chip.addEventListener('touchstart', (e) => { const p = e.changedTouches[0]; down(p.clientX, p.clientY); }, { passive: true });
    chip.addEventListener('touchmove', (e) => { const p = e.changedTouches[0]; move(p.clientX, p.clientY, e); }, { passive: false });
    chip.addEventListener('touchend', (e) => { const p = e.changedTouches[0]; up(p.clientX, p.clientY); }, { passive: true });
    chip.addEventListener('mousedown', (e) => {
      if (fromTouch()) return;
      down(e.clientX, e.clientY);
      const mm = (ev) => move(ev.clientX, ev.clientY, ev);
      const mu = (ev) => { up(ev.clientX, ev.clientY); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
      window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
    });
  };
  for (let p = 0; p < pages; p++) {
    const grid = el('.cat-page');
    for (let i = 0; i < CATS_PER_PAGE; i++) {
      const slot = p * CATS_PER_PAGE + i;
      const c = bySlot.get(slot);
      if (c) {
        const badge = (c.currency && c.currency !== base)
          ? el('.cat-cur', { text: (CURRENCIES[c.currency] && CURRENCIES[c.currency].symbol) || c.currency }) : null;
        const chip = el('button.cat-chip', { type: 'button', style: { '--chip': c.color } },
          [catIcon(c), el('.cat-name', { text: store.categoryName(c) }), badge, store.categoryHasSeries(c.id) ? recBadge() : null]);
        // Тап — записать операцию; долгое нажатие — перетащить (сменить место,
        // в корзину на «0» — удалить, на карандаш на «⌫» — редактировать).
        attachChipDrag(chip, c);
        grid.appendChild(chip);
      } else {
        grid.appendChild(el('button.cat-chip.cat-add', { type: 'button', 'aria-label': t('add_category'), dataset: { slot: String(slot) }, onClick: () => openAdd(slot) }, [el('.cat-add-plus', { text: '+' })]));
      }
    }
    catTrack.appendChild(grid);
  }
  catViewport.appendChild(catTrack);
  const catDots = el('.cat-dots');
  const renderDots = () => { clear(catDots); if (pages > 1) for (let i = 0; i < pages; i++) catDots.appendChild(el('.cat-dot', { class: i === catPage ? 'active' : '' })); };
  const applyTrack = (animate) => {
    const w = catViewport.offsetWidth;
    catTrack.style.transition = animate ? 'transform .26s cubic-bezier(.32,.72,0,1)' : 'none';
    catTrack.style.transform = `translateX(${-catPage * (w + CAT_PAGE_GAP)}px)`;
    renderDots();
  };
  const catPager = el('.cat-pager', {}, [catViewport, catDots]);
  renderDots();
  requestAnimationFrame(() => applyTrack(false));

  // Карусель категорий (перетаскивание пальцем внутри зоны).
  let csx = 0, csy = 0, cdir = null, cdrag = false;
  const cStart = (x, y) => { if (dragActive) { cdrag = false; return; } csx = x; csy = y; cdir = null; cdrag = true; catTrack.style.transition = 'none'; };
  const cMove = (x, y, e) => {
    if (!cdrag || dragActive) return;
    const dx = x - csx, dy = y - csy;
    if (cdir === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) cdir = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
    if (cdir === 'h') {
      if (e && e.cancelable) e.preventDefault();
      const w = catViewport.offsetWidth;
      let pos = -catPage * (w + CAT_PAGE_GAP) + dx;
      const min = -(pages - 1) * (w + CAT_PAGE_GAP);
      if (pos > 0) pos *= 0.3; else if (pos < min) pos = min + (pos - min) * 0.3;
      catTrack.style.transform = `translateX(${pos}px)`;
    }
  };
  const cEnd = (x) => {
    if (!cdrag) return; cdrag = false;
    if (cdir !== 'h') return;
    const w = catViewport.offsetWidth, dx = x - csx;
    if (dx < -w * 0.2 && catPage < pages - 1) catPage++;
    else if (dx > w * 0.2 && catPage > 0) catPage--;
    applyTrack(true);
  };
  catPager.addEventListener('touchstart', (e) => { const p = e.changedTouches[0]; cStart(p.clientX, p.clientY); }, { passive: true });
  catPager.addEventListener('touchmove', (e) => { const p = e.changedTouches[0]; cMove(p.clientX, p.clientY, e); }, { passive: false });
  catPager.addEventListener('touchend', (e) => { const p = e.changedTouches[0]; cEnd(p.clientX); }, { passive: true });
  catPager.addEventListener('mousedown', (e) => {
    if (fromTouch()) return;
    cStart(e.clientX, e.clientY);
    const mm = (ev) => cMove(ev.clientX, ev.clientY, ev);
    const mu = (ev) => { cEnd(ev.clientX); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
  });

  // Кнопка «+» над «3» (по умолчанию, для правшей) либо над «1» (настройка).
  const plusLeft = !!store.getState().settings.sumPlusLeft;
  const plusBtn = el('button.entry-plus', { type: 'button', 'aria-label': '+', html:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>' });
  // Короткий тап — применить текущий оператор; долгое нажатие — переключить
  // «+» ⇄ «×» (визуально знак «+» поворачивается на 45° и становится «×»).
  const applyOpMode = () => {
    plusBtn.classList.toggle('is-mul', opMode === '×');
    plusBtn.setAttribute('aria-label', opMode === '×' ? '×' : '+');
  };
  attachHold(plusBtn, pressOp, () => {
    opMode = opMode === '×' ? '+' : '×';
    // Оператор уже «висит» в конце («2 +», число ещё не набрано) — меняем именно
    // его, иначе «2 +» → долгое нажатие «×» → «3» считалось бы как 2 + 3.
    if (!entryDigits && sumParts.length) sumParts[sumParts.length - 1].op = opMode;
    renderAmount();
  });
  // Строка суммы (v2.46): белая карточка [сумма | колёсико валюты] и рядом
  // кнопка «+» той же высоты. При «+ слева» плюс стоит слева от карточки.
  // Режим для левши: колёсико валюты — слева в карточке, рядом с «+».
  const cardDiv = el('span.entry-card-div', { 'aria-hidden': 'true' });
  const card = el('.entry-card', {}, plusLeft ? [drum.el, cardDiv, amountEl] : [amountEl, cardDiv, drum.el]);
  const amountRow = el('.entry-amount-row' + (plusLeft ? '.plus-left' : ''), {},
    plusLeft ? [plusBtn, card] : [card, plusBtn]);
  pager.append(el('.entry-block' + (plusLeft ? '.plus-left' : ''), {}, [tapeEl, amountRow, keypad]), catPager);
  requestAnimationFrame(() => { if (amountEl.isConnected) { fitAmount(0); drum.layout(false); } });

  // --- Мини-история. Число строк управляется настройкой «Подгонять историю
  // под экран»: ВКЛ — сколько помещается до низа экрана; ВЫКЛ — до «Максимум
  // строк» (список прокручивается). ---
  const list = store.sortedTransactions().filter((x) => (!split || x.type === homeMode) && !store.isPlannedHidden(x));
  const fit = settings.fitHistory !== false;
  const maxRows = Math.max(1, parseInt(settings.maxRows, 10) || 10);
  const histWrap = el('.mini-hist');
  // Строка над историей: слева «История» и месяц; справа — блок в рамке с
  // переключателем «основная ⇄ текущая валюта» (как выключатель света) и суммой
  // трат (в «Доходах» — поступлений) за текущий месяц в выбранной валюте.
  const [mFrom, mTo] = store.periodRange('month');
  // «Не учитывать избранное» — общий переключатель с историей (настройка histNoFav).
  const noFav = !!settings.histNoFav;
  const monthAll = store.transactionsInRange(mFrom, mTo).filter((x) => x.type === homeMode);
  let monthTx = noFav ? monthAll.filter((x) => !x.fav) : monthAll;
  const curCur = store.currentCurrency();
  const hasSwitch = curCur !== base;
  // Выбор «основная ⇄ текущая» у окон «Расходы» и «Доходы» независимый:
  // у каждого своя настройка (переключение в одном не меняет другое).
  const curKey = homeMode === 'income' ? 'histTotalCurIncome' : 'histTotalCur';
  const useCur = hasSwitch && settings[curKey] === 'current';
  // Сумма в валюте c: покупки в этой же валюте — как есть (точно), остальные —
  // через основную по курсу дня покупки и сегодняшнему курсу c.
  // «Сплит» (кнопка ½, общая с полной историей): число в комментарии делит
  // сумму, число с минусом вычитается — в итоге месяца остаётся своя доля.
  const splitOn = !!settings.histSplit;
  const share = (x) => (splitOn ? store.splitShare(x) : 1);
  const monthTotalIn = (c) => {
    if (c === base) return monthTx.reduce((sum, x) => sum + store.baseAmount(x) * share(x), 0);
    const r = store.rateToBase(c) || 1;
    return monthTx.reduce((sum, x) => sum + (x.currency === c ? Number(x.amount) || 0 : store.baseAmount(x) / r) * share(x), 0);
  };
  const monthLbl = formatDate(mFrom, { month: 'long' });
  const curLabel = (c) => (CURRENCIES[c] && CURRENCIES[c].symbol) || c;
  // Режим для левши: переключатель валют — у левого края окошка, сумма справа.
  const lefty = !!settings.sumPlusLeft;
  const totalBox = el('.hist-total-box', { class: (hasSwitch ? 'has-switch' : '') + (useCur ? ' on' : '') + (lefty ? ' lefty' : '') });
  // Сумма — две надписи в одной ячейке сетки (основная и текущая валюта), видна
  // одна: ширина блока = ширине более длинной, и при переключении он не
  // «раздувается». От миллиона — тысячи с «К» (8 452К ₹).
  const kLetter = t('thousand_k');
  const sumText = (c) => compactMoney(Math.round(monthTotalIn(c)), c, kLetter);
  const sumBase = el('span.hts-v.base', { text: sumText(base) });
  const sumCur = hasSwitch ? el('span.hts-v.cur', { text: sumText(curCur) }) : null;
  // Невидимые «призраки» — суммы с избранным (они не меньше): ширина блока
  // не меняется при нажатии звезды, и звезда рядом не сдвигается.
  const ghostText = (c) => { const keep = monthTx; monthTx = monthAll; const v = sumText(c); monthTx = keep; return v; };
  const sumEl = el('.hist-total-sum', {}, [sumBase, sumCur,
    el('span.hts-v.hts-ghost', { 'aria-hidden': 'true', text: ghostText(base) }),
    hasSwitch ? el('span.hts-v.hts-ghost', { 'aria-hidden': 'true', text: ghostText(curCur) }) : null]);
  const topRow = el('.hist-total-top');
  // Кнопка-звезда «Не учитывать избранное» (дубль переключателя над историей).
  // Нажата — звезда горит, кнопка «вдавлена»; отжата — звезда бледная, кнопка
  // приподнята тенью.
  const favCtl = favSwitch('favStarM', noFav, (on) => {
    // Избранные строки мини-истории сразу становятся полупрозрачными.
    for (const w of histWrap.querySelectorAll('.swipe-wrap')) {
      if (w.querySelector('.trx-icon-wrap.is-fav')) w.classList.toggle('fav-excluded', on);
    }
    // Сумма меняется сразу, настройка сохраняется после анимации.
    monthTx = on ? monthAll.filter((x) => !x.fav) : monthAll;
    sumBase.textContent = sumText(base);
    if (sumCur) sumCur.textContent = sumText(curCur);
    clearTimeout(totalBox._f);
    totalBox._f = setTimeout(() => store.setSetting('histNoFav', on), 260);
  });
  const favBox = favCtl.box;
  // Кнопка «½» — «Сплит», как в полной истории (общая настройка histSplit).
  const splitBox = splitSwitch(splitOn, (on) => { setTimeout(() => store.setSetting('histSplit', on), 180); }).box;
  if (hasSwitch) {
    const sw = el('button.hist-cur-switch', {
      type: 'button', role: 'switch', 'aria-checked': useCur ? 'true' : 'false',
      'aria-label': `${base} / ${curCur}`,
      onClick: () => {
        if (navigator.vibrate) { try { navigator.vibrate(8); } catch (e) {} }
        // Сразу «щёлкаем» бегунок и меняем сумму, сохраняем выбор после анимации.
        const on = !totalBox.classList.contains('on');
        totalBox.classList.toggle('on', on);
        sw.setAttribute('aria-checked', on ? 'true' : 'false');
        clearTimeout(totalBox._t);
        totalBox._t = setTimeout(() => store.setSetting(curKey, on ? 'current' : 'base'), 260);
      },
    }, [
      // Вертикальный переключатель: основная валюта сверху, текущая снизу,
      // бегунок ходит вверх/вниз напротив подписи.
      el('span.hcs-labels', {}, [
        el('span.hcs-label.left', { text: curLabel(base) }),
        el('span.hcs-label.right', { text: curLabel(curCur) }),
      ]),
      el('span.hcs-track.vert', {}, [el('span.hcs-knob')]),
    ]);
    topRow.append(sw);
  }
  if (hasSwitch) totalBox.appendChild(topRow);
  totalBox.appendChild(sumEl);
  const head = el('.mini-hist-head', {}, [
    el('.mini-hist-left', {}, [
      el('span.mini-hist-title', { text: t('history') }),
      el('span.mini-hist-month', { text: monthLbl }),
    ]),
    // Порядок как в полной истории: ⭐, затем ½.
    el('.hist-head-right', {}, [favBox, splitBox, totalBox]),
  ]);
  histWrap.appendChild(head);
  pager.appendChild(histWrap);

  root.appendChild(pager);
  attachPagerSwipe(pager, root);
  if (!suppressHeader) paintEntry = renderAmount;
  renderAmount();

  if (!list.length) {
    histWrap.appendChild(el('.mini-empty', { text: t('no_transactions') }));
    return;
  }

  const group = el('.trx-group');
  histWrap.appendChild(group);
  let shown = 0;
  if (fit && !suppressHeader) {
    // Показываем сколько помещается, но не меньше 5 последних (если замер даёт
    // мало из-за высокой клавиатуры — не оставляем пустое место). При построении
    // «встречной» страницы (suppressHeader) замер невозможен (узел вне DOM) —
    // используем простой лимит из ветки ниже.
    const vpBottom = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    const limitY = vpBottom - 10;
    const minShow = Math.min(5, list.length);
    for (const trx of list) {
      const row = renderRow(trx, base);
      group.appendChild(row);
      shown++;
      // Минимум (до 5) строк показываем всегда — даже если они ниже края экрана
      // (экран прокручивается). Раньше при 1–4 операциях (часто в «Доходах») на
      // небольших экранах последняя строка удалялась и история казалась пустой.
      if (shown > minShow && row.getBoundingClientRect().bottom > limitY) { group.removeChild(row); shown--; break; }
    }
  } else {
    for (const trx of list.slice(0, maxRows)) { group.appendChild(renderRow(trx, base)); shown++; }
  }
  if (list.length > shown) {
    // Кнопка «Развернуть историю» — под последней строкой списка.
    histWrap.appendChild(el('button.mini-more', { type: 'button', text: t('expand_history'), onClick: () => openSearch({ type: scope, title: t('history') }) }));
  }
}

// Группировка операций по дням: заголовок дня + карточка-группа со строками.
function renderGroupedRows(container, items, base) {
  let lastDate = null, group = null;
  const totals = dayTotals(items);
  for (const trx of items) {
    if (trx.date !== lastDate) {
      container.appendChild(dayHeader(trx.date, totals.get(trx.date), base));
      lastDate = trx.date;
      group = el('.trx-group');
      container.appendChild(group);
    }
    group.appendChild(renderRow(trx, base));
  }
}

// Ячейка суммы операции по текущему сценарию отображения валют:
//  • сценарий 1 (convertAll=false): крупно — в валюте операции; снизу мелко —
//    в основной валюте (если валюта операции отличается от основной);
//  • сценарий 2 (convertAll=true): крупно — в текущей валюте (с конвертацией);
//    снизу мелко — в основной (если текущая ≠ основной).
// Прошлые данные не меняются: у каждой операции своя валюта и сумма.
export function trxAmountNode(trx, opts = {}) {
  const base = store.baseCurrency();
  const sign = trx.type === 'income' ? 1 : -1;
  // «Сплит»: сверху — исходная сумма как есть, ниже мелко (цветом) — своя доля
  // в основной валюте: «/ 3 = 270 ₽», «− 600 = 400 ₽», а для суммы в другой
  // валюте — вместе с пересчётом: «809 ₽ / 3 = 270 ₽».
  const mark = opts.split ? store.splitMark(trx) : null;
  const baseVal = store.baseAmount(trx);
  let mainVal, mainCur, subText = null;
  if (store.getState().settings.convertAll) {
    mainCur = store.currentCurrency();
    mainVal = store.convertFromBase(baseVal, mainCur);
    if (mainCur !== base) subText = money(baseVal, base);
  } else {
    mainCur = trx.currency;
    mainVal = Number(trx.amount) || 0;
    if (trx.currency !== base) subText = money(baseVal, base);
  }
  // «Карта»: крупно — полная сумма, мелко — из чего она: «1 000 ₽ + 6 150 сум», а
  // в другой валюте — вместе с пересчётом (от сотни — без копеек): «150 000 Rp +
  // 6 150 сум = 870 ₽». Длинное переносится перед «+» и «=», чтобы название не
  // сжималось.
  const fee = cardText(trx);
  if (fee) subText = fee + (subText ? ' =\u00a0' + money(baseVal >= 100 ? Math.round(baseVal) : baseVal, base) : '');
  if (mark) {
    // Вычитание в своей валюте — с копейками, как записано; остальное — до целых.
    const round = mark.minus && trx.currency === base ? (v) => Math.round(v * 100) / 100 : (v) => Math.round(v);
    const whole = round(baseVal), part = round(baseVal * store.splitShare(trx));
    const op = mark.div ? `/ ${mark.div}` : `− ${round(whole - part).toLocaleString(locale())}`;
    subText = `${mainCur === base ? '' : money(whole, base) + ' '}${op} = ${money(part, base)}`;
  }
  return el('.trx-amount' + (mark ? '.split' : ''), {}, [
    el('.trx-amount-main', { class: trx.type, text: signedMoney(mainVal * sign, mainCur) }),
    subText ? el('.trx-amount-orig', { text: subText }) : null,
  ]);
}

// Кнопки истории «⭐ без избранного» и «½ сплит» — одни и те же на главном
// экране и в развёрнутой истории (вид, нажатие, подсказка). onToggle(on)
// вызывается после переключения; set(on) — выставить состояние без события.
export function favSwitch(gradId, on, onToggle) {
  const box = el('.hist-fav-box' + (on ? '.nofav' : ''));
  const sw = el('button.hist-fav-switch', {
    type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': t('fav_exclude'), title: t('fav_exclude'),
    html: `<svg class="hfs-star" viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE27A"/><stop offset="1" stop-color="#FFB300"/></linearGradient></defs><path d="M12.00 1.90 L14.47 9.50 L22.46 9.50 L16.00 14.20 L18.47 21.80 L12.00 17.10 L5.53 21.80 L8.00 14.20 L1.54 9.50 L9.53 9.50Z" fill="url(#${gradId})" stroke="#D08A00" stroke-width="1" stroke-linejoin="round"/></svg>`,
    onClick: () => {
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (e) {} }
      const v = !box.classList.contains('nofav');
      set(v);
      onToggle(v);
    },
  });
  const set = (v) => { box.classList.toggle('nofav', !!v); sw.setAttribute('aria-checked', v ? 'true' : 'false'); };
  box.appendChild(sw);
  return { box, set };
}
export function splitSwitch(on, onToggle) {
  const sw = el('button.hist-fav-switch.hist-split-switch' + (on ? '.on' : ''), {
    type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': t('split_btn'), title: t('split_btn'),
    html: '<span class="split-ic" aria-hidden="true"><sup>1</sup>⁄<sub>2</sub></span>',
    onClick: () => {
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (e) {} }
      const v = !sw.classList.contains('on');
      set(v);
      toast(t(v ? 'split_on' : 'split_off'));
      onToggle(v);
    },
  });
  const set = (v) => { sw.classList.toggle('on', !!v); sw.setAttribute('aria-checked', v ? 'true' : 'false'); };
  return { box: el('.hist-fav-box', {}, [sw]), set };
}

// Строка истории — одна и та же на главном и в развёрнутой истории.
export function historyRow(trx, opts = {}) {
  const cat = store.categoryById(trx.categoryId);
  // Архивная категория (удалена из меню, но история сохранена) — иконка и имя
  // остаются, с маленькой оранжевой точкой-пометкой на углу иконки.
  const archived = !!(cat && cat.archived);
  const iconNode = archived
    ? el('.trx-icon-wrap', {}, [catIcon(cat, 'trx-icon'), el('.trx-archived-dot', { 'aria-label': t('archived_category') })])
    : catIcon(cat, 'trx-icon');
  const content = el('.trx-row' + pendingClass(trx), {}, [
    iconNode,
    el('.trx-main', {}, [
      el('.trx-title', { text: cat ? store.categoryName(cat) : '—' }),
      ...noteAndPending(trx),
    ]),
    trxAmountNode(trx, { split: opts.split != null ? opts.split : !!store.getState().settings.histSplit }),
  ]);
  const wrap = wrapSwipeRow(content, trx);
  if (opts.noFav != null) wrap.classList.toggle('fav-excluded', !!(opts.noFav && trx.fav));
  return wrap;
}
function renderRow(trx) { return historyRow(trx); }

// Звёздочка «Избранное»: правильная пятиконечная (r/R = 0.382), мягкий жёлтый
// градиент, тонкий золотой контур; небольшая тень — в CSS.
const FAV_STAR_SVG = '<svg viewBox="0 0 24 24"><defs><linearGradient id="favStarG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE27A"/><stop offset="1" stop-color="#FFB300"/></linearGradient></defs><path d="M12.00 1.90 L14.47 9.50 L22.46 9.50 L16.00 14.20 L18.47 21.80 L12.00 17.10 L5.53 21.80 L8.00 14.20 L1.54 9.50 L9.53 9.50Z" fill="url(#favStarG)" stroke="#D08A00" stroke-width="1" stroke-linejoin="round"/></svg>';

// Одновременно открыт только один ряд.
let closeOpenSwipe = null;
// Закрыть его, сохранив набранный комментарий. Зовём перед каждой перерисовкой:
// раньше поле исчезало с экрана вместе с текстом, который ещё не записан.
export function closeSwipe() { if (closeOpenSwipe) closeOpenSwipe(); }
// Приложение свернули посреди набора — записать набранное, поле остаётся открытым.
export function saveOpenNote() { if (closeOpenSwipe) closeOpenSwipe.save(); }

// Пока курсор в поле комментария, экран от фоновых изменений (курсы, проверка раз в
// минуту) не перерисовываем — не обрываем набор. Обновится, когда поле закроют.
let refreshAfterNote = false;
export function noteTyping() {
  const a = document.activeElement;
  if (!a || !a.classList.contains('swipe-note-input')) return false;
  return (refreshAfterNote = true);
}

// Комментарии, которые ещё записываются в базу (id → текст): строка показывает их сразу.
const savingNotes = new Map();

// Оборачивает строку истории в свайп-контейнер: строка выдвигается единой
// плашкой — влево показывается кнопка удаления (шириной со слово «Удалить»),
// вправо — поле комментария (остаётся «хвост», чтобы потянуть обратно).
// Реакция ТОЛЬКО на долгое нажатие (→ редактирование); короткий тап ничего
// не делает, чтобы исключить случайные нажатия. Никаких всплывающих окон.
export function wrapSwipeRow(content, trx) {
  content.classList.add('swipe-content');
  const delBtn = el('button.swipe-del', { type: 'button', text: t('delete') });
  // Будущая запланированная — рядом с «Удалить» кнопка «Скрыть» (до её дня).
  const canHide = !!trx.pending && trx.date > dateISO();
  const hideBtn = canHide ? el('button.swipe-hide', { type: 'button', text: t('hide_planned_btn') }) : null;
  const del = el('.swipe-actions', {}, [hideBtn, delBtn]);
  const noteInput = el('input.swipe-note-input', { type: 'text', placeholder: t('note_ph'), value: trx.note || '' });
  const comment = el('.swipe-comment', {}, [noteInput]);
  const wrap = el('.swipe-wrap', { dataset: { trxId: String(trx.id) } }, [comment, del, content]);
  // Показана «на несколько секунд» (только что создана, а запланированные
  // скрываются) — по истечении уходит той же анимацией, что и удаление.
  const hideAt = store.plannedHideAt(trx);
  if (hideAt) setTimeout(() => { if (wrap.isConnected) animateRowOut(wrap).then(() => store.refresh()); }, hideAt - Date.now());
  // «Не учитывать избранное» включено — избранная операция полупрозрачная.
  if (trx.fav && store.getState().settings.histNoFav) wrap.classList.add('fav-excluded');

  // Избранное: звёздочка на углу иконки категории (~80% на иконке, чуть выходит
  // за её край). Ставится/снимается двойным тапом по строке.
  let favHolder = content.querySelector('.trx-icon-wrap');
  const iconEl = favHolder ? null : content.querySelector('.trx-icon');
  if (iconEl) { favHolder = el('.trx-icon-wrap'); iconEl.replaceWith(favHolder); favHolder.appendChild(iconEl); }
  if (favHolder) {
    favHolder.appendChild(el('span.trx-fav-star', { 'aria-hidden': 'true', html: FAV_STAR_SVG }));
    if (store.seriesById(trx.seriesId)) favHolder.appendChild(recBadge());
    favHolder.classList.toggle('is-fav', !!trx.fav);
  }
  let favTimer = null;
  const toggleFav = () => {
    trx.fav = !trx.fav;
    if (favHolder) {
      favHolder.classList.toggle('is-fav', trx.fav);
      favHolder.classList.remove('fav-pop'); void favHolder.offsetWidth;
      if (trx.fav) favHolder.classList.add('fav-pop');
    }
    if (navigator.vibrate) { try { navigator.vibrate(trx.fav ? [8, 40, 8] : 8); } catch (e) {} }
    if (store.getState().settings.histNoFav) wrap.classList.toggle('fav-excluded', trx.fav);
    // Сохраняем после анимации (сохранение перерисовывает экран).
    clearTimeout(favTimer);
    const val = trx.fav;
    favTimer = setTimeout(() => store.saveTransaction({ id: trx.id, fav: val }), 420);
  };

  const TAIL = 64;   // сколько строки остаётся видно справа, чтобы потянуть обратно
  const SPRING = 'transform .32s cubic-bezier(.34,1.36,.5,1)'; // пружинка с лёгким перелётом
  const EASE = 'transform .22s ease';
  let COMMENT_W = 0, DEL_W = 0;
  const measure = () => {
    COMMENT_W = Math.max(140, wrap.offsetWidth - TAIL);
    DEL_W = del.offsetWidth || 96;
    comment.style.width = COMMENT_W + 'px';
  };

  let openState = 0; // 0 закрыт, -1 удаление, 1 комментарий

  // Параллакс трёх слоёв: строка двигается на x; плашка комментария выезжает
  // слева синхронно (единая плашка), кнопка удаления — справа. Обе спрятаны за
  // краями, поэтому при свайпе влево комментарий не «просвечивает».
  const place = (x) => {
    if (!DEL_W) measure();
    content.style.transform = `translateX(${x}px)`;
    comment.style.transform = `translateX(${-COMMENT_W + Math.max(0, x)}px)`;
    del.style.transform = `translateX(${x < 0 ? DEL_W + x : DEL_W + 2}px)`;   // +2 — целиком за краем
  };
  const anim = (on) => { content.style.transition = comment.style.transition = del.style.transition = on || 'none'; };

  // Комментарий сохраняется сам, как только из поля вышли: тап по иконке, обратный
  // свайп, Enter, «Готово» на клавиатуре, касание в любом другом месте. Отдельная
  // кнопка-галочка не нужна. Текст в строке виден сразу, не дожидаясь записи в базу.
  let lastNote = trx.note || '';
  const commitNote = () => {
    const v = noteInput.value.trim();
    if (v === lastNote) return false;
    lastNote = v;
    savingNotes.set(trx.id, v);
    const main = content.querySelector('.trx-main');
    if (main) {
      main.querySelectorAll('.trx-note, .trx-pending').forEach((n) => n.remove());
      main.append(...noteAndPending(trx).filter(Boolean));
    }
    const done = () => { if (savingNotes.get(trx.id) === v) savingNotes.delete(trx.id); };
    store.saveTransaction({ id: trx.id, note: v }).then(
      (x) => { done(); cardPulse(trx, x); },
      (e) => { done(); store.refresh(); throw e; });   // не записалось — не показываем
    return true;
  };
  const closeFn = () => {
    openState = 0; anim(EASE); place(0);
    if (closeOpenSwipe === closeFn) closeOpenSwipe = null;
    if (document.activeElement === noteInput) noteInput.blur();
    const saved = commitNote();   // запись сама обновит экран
    if (refreshAfterNote) { refreshAfterNote = false; if (!saved) store.refresh(); }
  };
  closeFn.save = commitNote;
  const openDel = () => { if (closeOpenSwipe && closeOpenSwipe !== closeFn) closeOpenSwipe(); openState = -1; anim(SPRING); place(-DEL_W); closeOpenSwipe = closeFn; };
  const openComment = () => { if (closeOpenSwipe && closeOpenSwipe !== closeFn) closeOpenSwipe(); openState = 1; anim(SPRING); place(COMMENT_W); closeOpenSwipe = closeFn; setTimeout(() => { if (openState === 1) noteInput.focus(); }, 220); };

  delBtn.addEventListener('click', async (e) => { e.stopPropagation(); await deleteTrxFlow(trx); });
  if (hideBtn) hideBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    await animateRowOut(wrap);
    await store.hidePlanned(trx.id);
    toast(t('hidden_planned_toast'));
  });
  noteInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { noteInput.blur(); closeFn(); } });
  // Вышли из поля — строка закрывается. С небольшой паузой: если курсор тут же
  // вернулся в поле или палец ещё ведёт строку, не закрываем.
  const leave = () => {
    if (document.activeElement === noteInput) return;
    if (dragging) setTimeout(leave, 120);
    else if (openState === 1 || refreshAfterNote) closeFn();
  };
  noteInput.addEventListener('blur', () => setTimeout(leave, 60));
  // Диктовка и автозамена могут дописать слово, когда строка уже закрыта.
  noteInput.addEventListener('input', () => { if (openState !== 1) commitNote(); });

  // Демо-хук для онбординга: двигать плашку и читать ширины «Удалить»/«Комментарий»
  // синхронно с анимацией жеста (без изменения обычного поведения).
  wrap.__swipeDemo = {
    measure,
    move: (x) => { anim(false); place(x); },
    reset: () => { anim(EASE); place(0); },
    widths: () => ({ del: DEL_W, comment: COMMENT_W }),
  };

  // Резинка за пределами открытого положения (сопротивление у краёв).
  const clamp = (nx) => {
    if (nx > COMMENT_W) return COMMENT_W + (nx - COMMENT_W) * 0.25;
    if (nx < -DEL_W) return -DEL_W + (nx + DEL_W) * 0.25;
    return nx;
  };

  let sx = 0, sy = 0, dir = null, dragging = false, longFired = false, longTimer = null, startX = 0, onContent = false;
  let lastTapAt = 0, lastTapX = 0, lastTapY = 0;   // для двойного тапа (избранное)
  const DOUBLE_TAP_MS = 350, DOUBLE_TAP_PX = 30;
  let far = 0;               // как далеко палец уходил от места касания
  const TAP_PX = 20;         // при тапе он немного съезжает — это ещё тап
  const begin = (x, y, target) => {
    measure();
    sx = x; sy = y; dir = null; dragging = true; longFired = false; far = 0;
    // Касание видимой части строки (иконка/«хвост») — для закрытия тапом.
    onContent = !!(target && target.closest && target.closest('.swipe-content'));
    startX = openState === -1 ? -DEL_W : openState === 1 ? COMMENT_W : 0;
    anim(false);
    // Долгое нажатие → редактирование только для закрытой строки. Когда открыт
    // комментарий, касание поля ввода/кнопки не должно запускать таймер (чтобы
    // можно было спокойно печатать), но обратный свайп по всей плашке — закрывал.
    const interactive = !!(target && target.closest && target.closest('.swipe-note-input, .swipe-actions'));
    if (openState === 0 && !interactive) {
      longTimer = setTimeout(() => { longFired = true; dragging = false; closeFn(); openTransactionForm(trx); }, 500);
    }
  };
  const move = (x, y, e) => {
    if (!dragging) return;
    const dx = x - sx, dy = y - sy;
    far = Math.max(far, Math.hypot(dx, dy));
    if (dir === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) { dir = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v'; clearTimeout(longTimer); }
    if (dir === 'h') {
      if (e && e.cancelable) e.preventDefault();
      place(clamp(startX + dx));
    }
  };
  const end = (x) => {
    clearTimeout(longTimer);
    if (!dragging) return;
    dragging = false;
    // Вертикаль или короткий тап — ничего не делаем (защита от случайных
    // нажатий). Редактирование срабатывает только по долгому нажатию (выше).
    // Исключение: строка открыта (комментарий/удаление) — одиночный тап по её
    // видимой части (иконке) плавно возвращает её на место.
    if ((dir === null || far < TAP_PX) && openState !== 0 && onContent) { closeFn(); return; }
    // Двойной тап по закрытой строке — в избранное / из избранного.
    if (dir === null && openState === 0 && onContent) {
      // Второй тап — не позже 350 мс и рядом с первым (не дальше 30 px).
      const now = Date.now();
      if (now - lastTapAt < DOUBLE_TAP_MS && Math.hypot(sx - lastTapX, sy - lastTapY) < DOUBLE_TAP_PX) { lastTapAt = 0; toggleFav(); }
      else { lastTapAt = now; lastTapX = sx; lastTapY = sy; }
      return;
    }
    if (dir !== 'h') return;
    const moved = x - sx;
    // Магнит: доводим до ближайшего устойчивого положения.
    if (openState === 0) {
      if (moved < -DEL_W * 0.5) openDel();
      else if (moved > COMMENT_W * 0.4) openComment();
      else closeFn();
    } else if (openState === -1) {
      if (moved > DEL_W * 0.35) closeFn(); else openDel();
    } else {
      if (moved < -COMMENT_W * 0.25) closeFn(); else openComment();
    }
  };
  // Слушаем всю плашку (.swipe-wrap), а не только видимую строку: когда открыт
  // комментарий, обратный свайп работает по всей его области, а не только «за
  // иконку», и не «проваливается» в листание страницы.
  wrap.addEventListener('touchstart', (e) => { const p = e.changedTouches[0]; begin(p.clientX, p.clientY, e.target); }, { passive: true });
  wrap.addEventListener('touchmove', (e) => { const p = e.changedTouches[0]; move(p.clientX, p.clientY, e); }, { passive: false });
  wrap.addEventListener('touchend', (e) => { const p = e.changedTouches[0]; end(p.clientX); }, { passive: true });
  // Касание прервала система (звонок, шторка) — строка возвращается, где стояла.
  wrap.addEventListener('touchcancel', () => { clearTimeout(longTimer); if (dragging) { dragging = false; anim(EASE); place(startX); } }, { passive: true });
  wrap.addEventListener('mousedown', (e) => {
    if (fromTouch()) return;
    begin(e.clientX, e.clientY, e.target);
    const mm = (ev) => move(ev.clientX, ev.clientY, ev);
    const mu = (ev) => { end(ev.clientX); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
  });
  return wrap;
}

// Заголовок дня в истории: ─ Сегодня ─── 1 234 ₽ ─ (сумма без знака)
// Крайние линии фиксированной длины: дата — от левого края, сумма — от
// правого; тянется только средняя линия. Сумма — итог дня в основной валюте,
// без копеек (кроме сумм меньше 1), тем же шрифтом и цветом, что и дата.
export function dayHeader(iso, tot, base, opts = {}) {
  // tot — итог дня из dayTotals: { net, allPending } (или просто число).
  const net = typeof tot === 'number' ? tot : (tot ? tot.net : 0);
  const faded = !!(tot && tot.allPending);   // день только из запланированных
  const r = Math.abs(net) > 0 && Math.abs(net) < 1 ? Math.round(net * 100) / 100 : Math.round(net);
  // foldable — в конце линии стрелка «свернуть/развернуть день» (в истории).
  return el('.trx-day' + (faded ? '.pending' : '') + (opts.foldable ? '.foldable' : ''), {}, [
    el('span.trx-day-line'),
    el('span.trx-day-label', { text: dayLabel(iso) }),
    el('span.trx-day-line.mid'),
    el('span.trx-day-sum', { text: money(Math.abs(r), base) }),
    el('span.trx-day-line'),
    opts.foldable ? el('span.trx-day-fold', { 'aria-hidden': 'true', html: FOLD_CHEVRON }) : null,
  ]);
}

// Стрелка-треугольник сворачивания дня: вниз — день раскрыт, вправо — свёрнут.
export const FOLD_CHEVRON = '<svg viewBox="0 0 12 12"><path d="M2.2 4.1 L6 8.3 L9.8 4.1Z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';

// Итоги по дням (доходы со знаком «+», расходы со знаком «−»).
// День только из запланированных операций — заголовок тоже полупрозрачный.
// skipFav — «Не учитывать избранное»: избранные в сумму дня не входят (день
// только из них — заголовок тоже полупрозрачный).
export function dayTotals(items, opts = {}) {
  const m = new Map();
  for (const trx of items) {
    const d = m.get(trx.date) || { net: 0, allPending: true };
    if (opts.skipFav && trx.fav) { m.set(trx.date, d); continue; }
    const share = opts.split ? store.splitShare(trx) : 1;
    d.net += store.baseAmount(trx) * share * (trx.type === 'income' ? 1 : -1);
    if (!trx.pending) d.allPending = false;
    m.set(trx.date, d);
  }
  return m;
}

export function dayLabel(iso) {
  const today = dateISO();
  if (iso === today) return t('today');
  if (iso === addDays(today, -1)) return t('yesterday');
  if (iso === addDays(today, 1)) return t('tomorrow');
  return formatDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });
}

// Относительный день по смещению от сегодня (n > 0 — прошлое, n < 0 — будущее).
export function relDayText(n) {
  if (n === 0) return t('today');
  if (n === 1) return t('yesterday');
  if (n === 2) return t('day_before_yesterday');
  if (n === 7) return t('week_ago');
  if (n === -1) return t('tomorrow');
  if (n === -2) return t('day_after_tomorrow');
  if (n === -7) return t('in_week');
  if (n < 0) return t('in_days', { n: -n, d: daysWord(-n) });
  if (store.getState().settings.language === 'ru') return n + ' ' + daysWord(n) + ' назад';
  return t('days_ago').replace('%n', String(n));
}

// ---- Запланированные операции (дата в будущем) ----------------------------

// Классы строки: .pending (полупрозрачная, не в балансе); когда её день настал —
// .due и вид напоминания из настроек: .rem-wave (волна) или .rem-glow (подсветка).
export function pendingClass(trx) {
  if (!trx.pending) return '';
  if (trx.date > dateISO()) return '.pending';
  return '.pending.due.' + (store.getState().settings.pendingVisual === 'glow' ? 'rem-glow' : 'rem-wave');
}

// Строка-пометка под названием: «Запланировано · Завтра»; когда день настал —
// кнопка «✓ Записать».
// Строка под названием: заметка и, у будущего регулярного платежа, обратный
// отсчёт в той же строке («Мегафон · через 31 день») — высота как у остальных.
export function noteAndPending(trx) {
  const n = trx.pending ? daysBetween(trx.date, dateISO()) : 0;
  const note = savingNotes.has(trx.id) ? savingNotes.get(trx.id) : trx.note;
  if (trx.pending && n < 0 && store.seriesById(trx.seriesId)) {
    const left = relDayText(n).toLocaleLowerCase(locale());
    return [el('.trx-note.rec-note', { text: note ? note + ' · ' + left : left })];
  }
  return [note ? el('.trx-note', { text: note }) : null, pendingNode(trx)];
}

export function pendingNode(trx) {
  if (!trx.pending) return null;
  const n = daysBetween(trx.date, dateISO());
  if (n < 0 && store.seriesById(trx.seriesId)) return null;   // отсчёт — в строке заметки
  if (n < 0) {
    return el('.trx-pending', {}, [
      el('span.trx-pending-ic', { 'aria-hidden': 'true', text: '🕓' }),
      el('span', { text: t('pending_badge') + ' · ' + relDayText(n) }),
    ]);
  }
  const btn = el('button.trx-pending-btn', { type: 'button', text: '✓ ' + t('activate') });
  btn.addEventListener('click', (e) => { e.stopPropagation(); askPending(trx); });
  btn.title = t('pending_due');
  return el('.trx-pending.due', {}, [btn]);
}

// Вопрос по наступившей запланированной операции. Возвращает выбранное
// действие ('activate' | 'postpone' | 'delete') или null («Напомнить позже»).
export async function askPending(trx) {
  const cat = store.categoryById(trx.categoryId);
  const sum = money(Number(trx.amount) || 0, trx.currency);
  const what = (cat ? store.categoryName(cat) : '—') + ' — ' + sum + (trx.note ? ' · ' + trx.note : '');
  const day = dayLabel(trx.date).toLowerCase();
  const series = store.seriesById(trx.seriesId);
  // Порядок — «лестница» от самого частого и мягкого к самому крайнему:
  // записать → (с другой суммой) → отложить на часы → перенести на день → удалить.
  // У регулярного платежа — строка с правилом повтора и «Записать с другой
  // суммой» (счёт за связь или коммуналку бывает разным).
  const msg = t('pending_q', { day, what }) + (series ? '\n🔁 ' + seriesRule(series) : '');
  const v = await choiceDialog(msg, [
    { label: t('activate'), value: 'activate', primary: true },
    ...(series ? [{ label: '✎ ' + t('rec_other_sum'), value: 'edit' }] : []),
    { label: t('remind_later'), value: null },
    { label: t('postpone'), value: 'postpone' },
    { label: t('delete'), value: 'delete', danger: true },
  ]);
  if (v === 'activate') await store.activatePending(trx.id);
  else if (v === 'edit') openTransactionForm(trx, { confirmPending: true });
  else if (v === 'postpone') await store.postponePending(trx.id);
  else if (v === 'delete') {
    const c = series ? await askSeriesDelete(trx) : 'one';
    if (c) {
      await store.deleteTransaction(trx.id);
      if (c === 'all') await store.removeSeries(series.id);
    } else await snoozePending(trx.id);
  }
  else await snoozePending(trx.id);   // «Напомнить позже» или тап мимо окна
  return v;
}

// «Напомнить позже»: этот платёж не спрашиваем REMIND_SNOOZE_H часов (раньше
// вопрос возвращался при каждой ежеминутной проверке и каждом открытии
// приложения). Строка в истории всё это время остаётся подсвеченной.
const REMIND_SNOOZE_H = 3;
async function snoozePending(id) {
  const now = Date.now();
  const map = { ...(store.getState().settings.pendingSnooze || {}) };
  // Чистим записи по уже обработанным / удалённым платежам.
  const alive = new Set(store.duePending().map((x) => String(x.id)));
  for (const k of Object.keys(map)) if (!alive.has(k) || map[k] <= now) delete map[k];
  map[String(id)] = now + REMIND_SNOOZE_H * 3600 * 1000;
  await store.setSetting('pendingSnooze', map);
}
const isSnoozed = (id) => {
  const until = (store.getState().settings.pendingSnooze || {})[String(id)];
  return !!until && until > Date.now();
};

// Опрос при запуске / возврате в приложение / смене суток: по каждой
// наступившей запланированной операции — вопрос. «Напомнить позже» —
// спросим снова не раньше чем через REMIND_SNOOZE_H часов.
let pendingAsking = false;
export async function promptDuePending() {
  if (pendingAsking) return;
  if (document.querySelector('.tour-overlay, .onboard-backdrop, .alert-backdrop')) return;
  pendingAsking = true;
  try {
    const ask = () => store.duePending().filter((x) => !isSnoozed(x.id));
    if (ask().length && store.getState().settings.pendingSound !== false) playReminderSound();
    const seen = new Set();
    for (;;) {
      const next = ask().find((x) => !seen.has(x.id));
      if (!next) break;
      seen.add(next.id);
      await askPending(next);
    }
  } finally { pendingAsking = false; }
}
