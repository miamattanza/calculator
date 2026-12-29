// views/settings.js — настройки: язык, базовая валюта, тема, категории,
// экспорт/импорт данных, полный сброс.

import * as store from '../store.js';
import { t, availableLangs, LANG_NAMES } from '../i18n.js';
import { el, clear, sheet, field, toast, confirmDialog, choiceDialog, toggle, catIcon, rowCols, swipeDeleteRow, fromTouch, segmented } from '../dom.js';
import { playReminderSound, trxAmountNode } from './transactions.js';
import { CURRENCIES, currencyFlag, formatDate, dateISO, money, locale } from '../format.js';
import { updateRates, ensureRate, preciseRate, localCurrency } from '../rates.js';
import { APP_VERSION } from '../models.js';
import { iconByKey, iconsByType } from '../icons.js';
import { startOnboarding } from '../onboarding.js';


export function renderSettings(root, rerenderApp) {
  clear(root);
  const s = store.getState().settings;
  root.appendChild(el('.screen-title', { text: t('settings_title') }));

  // Язык
  const langSelect = el('select.row-control', {}, availableLangs().map((l) =>
    el('option', { value: l, selected: l === s.language }, LANG_NAMES[l] || l)));
  langSelect.addEventListener('change', async () => {
    await store.setSetting('language', langSelect.value);
    rerenderApp();
  });

  // Основная валюта (в ней считается статистика). Смена не «переклеивает»
  // прошлые операции — они остаются в своих валютах.
  const curSelect = el('select.row-control', {}, Object.keys(CURRENCIES).map((code) =>
    el('option', { value: code, selected: code === s.baseCurrency }, `${code} · ${CURRENCIES[code].symbol}`)));
  curSelect.addEventListener('change', async () => {
    const code = curSelect.value, prev = store.baseCurrency();
    // Чтобы прошлые операции пересчитались верно, нужен курс новой основной к
    // старой: сначала пробуем загрузить онлайн, вручную — только если офлайн.
    const apply = async () => {
      await store.changeBaseCurrency(code);
      rerenderApp();
      updateRates({ force: true }).then((ok) => { if (ok) rerenderApp(); });
    };
    if (await ensureRate(code)) { await apply(); return; }
    openRateDialog(code, async (ok) => { if (ok) await apply(); else curSelect.value = prev; });
  });

  // Текущая («ходовая») валюта — в ней записываются новые операции (напр. в
  // поездке). Если у выбранной валюты нет курса к основной — сразу предлагаем
  // ввести курс (иначе суммы считались бы 1:1). По умолчанию — основная.
  const isRated = (code) => code === s.baseCurrency || store.rateToBase(code) != null;
  const curNow = store.currentCurrency(); // эффективная текущая валюта (устойчивая)
  const curNowSelect = el('select.row-control', {}, Object.keys(CURRENCIES).map((code) =>
    el('option', { value: code, selected: code === curNow }, `${code} · ${CURRENCIES[code].symbol}`)));
  curNowSelect.addEventListener('change', async () => {
    const code = curNowSelect.value;
    if (isRated(code) || await ensureRate(code)) { await store.setSetting('currentCurrency', code); rerenderApp(); return; }
    // Курса нет и загрузить не удалось (офлайн) — ввод курса вручную.
    toast(t('rates_error'));
    openRateDialog(code, async (ok) => {
      if (ok) { await store.setSetting('currentCurrency', code); rerenderApp(); }
      else { curNowSelect.value = curNow; }
    });
  });

  // Переключатель сценария отображения истории при валюте, отличной от основной.
  const convToggle = toggle(!!s.convertAll, async (checked) => {
    await store.setSetting('convertAll', checked);
    rerenderApp();
  });

  // Оформление — два одинаковых ползунка в одной строке.
  // Тема: влево (луна) — тёмная, вправо (солнце) — светлая.
  const themeSlider = slideSwitch({
    value: s.theme === 'dark' ? 'left' : 'right', left: MOON_SVG, right: SUN_SVG, cls: 'ts-theme',
    label: (side) => `${t('theme')}: ${t(side === 'left' ? 'theme_dark' : 'theme_light')}`,
    onChange: (side) => {
      const v = side === 'left' ? 'dark' : 'light';
      applyTheme(v, { animate: true });
      // Сохранение вызывает перерисовку экрана — поэтому сохраняем, когда
      // бегунок доехал и экран «перетёк» в новую тему, иначе анимация оборвётся.
      clearTimeout(themeSaveTimer);
      themeSaveTimer = setTimeout(() => store.setSetting('theme', v), THEME_FADE_MS + 60);
    },
  });
  // Значки категорий: влево — в цветном квадрате, вправо — без фона (только
  // рисунок цветом категории).
  const iconsSlider = slideSwitch({
    value: s.iconsPlain ? 'right' : 'left', left: ICON_TILE_SVG, right: ICON_PLAIN_SVG, cls: 'ts-icons',
    label: () => t('icons_plain'),
    onChange: (side) => {
      const on = side === 'right';
      applyIconsPlain(on, { animate: true });
      clearTimeout(plainSaveTimer);
      plainSaveTimer = setTimeout(() => store.setSetting('iconsPlain', on), ICON_FADE_MS + 60);
    },
  });

  const themeGroup = el('.settings-group', {}, [
    settingRow(t('language'), langSelect),
    settingRow(t('theme'), el('.look-switches', {}, [themeSlider, iconsSlider])),
    el('.setting-hint', { text: t('icons_plain_hint') }),
  ]);
  root.appendChild(themeGroup);

  // Валюты: основная + текущая + сценарий отображения.
  root.appendChild(el('.group-caption', { text: t('currency') }));
  const curGroup = el('.settings-group', {}, [
    settingRow(t('base_currency'), curSelect),
    settingRow(t('current_currency'), curNowSelect),
    el('.setting-hint', { text: t('current_currency_hint') }),
    settingRow(t('convert_all'), convToggle),
    el('.setting-hint', { text: t('convert_all_hint') }),
    navRow(CONVERTER_SVG, t('converter'), () => openConverter()),
  ]);
  root.appendChild(curGroup);

  // Отображение: раздельная / общая история; подгонка истории под экран.
  const splitToggle = toggle(s.splitHistory !== false, async (checked) => {
    await store.setSetting('splitHistory', checked);
  });
  const fitToggle = toggle(s.fitHistory !== false, async (checked) => {
    await store.setSetting('fitHistory', checked);
  });
  const plusLeftToggle = toggle(!!s.sumPlusLeft, async (checked) => {
    await store.setSetting('sumPlusLeft', checked);
    rerenderApp();
  });
  const confirmDelToggle = toggle(s.confirmTrxDelete !== false, async (checked) => {
    await store.setSetting('confirmTrxDelete', checked);
  });
  const soundToggle = toggle(!!s.soundFeedback, async (checked) => {
    await store.setSetting('soundFeedback', checked);
  });

  // Напоминание о наступивших запланированных операциях: вид + звук.
  const pendingSeg = segmented([
    { value: 'wave', label: t('pending_wave') },
    { value: 'glow', label: t('pending_glow') },
  ], s.pendingVisual === 'glow' ? 'glow' : 'wave', async (v) => { await store.setSetting('pendingVisual', v); setPreview(v); });
  // Живой пример: так выглядит наступивший неподтверждённый платёж в истории.
  // Без него переключатель «ничего не меняет», пока нет такого платежа.
  const pvCat = store.getState().categories.find((c) => c.type === 'expense' && !c.archived);
  const pvTrx = { type: 'expense', amount: 2500, currency: store.baseCurrency(), rate: 1, date: '', pending: true };
  const pvRow = el('.trx-row.pending.due', {}, [
    catIcon(pvCat, 'trx-icon'),
    el('.trx-main', {}, [
      el('.trx-title', { text: pvCat ? store.categoryName(pvCat) : '—' }),
      el('.trx-note', { text: t('pending_preview_note') }),
      el('.trx-pending.due', {}, [el('span.trx-pending-btn', { text: '✓ ' + t('activate') })]),
    ]),
    trxAmountNode(pvTrx),
  ]);
  const setPreview = (v) => {
    pvRow.classList.toggle('rem-wave', v !== 'glow');
    pvRow.classList.toggle('rem-glow', v === 'glow');
  };
  setPreview(s.pendingVisual === 'glow' ? 'glow' : 'wave');
  const pvBox = el('.rem-preview', {}, [el('.trx-group', {}, [pvRow])]);
  const pendingSoundToggle = toggle(s.pendingSound !== false, async (checked) => {
    await store.setSetting('pendingSound', checked);
    if (checked) playReminderSound();   // сразу слышно, как звучит
  });
  const pendingGroup = el('.settings-group', {}, [
    el('.setting-row.setting-row-seg', {}, [pendingSeg]),
    pvBox,
    settingRow(t('pending_sound'), pendingSoundToggle),
    el('.setting-hint', { text: t('pending_rem_hint') }),
  ]);

  const displayGroup = el('.settings-group', {}, [
    settingRow(t('split_history'), splitToggle),
    el('.setting-hint', { text: t('split_history_hint') }),
    settingRow(t('fit_history'), fitToggle),
    el('.setting-hint', { text: t('fit_history_hint') }),
    settingRow(t('sum_plus_left'), plusLeftToggle),
    el('.setting-hint', { text: t('sum_plus_hint') }),
    settingRow(t('sound_feedback'), soundToggle),
    el('.setting-hint', { text: t('sound_feedback_hint') }),
    settingRow(t('confirm_trx_delete'), confirmDelToggle),
    el('.setting-hint', { text: t('confirm_trx_delete_hint') }),
  ]);

  // Поле «Максимум строк» — только когда подгонка под экран выключена.
  if (s.fitHistory === false) {
    const maxInput = el('input.row-control.num-input', {
      type: 'number', inputmode: 'numeric', min: '1', value: s.maxRows || 10,
    });
    maxInput.addEventListener('change', async () => {
      let v = parseInt(maxInput.value, 10);
      if (!v || v < 1) v = 10;
      maxInput.value = v;
      await store.setSetting('maxRows', v);
    });
    displayGroup.appendChild(settingRow(t('max_rows'), maxInput));
  }

  root.appendChild(el('.group-caption', { text: t('display') }));
  root.appendChild(displayGroup);
  root.appendChild(el('.group-caption', { text: t('pending_rem') }));
  root.appendChild(pendingGroup);

  // «Карта»: включили — сразу окно с тарифом (закрыли без него — выключается
  // обратно). Нажатие на название — то же окно, чтобы поменять тариф.
  const fee = store.cardFee();
  const askFee = () => openCardFee((saved) => { if (!saved) cardToggle.querySelector('input').checked = store.cardFee().on; });
  const cardToggle = toggle(fee.on, (on) => {
    if (on) askFee();
    else store.setSetting('cardFee', { ...s.cardFee, on: false });
  });
  const cardRow = el('.nav-row', {}, [
    el('.nav-icon', { text: '💳' }),
    el('.nav-label', { role: 'button', tabindex: '0', onClick: askFee }, [
      el('div', { text: t('card_t') }),
      el('.nav-sub', { text: fee.on ? feeRule(fee) : t('card_row_off') }),
    ]),
    cardToggle,
  ]);

  // Категории
  root.appendChild(el('.settings-group', {}, [
    navRow('🏷', t('categories_manage'), () => openCategoriesManager()),
    navRow('💬', t('marks_title'), () => openNoteMarks()),
    cardRow,
    navRow('❓', t('ob_start'), () => startOnboarding()),
  ]));

  // Данные
  root.appendChild(el('.group-caption', { text: t('data') }));
  root.appendChild(el('.settings-group', {}, [
    navRow('📤', t('export_json'), exportJSON),
    navRow('🧾', t('export_csv'), exportCSV),
    navRow('📥', t('import_json'), importJSON),
  ]));
  root.appendChild(el('.setting-hint', { text: t('data_local_note') }));

  root.appendChild(el('.settings-group', {}, [
    navRow('🗑', t('reset_all'), () => openResetDialog(rerenderApp), true),
  ]));

  // О приложении
  root.appendChild(el('.group-caption', { text: t('about') }));
  root.appendChild(el('.settings-group', {}, [
    el('.about-row', {}, [el('p', { text: t('about_text') })]),
  ]));
  root.appendChild(el('.install-note', { text: t('install_hint') }));

  // Версия — внизу экрана настроек.
  root.appendChild(el('.version-footer', { text: `${t('app_name')} · ${t('version')} ${APP_VERSION}` }));
}

function settingRow(label, control) {
  return el('.setting-row', {}, [el('.setting-label', { text: label }), control]);
}

// Контурная корзина (для «Удалить все данные»): эмодзи 🗑 в тёмной теме почти не
// видно, поэтому рисуем SVG и красим в --red — заметно в обеих темах.
const TRASH_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9.5 7V5.6A1.6 1.6 0 0 1 11.1 4h1.8a1.6 1.6 0 0 1 1.6 1.6V7M6.6 7l.8 12a2 2 0 0 0 2 1.9h5.2a2 2 0 0 0 2-1.9l.8-12M10 11v6M14 11v6"/></svg>';

// Иконка конвертера контуром (эмодзи 💱 в тёмной теме местами не видно) — две
// встречные стрелки, красится currentColor и видна в обеих темах.
const CONVERTER_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5h13M13 5l3.5 3.5L13 12M20.5 15.5h-13M11 12l-3.5 3.5L11 19"/></svg>';

function navRow(icon, label, onClick, danger, iconClass) {
  const iconNode = danger
    ? el('.nav-icon.nav-icon-danger', { html: TRASH_SVG })
    : (icon && icon[0] === '<'
        ? el('.nav-icon', { class: iconClass || '', html: icon })
        : el('.nav-icon', { class: iconClass || '', text: icon }));
  return el('.nav-row', { class: danger ? 'danger' : '', onClick }, [
    iconNode,
    el('.nav-label', { text: label }),
    danger ? null : el('.nav-chevron', { text: '›' }),
  ]);
}

// ---- Экспорт / импорт ----

function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportJSON() {
  const dump = await store.exportAll();
  download(`fintracker-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(dump, null, 2), 'application/json');
  await store.setSetting('lastBackupAt', Date.now()); // отметка резервной копии
  toast(t('backup_done'));
}

function exportCSV() {
  download(`fintracker-${new Date().toISOString().slice(0, 10)}.csv`, '﻿' + store.transactionsToCSV(), 'text/csv');
}

function importJSON() {
  const input = el('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      await store.importAll(JSON.parse(text));
      toast(t('import_done'));
    } catch {
      toast(t('import_error'));
    }
  });
  document.body.appendChild(input);
  input.click();
  setTimeout(() => input.remove(), 1000);
}

// ---- Управление категориями ----

// Эмодзи-запас для дохода и как запасной вариант (у плиток-иконок все категории
// — расходные; для дохода эмодзи остаются уместны).
const EMOJI_CHOICES = ['💼','💰','🎁','📈','🧾','💵','🏦','💸','🪙','📊','🤝','⭐️','🎯','❤️'];
// Цвета — приглушённая палитра (v2.44): у всех близкая яркость и насыщенность,
// чтобы плитки не спорили друг с другом и с суммами. Порядок — как у прежних
// 14 групп; последний — зелёный «Продукты».
const COLOR_CHOICES = ['#A78360','#C66B63','#568C82','#538F9B','#A36D91','#7B79B1','#A98034','#C07C56','#5D7298','#8A8E58','#5889AC','#856F9E','#818995','#AB6983','#69965A'];

// Яркое цветовое колесо (доп. цвета к основной палитре) — для «барабанов».
function hsl2hex(h, s, l) {
  s /= 100; l /= 100;
  const a = s * Math.min(l, 1 - l);
  const k = (n) => (n + h / 30) % 12;
  const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  const hx = (x) => x.toString(16).padStart(2, '0');
  return '#' + hx(f(0)) + hx(f(8)) + hx(f(4));
}
const COLOR_WHEEL = [];
for (let h = 0; h < 360; h += 18) COLOR_WHEEL.push(hsl2hex(h, 68, 52));

// Горизонтальный «барабан» выбора цвета: прокрутка центрирует цвет и выбирает
// его; тап по образцу тоже центрирует. selected — текущее значение (null = без
// фона, только для барабана цвета кнопки). Возвращает { el, recenter(value) }.
function makeColorDrum({ items, selected, onSelect }) {
  const track = el('.drum-track');
  const wrap = el('.color-drum', {}, [track]);
  const norm = (v) => (v == null ? null : String(v).toLowerCase());
  const centerOf = (b) => b.offsetLeft + b.offsetWidth / 2;
  const centerTo = (b, smooth) => track.scrollTo({ left: centerOf(b) - track.clientWidth / 2, behavior: smooth ? 'smooth' : 'auto' });
  const btns = items.map((it) => {
    const b = el('button.drum-swatch' + (it.none ? '.swatch-none' : ''), { type: 'button', style: it.none ? {} : { background: it.value } });
    b.addEventListener('click', () => centerTo(b, true));
    track.appendChild(b);
    return b;
  });
  const matchIdx = (v) => { const nv = norm(v); const i = items.findIndex((it) => it.none ? v == null : norm(it.value) === nv); return i < 0 ? 0 : i; };
  let activeIdx = matchIdx(selected);
  const setActive = (i, fire) => {
    if (i < 0 || i >= btns.length) return;
    btns.forEach((b, j) => b.classList.toggle('active', j === i));
    const changed = i !== activeIdx; activeIdx = i;
    if (fire && changed) onSelect(items[i].none ? null : items[i].value);
  };
  let raf = 0;
  track.addEventListener('scroll', () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const mid = track.scrollLeft + track.clientWidth / 2;
      let best = 0, bd = Infinity;
      btns.forEach((b, i) => { const d = Math.abs(centerOf(b) - mid); if (d < bd) { bd = d; best = i; } });
      setActive(best, true);
    });
  }, { passive: true });
  requestAnimationFrame(() => requestAnimationFrame(() => { setActive(activeIdx, false); centerTo(btns[activeIdx], false); }));
  return { el: wrap, recenter: (v) => { const i = matchIdx(v); setActive(i, false); centerTo(btns[i], true); } };
}

function openCategoriesManager() {
  const body = el('.form');
  const listWrap = el('.cat-manage-list');

  // Компактная сетка: только уже используемые категории. Тап — редактирование
  // (имя, цвет, иконка). Добавление — через «+» в меню категорий на главном.
  function refresh() {
    clear(listWrap);
    for (const type of ['expense', 'income']) {
      const cats = store.categoriesByType(type);
      listWrap.appendChild(el('.cat-manage-head', {}, [
        el('span', { text: type === 'expense' ? t('expense') : t('income') }),
        el('span.cat-manage-count', { text: String(cats.length) }),
      ]));
      const grid = el('.cat-manage-grid');
      for (const c of cats) {
        grid.appendChild(el('button.cat-manage-cell', { type: 'button', style: { '--chip': c.color }, onClick: () => openCategoryEditor(c, refresh) }, [
          catIcon(c, 'cat-manage-icon'),
          el('.cat-manage-name', { text: store.categoryName(c) }),
        ]));
      }
      listWrap.appendChild(grid);
    }
  }
  refresh();

  body.append(
    el('.setting-hint', { text: t('edit_category_hint') }),
    listWrap,
  );
  sheet(t('manage_categories'), body);
}

// ---- Пометки в комментариях ----
// Что можно написать в комментарии к операции, чтобы итоги истории посчитались
// по-другому. Примеры — обычные строки истории: долю в них считает тот же код,
// что и в самой истории, поэтому описание не расходится с подсчётом.
function openNoteMarks() {
  const cats = store.categoriesByType('expense');
  const base = store.baseCurrency();
  let others = 0;   // сколько в примерах «не ваше» — второе число итога
  const row = (i, amount, note) => {
    const cat = cats[i % (cats.length || 1)];
    const trx = { type: 'expense', amount, currency: base, rate: 1, note };
    others += amount * (1 - store.splitShare(trx));
    return el('.trx-row', {}, [
      cat ? catIcon(cat, 'trx-icon') : null,
      el('.trx-main', {}, [
        el('.trx-title', { text: cat ? store.categoryName(cat) : '—' }),
        el('.trx-note', { text: note }),
      ]),
      trxAmountNode(trx, { split: true }),
    ]);
  };
  const mark = (keys, title, text, rows) => el('.mark', {}, [
    el('.mark-head', {}, [...keys.map((k) => el('span.mark-key', { text: k, 'aria-hidden': 'true' })), el('span.mark-title', { text: t(title) })]),
    el('.mark-text', { text }),
    rows ? el('.trx-group', {}, rows) : null,
  ]);
  const fee = store.cardFee();
  // «Включается кнопкой ½ над историей»: на месте {b} — сама кнопка в тексте.
  const [onBefore, onAfter] = t('mark_split_on').split('{b}');
  sheet(t('marks_title'), el('.form.marks', {}, [
    el('.setting-hint.mark-intro', { text: t('marks_intro') }),
    mark(['4', '/4', '½'], 'mark_split_t', t('mark_split_d'), [row(0, 2000, t('mark_split_ex')), row(2, 900, '/3')]),
    mark(['-600'], 'mark_minus_t', t('mark_minus_d'), [row(1, 1000, t('mark_minus_ex'))]),
    el('.mark-text', {}, [onBefore, el('span.mark-btn', { text: '½' }), onAfter]),
    el('.mark-text', { text: t('mark_split_sum', { sum: t('split_others', { sum: money(Math.round(others), base) }) }) }),
    fee.on
      ? mark([t('card_w')], 'mark_card_t', t('mark_card_d', { v: feeRule(fee) }), cardExamples(fee).slice(0, 1))
      : mark([t('card_w')], 'mark_card_t', t('mark_card_off')),
  ]));
}

// ---- «Карта»: комиссия банка по слову в комментарии ----
// Готовые тарифы банков — заполняют окно одним нажатием. ANOR BLACK Mastercard:
// тарифы Анорбанка для физических лиц от 24.04.2026, оплата за рубежом — до 50 $
// включительно 0,50 $, свыше — 0,5% от суммы; карта в сумах.
const CARD_PRESETS = [
  { name: 'ANOR BLACK', cur: 'UZS', tcur: 'USD', limit: 50, low: { v: 0.5, pct: false }, high: { v: 0.5, pct: true } },
];

// «0,5 $» или «0,5%».
const feeRate = (r, cur) => (r.pct ? r.v.toLocaleString(locale(), { maximumFractionDigits: 2 }) + '%' : money(r.v, cur));
// Тариф одной строкой: «0,5 $, свыше 50 $ — 0,5%» или «3% с каждой покупки».
const feeRule = (fee) => (fee.high
  ? t('card_two', { a: feeRate(fee.low, fee.tcur), lim: money(fee.limit, fee.tcur), b: feeRate(fee.high, fee.tcur) })
  : t('card_each', { v: feeRate(fee.low, fee.tcur) }));

// Примеры строками истории в текущей валюте: покупка до порога («обед, карта») и,
// если ставок две, — свыше него. Суммы — круглые: пятая часть порога и два порога.
function cardExamples(fee) {
  const cur = store.currentCurrency(), rate = store.rateToBase(cur) || 1, rt = store.rateToBase(fee.tcur);
  const round = (v) => { const p = 10 ** Math.floor(Math.log10(v)); return Math.round(v / p) * p; };
  const cats = store.categoriesByType('expense');
  return [[0.2, 1, t('card_ex')], [2, 6, t('card_w')]].slice(0, fee.high ? 2 : 1).map(([k, i, note]) => {
    const cat = cats[i] || cats[0];
    const trx = store.putAmount({ type: 'expense', currency: cur, rate }, rt ? round(fee.limit * k * rt / rate) : 1000, null, fee);
    return el('.trx-row', {}, [
      cat ? catIcon(cat, 'trx-icon') : null,
      el('.trx-main', {}, [el('.trx-title', { text: cat ? store.categoryName(cat) : '—' }), el('.trx-note', { text: note })]),
      trxAmountNode(trx),
    ]);
  });
}

// Окно «Карта»: валюта карты, валюта тарифа и две ставки — до порога и свыше.
// Вторая пустая — ставка одна, на любую покупку. Сохранили — комиссия включена.
// onDone(сохранено).
function openCardFee(onDone = () => {}) {
  const fee = store.cardFee(), point = (1.5).toLocaleString(locale()).includes(',') ? ',' : '.';
  let saved = false;
  const curSelect = (key) => {
    const node = el('select.select', { 'aria-label': t(key === 'cur' ? 'card_cur' : 'card_tcur') }, Object.keys(CURRENCIES).map((c) =>
      el('option', { value: c, selected: c === fee[key] }, `${c} ${sym(c)}`)));
    node.addEventListener('change', () => { fee[key] = node.value; drawRates(); });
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
    const r = fee[key] || { v: null, pct: true };
    return [
      num(key === 'low' ? r.v || null : r.v, label, (v) => { r.v = v || 0; fee[key] = v == null && key === 'high' ? null : r; }, key === 'low' ? '0' : ''),
      segmented([{ value: false, label: sym(fee.tcur) }, { value: true, label: '%' }], r.pct, (pct) => { r.pct = pct; update(); }),
    ];
  };
  // Меняется на ходу, пока вводят: первая строка («До 50 $» или «Любая покупка»),
  // примеры и отметка готового тарифа.
  function update() {
    upto.textContent = fee.high ? t('card_upto', { sum: money(fee.limit, fee.tcur) }) : t('card_any');
    rates.classList.toggle('single', !fee.high);
    err.textContent = store.rateToBase(fee.tcur) && store.rateToBase(fee.cur) ? '' : t('rate_unknown');
    clear(example); example.append(...cardExamples(fee));
    presets.querySelectorAll('.rec-chip').forEach((b, i) => {
      const { name, ...p } = CARD_PRESETS[i];
      b.classList.toggle('on', Object.keys(p).every((k) => JSON.stringify(p[k]) === JSON.stringify(fee[k])));
    });
  }
  function drawRates() {
    clear(rates);
    rates.append(
      el('.fee-row', {}, [upto, ...rate('low', t('card_fee_t'))]),
      el('.fee-row', {}, [
        el('.fee-when', {}, [
          el('span', { text: t('card_over') }),
          el('.fee-limit', {}, [num(fee.limit, t('card_over'), (v) => { fee.limit = v || 50; }), el('span', { text: sym(fee.tcur) })]),
        ]),
        ...rate('high', `${t('card_over')} ${money(fee.limit, fee.tcur)}`),
      ]));
    update();
  }
  presets.append(el('span', { text: t('card_preset') }), ...CARD_PRESETS.map(({ name, ...p }) => el('button.rec-chip', {
    type: 'button', text: name, onClick: () => { Object.assign(fee, JSON.parse(JSON.stringify(p))); cur.value = fee.cur; tcur.value = fee.tcur; drawRates(); },
  })));
  const save = async () => {
    const all = [fee.low, fee.high].filter(Boolean);
    if (!all.some((r) => r.v > 0) || all.some((r) => r.pct && r.v > 100)) { err.textContent = t('card_err'); return; }
    saved = true;
    modal.close();
    await store.setSetting('cardFee', { on: true, cur: fee.cur, tcur: fee.tcur, limit: fee.limit, low: fee.low, high: fee.high });
  };
  drawRates();
  const modal = sheet(t('card_t'), el('.form.fee-form', {}, [
    el('.mark-text', { text: t('card_d') }),
    presets,
    rowCols(field(t('card_cur'), cur).row, field(t('card_tcur'), tcur).row),
    el('.field', {}, [el('.field-label', { text: t('card_fee_t') }), rates, el('.fee-one', { text: t('card_one') })]),
    example, err,
    el('button.btn-primary', { type: 'button', text: t('save'), onClick: save }),
    el('.setting-hint', { text: t('card_hint') }),
  ]), { onClose: () => onDone(saved) });
}

export function openCategoryEditor(existing, onDone = () => {}, presetType, presetSlot) {
  // Цвет назначается автоматически (выбор цвета из редактора убран).
  const autoColor = COLOR_CHOICES[store.getState().categories.length % COLOR_CHOICES.length];
  const model = existing
    ? { ...existing, name: store.categoryName(existing), iconColor: existing.iconColor || null, noBg: !!existing.noBg }
    : { name: '', type: presetType || 'expense', icon: '🔖', color: autoColor, image: null, iconKey: null, iconColor: null, noBg: false };
  const body = el('.form');

  const nameInput = el('input.select', { type: 'text', placeholder: t('category_name'), value: model.name });
  nameInput.addEventListener('input', () => { model.name = nameInput.value; });

  const typeSeg = el('.segmented', {}, [
    typeBtn('expense', t('expense')), typeBtn('income', t('income')),
  ]);
  function typeBtn(v, label) {
    return el('button.seg', {
      type: 'button', class: model.type === v ? 'active' : '', text: label,
      onClick: (e) => {
        if (model.type === v) return;
        model.type = v;
        typeSeg.querySelectorAll('.seg').forEach((b) => b.classList.remove('active'));
        e.target.classList.add('active');
        // Переключение типа НЕ меняет выбранную иконку (иконка резолвится по
        // ключу независимо от типа). Просто перестраиваем банк на нужный набор.
        renderTileBank();
        updatePreview();
      },
    });
  }

  const error = el('.form-error');

  const iconPreview = el('.icon-preview');
  const updatePreview = () => {
    clear(iconPreview);
    iconPreview.appendChild(catIcon(
      { icon: model.icon, color: model.color, image: model.image, iconKey: model.image ? null : model.iconKey,
        iconColor: model.iconColor, noBg: model.noBg },
      'icon-preview-art'));
  };
  // Полноэкранный выбор иконок (плитки + эмодзи + загрузка) — открывается по «+».
  let iconPickerModal = null;
  let renderSwatches = null;   // задаётся ниже (панель цветов), вызывается из afterPick
  const afterPick = () => {
    updatePreview();
    if (renderSwatches) renderSwatches();
    if (iconPickerModal) { iconPickerModal.close(); iconPickerModal = null; }
  };

  const tileBank = el('.tile-bank');
  const emojiGrid = el('.emoji-grid');
  const clearActive = () => {
    tileBank.querySelectorAll('.tile-pick.active').forEach((x) => x.classList.remove('active'));
    emojiGrid.querySelectorAll('.emoji-pick.active').forEach((x) => x.classList.remove('active'));
  };

  // Банк плиток по типу: расходы — 54 иконки, доходы — 34, сгруппированы по
  // своим рубрикам. Выбор плитки задаёт и иконку, и цвет группы, поэтому новые
  // категории выглядят так же, как встроенные, а дизайн остаётся единым.
  // Перестраивается при переключении «Расходы»/«Доходы».
  const renderTileBank = () => {
    clear(tileBank);
    const groups = [];
    const gmap = new Map();
    for (const ic of iconsByType(model.type)) {
      let g = gmap.get(ic.group);
      if (!g) {
        // Заголовок рубрики — из перевода (catgrp_<group>), с откатом на
        // русский groupLabel из icons.js, если перевод почему-то отсутствует.
        const key = 'catgrp_' + ic.group;
        const tl = t(key);
        g = { label: tl && tl !== key ? tl : ic.groupLabel, items: [] };
        gmap.set(ic.group, g); groups.push(g);
      }
      g.items.push(ic);
    }
    for (const g of groups) {
      const grid = el('.tile-grid');
      for (const ic of g.items) {
        const btn = el('button.tile-pick', {
          type: 'button',
          class: (!model.image && model.iconKey === ic.key) ? 'active' : '',
          'aria-label': ic.label,
          onClick: function () {
            model.iconKey = ic.key; model.color = ic.color; model.image = null;
            clearActive(); this.classList.add('active'); afterPick();
          },
        }, [catIcon({ iconKey: ic.key, color: ic.color }, 'tile-pick-art')]);
        grid.appendChild(btn);
      }
      tileBank.appendChild(el('.tile-group', {}, [
        el('.tile-group-label', { text: g.label }),
        grid,
      ]));
    }
  };
  renderTileBank();

  // Эмодзи — запасной вариант (для доходов, у которых нет плиток-иконок).
  const makeEmoji = (em) => el('button.emoji-pick', {
    type: 'button',
    class: (!model.image && !model.iconKey && em === model.icon) ? 'active' : '',
    text: em,
    onClick: function () {
      model.icon = em; model.iconKey = null; model.image = null;
      clearActive(); this.classList.add('active'); afterPick();
    },
  });
  EMOJI_CHOICES.forEach((em) => emojiGrid.appendChild(makeEmoji(em)));
  const emojiBlock = el('.emoji-alt-block', {}, [
    el('.emoji-used-caption', { text: t('or_emoji') }), emojiGrid,
  ]);

  // Загрузка своей иконки из галереи. Безопасно: принимаем только изображение,
  // проверяем формат и размер, затем обрезаем и уменьшаем до 64×64 через canvas
  // и пере-кодируем в PNG — это удаляет метаданные и любой посторонний контент.
  const uploadInput = el('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
  uploadInput.addEventListener('change', () => {
    const file = uploadInput.files && uploadInput.files[0];
    uploadInput.value = '';
    if (!file) return;
    processIconFile(file,
      (dataUrl) => { model.image = dataUrl; model.iconKey = null; error.textContent = ''; clearActive(); afterPick(); },
      () => { error.textContent = t('icon_rules'); });
  });
  const uploadBtn = el('button.btn-upload', { type: 'button', text: '📷 ' + t('upload_icon'), onClick: () => uploadInput.click() });

  // Кнопка «+» открывает выбор иконок (плитки + эмодзи + загрузка) на всю
  // страницу — вместо длинного списка прямо в форме.
  const openPickerBtn = el('button.icon-picker-open', {
    type: 'button', 'aria-label': t('choose_icon'),
    onClick: () => {
      renderTileBank();
      const pbody = el('.form', {}, [tileBank, emojiBlock, uploadBtn, uploadInput, el('.icon-rules', { text: t('icon_rules') })]);
      iconPickerModal = sheet(t('choose_icon'), pbody, { full: true });
    },
  }, [el('.icon-picker-plus', { text: '＋' }), el('span', { text: t('choose_icon') })]);

  // --- Цвет кнопки и цвет иконки: два горизонтальных «барабана» ---
  // Основная палитра проекта + яркое цветовое колесо + нейтральные оттенки.
  const BTN_COLORS = [...COLOR_CHOICES, ...COLOR_WHEEL, '#000000', '#3A3E47', '#9DA1A9'];
  const ICON_COLORS = ['#FFFFFF', '#000000', '#1E2127', '#C6C9CE', ...COLOR_CHOICES, ...COLOR_WHEEL];
  const effIconColor = () => model.iconColor || (model.noBg ? model.color : '#FFFFFF');
  const btnDrum = makeColorDrum({
    items: [{ none: true }, ...BTN_COLORS.map((v) => ({ value: v }))],
    selected: model.noBg ? null : model.color,
    onSelect: (v) => { if (v == null) { model.noBg = true; } else { model.noBg = false; model.color = v; } iconDrum.recenter(effIconColor()); updatePreview(); },
  });
  const iconDrum = makeColorDrum({
    items: ICON_COLORS.map((v) => ({ value: v })),
    selected: effIconColor(),
    onSelect: (v) => { model.iconColor = v; updatePreview(); },
  });
  // afterPick() пере-центрирует барабаны на текущие цвета выбранной иконки.
  renderSwatches = () => { btnDrum.recenter(model.noBg ? null : model.color); iconDrum.recenter(effIconColor()); };

  updatePreview();

  // Валюта категории (из прежней версии) — теперь её нельзя назначать, но
  // оставшуюся у некоторых категорий можно убрать.
  let catCurrency = existing ? (existing.currency || null) : null;
  let currencyBtn = null;
  if (catCurrency) {
    currencyBtn = el('button.btn-danger', {
      type: 'button', text: `${t('reset_cat_currency')} (${catCurrency})`,
      onClick: () => { catCurrency = null; if (currencyBtn) { currencyBtn.remove(); currencyBtn = null; } },
    });
  }

  const saveBtn = el('button.btn-primary', { type: 'button', text: t('save') });

  body.append(
    field(t('category_name'), nameInput).row,
    field(t('type'), typeSeg).row,
    field(t('used_icon'), el('.icon-field', {}, [iconPreview, openPickerBtn])).row,
    field(t('button_color'), btnDrum.el).row,
    field(t('icon_color'), iconDrum.el).row,
    ...(currencyBtn ? [currencyBtn] : []),
    error, saveBtn,
  );

  if (existing) {
    body.appendChild(el('button.btn-danger', {
      type: 'button', text: t('delete'),
      onClick: async () => {
        if (store.categoryInUse(existing.id)) {
          const choice = await choiceDialog(t('category_in_use'), [
            { label: t('delete_keep_history'), value: 'keep' },
            { label: t('delete_all'), value: 'all', danger: true },
            { label: t('cancel'), value: null },
          ]);
          if (choice === 'keep') { await store.archiveCategory(existing.id); modal.close(); onDone(); }
          else if (choice === 'all') { await store.deleteCategoryWithData(existing.id); modal.close(); onDone(); }
          return;
        }
        if (await confirmDialog(t('confirm_delete'))) { await store.deleteCategory(existing.id); modal.close(); onDone(); }
      },
    }));
  }

  const modal = sheet(existing ? t('category_name') : t('add_category'), body);

  saveBtn.addEventListener('click', async () => {
    if (!model.name.trim()) { error.textContent = t('required'); return; }
    const payload = { id: existing ? existing.id : undefined, name: model.name.trim(), type: model.type, icon: model.icon, color: model.color, image: model.image || null, currency: catCurrency, iconKey: model.image ? null : (model.iconKey || null), iconColor: model.iconColor || null, noBg: !!model.noBg };
    if (!existing && presetSlot != null) payload.order = presetSlot;  // добавление в конкретную ячейку
    const saved = await store.saveCategory(payload);
    modal.close(); onDone(saved);
  });
}

// Безопасная обработка загружаемой иконки: проверка формата/размера, обрезка
// и уменьшение до 64×64 через canvas + перекодирование в PNG.
function processIconFile(file, onOk, onErr) {
  // Принимаем любое изображение (в т.ч. HEIC с iPhone — Safari его декодирует).
  // Безопасность обеспечивает перерисовка через canvas ниже. Ограничение — размер.
  if (!/^image\//.test(file.type || 'image/') || file.size > 12 * 1024 * 1024) { onErr(); return; }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    try {
      const S = 64, canvas = document.createElement('canvas');
      canvas.width = canvas.height = S;
      const ctx = canvas.getContext('2d');
      const s = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, S, S);
      onOk(canvas.toDataURL('image/png'));
    } catch { onErr(); }
    URL.revokeObjectURL(url);
  };
  img.onerror = () => { onErr(); URL.revokeObjectURL(url); };
  img.src = url;
}

// Обработка фонового изображения: уменьшение до 700px, JPEG.
function processBgFile(file, onOk, onErr) {
  if (!/^image\//.test(file.type || 'image/') || file.size > 12 * 1024 * 1024) { onErr(); return; }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    try {
      const max = 700; let w = img.width, h = img.height;
      const sc = Math.min(1, max / Math.max(w, h)); w = Math.round(w * sc); h = Math.round(h * sc);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      onOk(c.toDataURL('image/jpeg', 0.8));
    } catch { onErr(); }
    URL.revokeObjectURL(url);
  };
  img.onerror = () => { onErr(); URL.revokeObjectURL(url); };
  img.src = url;
}

// ---- Диалог удаления данных с выбором «Сохранить категории» ----

function openResetDialog(rerenderApp) {
  const body = el('.form');
  let keep = true;
  const keepToggle = toggle(true, (v) => { keep = v; });
  body.append(
    el('.reset-msg', { text: t('reset_confirm') }),
    el('.setting-row', {}, [el('.setting-label', { text: t('keep_categories') }), keepToggle]),
    el('button.btn-danger', {
      type: 'button', text: t('reset_all'),
      onClick: async () => { await store.resetAll({ keepCategories: keep }); modal.close(); rerenderApp(); toast(t('delete')); },
    }),
  );
  const modal = sheet(t('delete_data_q'), body);
}

// ---- Фон: паттерны + свой рисунок ----

const BG_PATTERNS = ['none', 'dots', 'grid', 'diag', 'cross', 'checker', 'zigzag', 'waves'];

function buildBackgroundPicker() {
  const wrap = el('.bg-grid');
  const cells = {};
  const highlight = () => {
    const cur = store.getState().settings.background || 'none';
    Object.values(cells).forEach((c) => c.classList.remove('active'));
    (cells[cur] || cells.none).classList.add('active');
  };
  const pick = async (id) => { await store.setSetting('background', id); applyBackground(id); highlight(); };
  for (const id of BG_PATTERNS) {
    const c = el('button.bg-swatch', { type: 'button', 'data-bg': id, onClick: () => pick(id) });
    if (id === 'none') c.appendChild(el('.bg-none-x', { text: '✕' }));
    cells[id] = c; wrap.appendChild(c);
  }
  // Свой рисунок из галереи. Тап — выбрать/сменить рисунок; долгое нажатие на
  // загруженный рисунок — всплывающая кнопка удаления.
  const custom = store.getState().settings.bgCustom;
  const customCell = el('button.bg-swatch.bg-custom', { type: 'button' }, [el('.bg-plus', { text: custom ? '' : '+' })]);
  if (custom) customCell.style.backgroundImage = `url("${custom}")`;
  const fileInput = el('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
  const hasCustom = () => !!store.getState().settings.bgCustom;
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0]; fileInput.value = '';
    if (!f) return;
    processBgFile(f, async (durl) => {
      await store.setSetting('bgCustom', durl);
      await store.setSetting('background', 'custom');
      customCell.style.backgroundImage = `url("${durl}")`;
      customCell.querySelector('.bg-plus').textContent = '';
      applyBackground('custom'); highlight();
    }, () => toast(t('icon_rules')));
  });
  const removeBg = () => {
    store.setSetting('bgCustom', null);
    store.setSetting('background', 'none').then(() => {
      customCell.style.backgroundImage = '';
      customCell.querySelector('.bg-plus').textContent = '+';
      applyBackground('none'); highlight();
    });
  };
  // Всплывающая кнопка удаления рядом с плиткой.
  let pop = null;
  const onDoc = (e) => { if (pop && !pop.contains(e.target)) closePop(); };
  const closePop = () => { if (pop) { pop.remove(); pop = null; document.removeEventListener('pointerdown', onDoc, true); } };
  const openPop = () => {
    if (!hasCustom()) return; closePop();
    const btn = el('button.bg-del-btn', { type: 'button', text: '🗑 ' + t('delete'), onClick: (e) => { e.stopPropagation(); removeBg(); closePop(); } });
    pop = el('.bg-del-pop', {}, [btn]);
    document.body.appendChild(pop);
    const r = customCell.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.left + r.width / 2 - pop.offsetWidth / 2)) + 'px';
    pop.style.top = Math.max(8, r.top - pop.offsetHeight - 8) + 'px';
    requestAnimationFrame(() => { pop && pop.classList.add('open'); document.addEventListener('pointerdown', onDoc, true); });
  };
  // Долгое нажатие → всплывающая кнопка; короткий тап → выбор файла.
  let lpTimer = null, lpFired = false, lsx = 0, lsy = 0, lpMoved = false;
  const lpBegin = (x, y) => { lsx = x; lsy = y; lpMoved = false; lpFired = false; lpTimer = setTimeout(() => { lpFired = true; openPop(); }, 500); };
  const lpTrack = (x, y) => { if (Math.abs(x - lsx) > 10 || Math.abs(y - lsy) > 10) { lpMoved = true; clearTimeout(lpTimer); } };
  const lpEnd = () => clearTimeout(lpTimer);
  customCell.addEventListener('touchstart', (e) => { const p = e.changedTouches[0]; lpBegin(p.clientX, p.clientY); }, { passive: true });
  customCell.addEventListener('touchmove', (e) => { const p = e.changedTouches[0]; lpTrack(p.clientX, p.clientY); }, { passive: true });
  customCell.addEventListener('touchend', lpEnd, { passive: true });
  customCell.addEventListener('mousedown', (e) => { if (!fromTouch()) lpBegin(e.clientX, e.clientY); });
  customCell.addEventListener('mouseup', lpEnd);
  customCell.addEventListener('mouseleave', lpEnd);
  customCell.addEventListener('click', (e) => {
    if (lpFired) { e.preventDefault(); e.stopPropagation(); lpFired = false; return; }
    if (lpMoved) return;
    fileInput.click();
  });
  cells.custom = customCell;
  wrap.append(customCell, fileInput);
  highlight();
  return wrap;
}

export function applyBackground(id) {
  const root = document.documentElement;
  const settings = store.getState().settings;
  const bg = id || settings.background || 'none';
  root.setAttribute('data-bg', bg);
  if (bg === 'custom' && settings.bgCustom) root.style.setProperty('--bg-custom', `url("${settings.bgCustom}")`);
  else root.style.removeProperty('--bg-custom');
}

// ---- Конвертер валют ----

// Число без валюты: крупные — до 2 знаков, мелкие — 4 значащие цифры.
function fmtNum(v) {
  const n = Number(v) || 0;
  const a = Math.abs(n);
  const opts = a >= 1 || a === 0 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 4 };
  return n.toLocaleString(undefined, opts);
}
const sym = (c) => (CURRENCIES[c] && CURRENCIES[c].symbol) || c;

// Ввод курса вручную (запасной путь — когда онлайн-курсы недоступны).
// Ручной курс на срок (долгое нажатие на валюту в конвертере): 1 день,
// 1 неделя (по умолчанию) или 1 месяц. Сохраняется в manualRates.
// ref — валюта, к которой задаётся курс (в конвертере — первая валюта пары):
// «1 UZS = ? IDR». Внутри курс хранится к основной валюте. Если code — сама
// основная валюта, ручной курс получает ref («1 RUB = ? IDR»).
export function openManualRateDialog(code, onDone, ref = null) {
  const base = store.baseCurrency();
  let saved = false;
  if (!ref || ref === code || !store.rateToBase(ref)) ref = code === base ? null : base;
  if (!ref) return;
  const target = code === base ? ref : code;           // чей курс меняем
  const rc = store.rateToBase(code), rr = store.rateToBase(ref);
  const known = rc && rr ? rc / rr : null;              // 1 code = known ref
  const input = el('input.select', { type: 'text', inputmode: 'decimal', placeholder: '0', value: known ? String(preciseRate(known)) : '' });
  const err = el('.form-error');
  let days = 7;
  const term = segmented([
    { value: 1, label: t('term_day') }, { value: 7, label: t('term_week') }, { value: 30, label: t('term_month') },
  ], days, (v) => { days = v; });
  const saveBtn = el('button.btn-primary', { type: 'button', text: t('save') });
  const man = store.manualRate(target);
  const resetBtn = man ? el('button.tg-old', { type: 'button', text: t('rate_manual_reset') }) : null;
  const body = el('.form', {}, [
    el('.rate-dialog-q', { text: `1 ${code} = ? ${ref}` }),
    input,
    el('.group-caption', { text: t('rate_term') }),
    term,
    el('.setting-hint', { text: t('rate_manual_hint') }),
    err, saveBtn, resetBtn,
  ]);
  const modal = sheet(t('rate_manual_title', { code: target }), body, { onClose: () => { if (!saved && onDone) onDone(false); } });
  input.addEventListener('input', () => { input.value = input.value.replace(/[^\d.,]/g, ''); });
  saveBtn.addEventListener('click', async () => {
    const v = parseFloat((input.value || '').replace(',', '.'));
    if (!(v > 0)) { err.textContent = t('invalid_amount'); return; }
    const until = new Date(); until.setDate(until.getDate() + days); until.setHours(23, 59, 59, 0);
    // Курс к основной: 1 code = v ref → code→base = v·(ref→base); для основной
    // валюты (1 base = v ref) — ref→base = 1/v.
    const toBase = code === base ? 1 / v : v * store.rateToBase(ref);
    const next = { ...(store.getState().settings.manualRates || {}) };
    next[target] = { rate: preciseRate(toBase), until: until.getTime() };
    await store.setSetting('manualRates', next);
    toast(t('rate_manual_saved', { code: target, date: formatDate(dateISO(until), { day: 'numeric', month: 'long' }) }));
    saved = true; modal.close(); if (onDone) onDone(true);
  });
  if (resetBtn) resetBtn.addEventListener('click', async () => {
    const next = { ...(store.getState().settings.manualRates || {}) };
    delete next[target];
    await store.setSetting('manualRates', next);
    saved = true; modal.close(); if (onDone) onDone(true);
  });
  setTimeout(() => input.focus(), 250);
}

export function openRateDialog(code, onDone) {
  const base = store.baseCurrency();
  let saved = false;
  const known = store.rateToBase(code);
  const input = el('input.select', { type: 'text', inputmode: 'decimal', placeholder: '0', value: known ? String(known) : '' });
  const err = el('.form-error');
  const saveBtn = el('button.btn-primary', { type: 'button', text: t('save') });
  const body = el('.form', {}, [
    el('.rate-dialog-q', { text: `1 ${code} = ? ${base}` }),
    input, err, saveBtn,
  ]);
  const modal = sheet(t('rate_to_base', { base }), body, { onClose: () => { if (!saved) onDone(false); } });
  input.addEventListener('input', () => { input.value = input.value.replace(/[^\d.,]/g, ''); });
  saveBtn.addEventListener('click', async () => {
    const v = parseFloat((input.value || '').replace(',', '.'));
    if (!(v > 0)) { err.textContent = t('invalid_amount'); return; }
    const next = { ...(store.getState().settings.rates || {}) };
    next[code] = preciseRate(v);
    await store.setSetting('rates', next);
    await store.repairRates();
    saved = true; modal.close(); onDone(true);
  });
  setTimeout(() => input.focus(), 250);
}

// opts: { amount, currency } — открыть сразу с набранной суммой и её валютой
// (долгое нажатие на «.» после ввода суммы на главном экране).
export function openConverter(opts = {}) {
  const base = store.baseCurrency();
  const codes = Object.keys(CURRENCIES);
  const rateFor = (c) => (c === base ? 1 : store.rateToBase(c));
  const uniq = (arr) => [...new Set(arr.filter((c) => c && CURRENCIES[c]))];

  // Список валют конвертера: по умолчанию короткий (до 5 + основная) — текущая
  // валюта, валюта страны, где вы находитесь, валюты ваших операций, затем
  // доллар/евро. Остальные — «Добавить валюту»; удаление — свайпом влево.
  const local = localCurrency();
  // Валюты, которыми вы реально пользуетесь (операции и категории), — по частоте.
  const usedCurrencies = () => {
    const cnt = new Map();
    const st = store.getState();
    for (const x of st.transactions) if (x.currency) cnt.set(x.currency, (cnt.get(x.currency) || 0) + 1);
    for (const c of st.categories) if (c.currency) cnt.set(c.currency, (cnt.get(c.currency) || 0) + 1);
    return [...cnt.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
  };
  const getList = () => {
    const s = store.getState().settings;
    if (Array.isArray(s.convCurrencies)) return uniq(s.convCurrencies).filter((c) => c !== base);
    return uniq([store.currentCurrency(), local, ...usedCurrencies(), 'USD', 'EUR', 'GBP', 'CNY'])
      .filter((c) => c !== base).slice(0, 5);
  };
  // Разово: раньше список по умолчанию включал ВСЕ валюты с курсом (огромный
  // список). Если он «раздут» — возвращаемся к короткому списку по умолчанию.
  if (!store.getState().settings.convListV2) {
    const cl = store.getState().settings.convCurrencies;
    if (Array.isArray(cl) && cl.length > 6) store.setSetting('convCurrencies', null);
    store.setSetting('convListV2', true);
  }
  const setList = (arr) => store.setSetting('convCurrencies', arr);

  // Стартовая пара: «ИЗ» — всегда текущая валюта (выбранная на колёсике у
  // суммы). «В» — последняя выбранная, если она другая; иначе основная; а если
  // текущая и есть основная — валюта страны, где вы находитесь (иначе $/€).
  const defOther = local && local !== base ? local : (base !== 'USD' ? 'USD' : 'EUR');
  const s0 = store.getState().settings;
  const cur = store.currentCurrency();
  let from = opts.currency && CURRENCIES[opts.currency] ? opts.currency : cur && CURRENCIES[cur] ? cur : base;
  let to = s0.convTo && CURRENCIES[s0.convTo] && s0.convTo !== from ? s0.convTo
    : (from !== base ? base : defOther);
  if (from === to) to = from === 'USD' ? 'EUR' : 'USD';

  const body = el('.form');
  const startAmt = Number(opts.amount) > 0 ? String(Math.round(Number(opts.amount) * 100) / 100) : '100';
  const amountInput = el('input.select.conv-amount', { type: 'text', inputmode: 'decimal', value: startAmt });
  amountInput.addEventListener('input', () => { amountInput.value = amountInput.value.replace(/[^\d.,]/g, ''); calc(); });
  const fromSel = el('select.select');
  const toSel = el('select.select');
  const result = el('.conv-result');
  const status = el('.conv-status');

  const amount = () => parseFloat((amountInput.value || '').replace(',', '.')) || 0;
  // a единиц валюты f → в валюте c (через основную). null — курса нет.
  const convert = (a, f, c) => { const rf = rateFor(f), rc = rateFor(c); return rf == null || rc == null ? null : a * rf / rc; };

  const fillOptions = (sel, val) => {
    const opts = uniq([base, ...getList(), from, to]);
    clear(sel);
    for (const c of opts) sel.appendChild(el('option', { value: c }, `${c} · ${sym(c)}`));
    sel.value = val;
  };

  const listWrap = el('.trx-group.conv-list');
  const calc = () => {
    const a = amount();
    const out = convert(a, from, to);
    result.textContent = out == null ? t('rate_unknown') : `${fmtNum(a)} ${sym(from)} = ${fmtNum(out)} ${sym(to)}`;
    // Живой пересчёт: та же сумма во всех валютах списка.
    listWrap.querySelectorAll('[data-cur]').forEach((node) => {
      const c = node.dataset.cur;
      const v = convert(a, from, c);
      node.querySelector('.conv-val').textContent = v == null ? '—' : `${fmtNum(v)} ${sym(c)}`;
    });
  };

  const drawList = () => {
    clear(listWrap);
    const rows = uniq([base, ...getList()]).filter((c) => c !== from);
    for (const c of rows) {
      const r = rateFor(c);
      // Курс строки — к первой валюте пары («1 UZS = 1,5 Rp»); если она основная —
      // к основной, как раньше. У строки основной валюты при другой первой — её курс.
      const rf = rateFor(from);
      const refCur = rf ? from : base;
      const rel = r != null && rf ? r / (refCur === from ? rf : 1) : r;
      const man = store.manualRate(c === base ? from : c);
      const manTxt = man ? ' · ' + t('rate_manual_until', { date: formatDate(dateISO(new Date(man.until)), { day: 'numeric', month: 'short' }) }) : '';
      const rateBtn = el('button.conv-rate-btn' + (man ? '.manual' : ''), {
        type: 'button',
        text: (c === base && refCur === base) ? (CURRENCIES[c].name || '')
          : (rel == null ? t('set_rate') : `1 ${c} = ${fmtNum(rel)} ${sym(refCur)}${manTxt}`),
        onClick: (e) => {
          e.stopPropagation();
          if (c === base && from === base) return;
          // Курса нет — задать постоянный; есть — ручной на срок к первой валюте.
          if (c !== base && r == null) openRateDialog(c, (ok) => { if (ok) redraw(); });
          else openManualRateDialog(c, (ok) => { if (ok) redraw(); }, from);
        },
      });
      const content = el('.conv-row', { dataset: { cur: c } }, [
        el('span.conv-flag', { text: currencyFlag(c) }),
        el('.conv-row-main', {}, [el('.conv-code', { text: c }), rateBtn]),
        el('.conv-val'),
      ]);
      // Тап по строке — сделать её валютой «в». Долгое нажатие — ручной курс на срок.
      let holdT = null, held = false, sx = 0, sy = 0;
      const cancelHold = () => { clearTimeout(holdT); holdT = null; };
      content.addEventListener('pointerdown', (e) => {
        if (c === base && from === base) return;
        held = false; sx = e.clientX; sy = e.clientY;
        holdT = setTimeout(() => {
          held = true; holdT = null;
          if (navigator.vibrate) { try { navigator.vibrate(12); } catch (er) {} }
          openManualRateDialog(c, (ok) => { if (ok) redraw(); }, from);
        }, 550);
      });
      content.addEventListener('pointermove', (e) => { if (holdT && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancelHold(); });
      content.addEventListener('pointerup', cancelHold);
      content.addEventListener('pointercancel', cancelHold);
      content.addEventListener('contextmenu', (e) => e.preventDefault());
      content.addEventListener('click', () => { if (held) { held = false; return; } to = c; toSel.value = c; store.setSetting('convTo', c); calc(); });
      listWrap.appendChild(c === base ? content : swipeDeleteRow(content, async () => {
        await setList(getList().filter((x) => x !== c));
        redraw();
      }));
    }
  };

  const showStatus = () => {
    const ts = store.getState().settings.ratesUpdatedAt;
    status.textContent = ts ? t('rates_time', { time: new Date(ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }) : '';
  };
  const redraw = () => { fillOptions(fromSel, from); fillOptions(toSel, to); drawList(); calc(); showStatus(); };

  fromSel.addEventListener('change', () => { from = fromSel.value; store.setSetting('convFrom', from); drawList(); calc(); });
  toSel.addEventListener('change', () => { to = toSel.value; store.setSetting('convTo', to); calc(); });
  const swapBtn = el('button.conv-swap', {
    type: 'button', 'aria-label': t('swap_currencies'), text: '⇄',
    onClick: () => {
      [from, to] = [to, from];
      fromSel.value = from; toSel.value = to;
      store.setSetting('convFrom', from); store.setSetting('convTo', to);
      drawList(); calc();
    },
  });

  // Добавление валюты — выбор из ещё не добавленных.
  const openAdd = () => {
    const have = uniq([base, ...getList()]);
    const remaining = codes.filter((c) => !have.includes(c));
    if (!remaining.length) { toast('—'); return; }
    const listEl = el('.trx-group');
    for (const c of remaining) {
      listEl.appendChild(el('button.conv-add-row', {
        type: 'button',
        onClick: async () => {
          await setList([...getList(), c]); pickerModal.close();
          if (await ensureRate(c)) redraw(); else redraw();
        },
      }, [
        el('span.conv-flag', { text: currencyFlag(c) }),
        el('span', { text: `${c} · ${sym(c)} — ${CURRENCIES[c].name || ''}`.trim() }),
      ]));
    }
    const pickerModal = sheet(t('add_currency'), el('.form', {}, [listEl]));
  };
  const addBtn = el('button.btn-upload', { type: 'button', text: '＋ ' + t('add_currency'), onClick: openAdd });

  const refresh = async (force) => {
    status.textContent = t('rates_loading');
    const ok = await updateRates({ force });
    redraw();
    if (force) toast(ok ? t('rates_updated') : t('rates_error'));
    else if (!ok) status.textContent = t('rates_error');
  };
  // «Обновить курсы онлайн» — и сбросить ручные курсы: всё снова по умолчанию.
  const updateBtn = el('button.btn-upload', { type: 'button', text: '🔄 ' + t('update_rates'), onClick: async () => {
    const had = Object.keys(store.getState().settings.manualRates || {}).length;
    if (had) { await store.setSetting('manualRates', {}); toast(t('rates_manual_cleared')); redraw(); }
    refresh(true);
  } });

  body.append(
    field(t('amount'), amountInput).row,
    el('.conv-pair', {}, [fromSel, swapBtn, toSel]),
    result,
    el('.group-caption', { text: t('conv_other') }),
    listWrap,
    addBtn,
    updateBtn,
    status,
  );
  redraw();
  sheet(t('converter'), body, { full: true });
  // Курсы обновляются автоматически, если устарели.
  refresh(false);
}

// ---- Тема ----

const MOON_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1z"/></svg>';
const SUN_SVG = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4.2" fill="currentColor" stroke="none"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.55 1.55M17.15 17.15l1.55 1.55M5.3 18.7l1.55-1.55M17.15 6.85l1.55-1.55"/></svg>';

// Значки категорий: слева — в цветном квадрате, справа — только рисунок.
const ICON_TILE_SVG = '<svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor"><path fill-rule="evenodd" d="M7 2h10a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5zM12 6.2L6 11.6h1.8V17H11v-3.4h2V17h3.2v-5.4H18z"/></svg>';
const ICON_PLAIN_SVG = '<svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor"><path d="M12 2.5L2.5 11h2.8v10h5v-5.3h3.4V21h5V11h2.8z"/></svg>';

// Ползунок с двумя положениями (тема; значки): значки по краям дорожки, на
// бегунке — значок выбранного положения. Тап — переключает, бегунок можно и
// перетащить пальцем — решает сторона, где его отпустили. value: 'left'|'right'.
function slideSwitch({ value, onChange, left, right, cls, label }) {
  const svg = (html) => { const s = el('span'); s.innerHTML = html; return s.firstChild; };
  const knob = el('span.theme-knob', {}, [
    el('span.tk-ico.tk-l', {}, [svg(left)]),
    el('span.tk-ico.tk-r', {}, [svg(right)]),
  ]);
  const btn = el('button.theme-switch.' + cls, { type: 'button', role: 'switch' }, [
    el('span.ts-ico.ts-l', {}, [svg(left)]),
    el('span.ts-ico.ts-r', {}, [svg(right)]),
    knob,
  ]);
  let cur = value;
  const paint = () => {
    btn.classList.toggle('left', cur === 'left');
    btn.setAttribute('aria-checked', String(cur === 'right'));
    btn.setAttribute('aria-label', label(cur));
  };
  const set = (v) => {
    if (v === cur) return;
    cur = v; paint();
    if (navigator.vibrate) { try { navigator.vibrate(8); } catch (e) { /* нет вибро */ } }
    onChange(v);
  };
  const flip = () => set(cur === 'left' ? 'right' : 'left');
  paint();

  // Перетаскивание бегунка.
  let drag = null;
  btn.addEventListener('pointerdown', (e) => {
    const r = btn.getBoundingClientRect(), k = knob.getBoundingClientRect();
    const max = r.width - k.width - 6;
    drag = { x0: e.clientX, max, base: cur === 'left' ? 0 : max, moved: false };
    try { btn.setPointerCapture(e.pointerId); } catch (err) { /* ок */ }
  });
  btn.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x0;
    if (!drag.moved && Math.abs(dx) < 4) return;
    drag.moved = true;
    btn.classList.add('dragging');
    const x = Math.max(0, Math.min(drag.max, drag.base + dx));
    knob.style.transform = `translateX(${x}px)`;
    drag.x = x;
  });
  const end = (cancel) => {
    if (!drag) return;
    const d = drag; drag = null;
    btn.classList.remove('dragging');
    knob.style.transform = '';
    if (cancel) return;
    if (d.moved) set(d.x < d.max / 2 ? 'left' : 'right');
    else flip();
  };
  btn.addEventListener('pointerup', () => end(false));
  btn.addEventListener('pointercancel', () => end(true));
  // Клавиатура (Enter/пробел дают click без pointer-событий).
  btn.addEventListener('click', (e) => { if (e.detail === 0) flip(); });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') set('left');
    if (e.key === 'ArrowRight') set('right');
  });
  return btn;
}

// Только светлая/тёмная. Любое иное значение (наследие: system/manual) трактуем
// как светлую — при инициализации store оно уже приводится к конкретной теме.
// animate — плавное затухание/просветление всего экрана (при переключении в
// Настройках). Где есть View Transitions (iOS 18+) — кроссфейд снимков экрана:
// меняется всё сразу, включая картинки и градиенты. Иначе — временный класс,
// включающий переходы цветов у всех элементов.
const THEME_FADE_MS = 500;
let themeFadeTimer = 0, themeSaveTimer = 0;
// Режим «значки без фона»: класс на <html>, всё остальное — в CSS.
const ICON_FADE_MS = 350;
let plainSaveTimer = 0;
export function applyIconsPlain(on, { animate = false } = {}) {
  const root = document.documentElement;
  if (root.classList.contains('icons-plain') === !!on) return;
  const set = () => root.classList.toggle('icons-plain', !!on);
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (animate && !reduce && document.startViewTransition) {
    root.style.setProperty('--theme-fade', ICON_FADE_MS + 'ms');
    root.classList.add('theme-vt');
    try {
      document.startViewTransition(set).finished.finally(() => root.classList.remove('theme-vt'));
      return;
    } catch (e) { root.classList.remove('theme-vt'); }
  }
  set();
}

export function applyTheme(theme, { animate = false } = {}) {
  const root = document.documentElement;
  const v = theme === 'dark' ? 'dark' : 'light';
  if (root.getAttribute('data-theme') === v) return;
  const set = () => root.setAttribute('data-theme', v);
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!animate || reduce || !root.hasAttribute('data-theme')) { set(); return; }
  root.style.setProperty('--theme-fade', THEME_FADE_MS + 'ms');
  if (document.startViewTransition) {
    root.classList.add('theme-vt');
    try {
      const tr = document.startViewTransition(set);
      tr.finished.finally(() => root.classList.remove('theme-vt'));
      return;
    } catch (e) { root.classList.remove('theme-vt'); }
  }
  root.classList.add('theme-fading');
  set();
  clearTimeout(themeFadeTimer);
  themeFadeTimer = setTimeout(() => root.classList.remove('theme-fading'), THEME_FADE_MS + 40);
}
