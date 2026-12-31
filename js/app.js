// app.js — точка входа: инициализация store, переключение разделов,
// всплывающее меню (гамбургер ☰) вверху, плавающая кнопка «+»,
// регистрация Service Worker.

import * as store from './store.js';
import { t, dir, availableLangs, LANG_NAMES } from './i18n.js';
import { el, clear, afterTouch, dropAfterTouch } from './dom.js';
import { renderHome, promptDuePending, closeSwipe, noteTyping, saveOpenNote } from './views/transactions.js';
import { renderRecurring } from './views/recurring.js';
import { renderCards } from './views/cards.js';
import { renderAnalytics } from './views/analytics.js';
import { renderForecast, daysWord } from './views/forecast.js';
import { renderPlanning, receiveInvite, showLanding, processTogether } from './views/planning.js';
import * as together from './together.js';
import { renderBudgets } from './views/budgets.js';
import { renderSettings, applyTheme, applyIconsPlain, applyBackground, exportJSON } from './views/settings.js';
import { maybeOnboard } from './onboarding.js';
import { updateRates } from './rates.js';
import { dateISO } from './format.js';

// Иконка «Настройки» — та же схематичная шестерёнка, что и в шапке (см. index.html),
// чтобы в меню и на главном экране значок совпадал.
const GEAR_SVG = '<svg class="gear-icon" viewBox="276 517 193.5 193.5" fill="none" stroke="currentColor" stroke-width="15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M460.49,627.63V600H446.41a5.77,5.77,0,0,1-5.59-4.27,70,70,0,0,0-7.22-17.38,5.5,5.5,0,0,1,.82-6.69l10.14-10.13L425,542l-10,10a5.85,5.85,0,0,1-7.09.88,70.09,70.09,0,0,0-17.22-7.11,5.69,5.69,0,0,1-4.2-5.51V526.05H358.91v14.18a5.64,5.64,0,0,1-4.17,5.47,70,70,0,0,0-17.34,7.17,5.71,5.71,0,0,1-6.93-.85l-10-10L300.9,561.53l10,10a5.75,5.75,0,0,1,.85,7,70,70,0,0,0-7.16,17.34,5.61,5.61,0,0,1-5.44,4.15H285v27.63h13.87a6.06,6.06,0,0,1,5.85,4.48,70.17,70.17,0,0,0,7.14,17.11A5.59,5.59,0,0,1,311,656L300.9,666.1l19.54,19.54,10.15-10.14a5.48,5.48,0,0,1,6.67-.82,70.2,70.2,0,0,0,17.49,7.26,5.6,5.6,0,0,1,4.16,5.45v14.19h27.64v-14a5.85,5.85,0,0,1,4.32-5.66,70.08,70.08,0,0,0,17.1-7.07,5.85,5.85,0,0,1,7.1.87l9.95,9.95,19.54-19.54-9.95-9.94a5.87,5.87,0,0,1-.87-7.12,69.91,69.91,0,0,0,7.11-17.24,5.63,5.63,0,0,1,5.46-4.17Zm-85.28,33.8a47.68,47.68,0,1,1,45.13-45.13A47.68,47.68,0,0,1,375.21,661.43Z"/></svg>';

// Разделы приложения. Обзор — главный экран, остальные открываются из меню.
const SECTIONS = [
  { id: 'home',      icon: '🏠', labelKey: 'tab_home',      render: (r) => renderHome(r) },
  { id: 'analytics', icon: '📊', labelKey: 'tab_analytics', render: (r) => renderAnalytics(r) },
  { id: 'forecast',  icon: '📈', labelKey: 'tab_forecast',  render: (r) => renderForecast(r) },
  { id: 'planning',  icon: '🧮', labelKey: 'tab_planning',  render: (r) => renderPlanning(r) },
  { id: 'budgets',   icon: '🎯', labelKey: 'tab_budgets',   render: (r) => renderBudgets(r) },
  { id: 'recurring', icon: '🔁', labelKey: 'tab_recurring', render: (r) => renderRecurring(r) },
  { id: 'cards',     icon: '💳', labelKey: 'tab_cards',     render: (r) => renderCards(r) },
  { id: 'settings',  icon: '⚙️', labelKey: 'settings_title', render: (r) => renderSettings(r, rerenderAll) },
];

let activeSection = 'home';
const content = document.getElementById('content');
const menuBtn = document.getElementById('menu-btn');
const backBtn = document.getElementById('back-btn');
const modeLabel = document.getElementById('mode-label');
const headBalance = document.getElementById('head-balance');
const settingsBtn = document.getElementById('settings-btn');
const budgetRing = document.getElementById('budget-ring');

// Куда ведёт «Назад»: на главную, а из раздела, открытого в настройках, — обратно в
// настройки на то же место.
let back = { id: 'home', top: 0 };
export function goSection(id, from = null) { back = from || { id: 'home', top: 0 }; activeSection = id; renderSection(); }

// Перерисовка от фоновых изменений: пока набирают комментарий или держат палец на
// экране, подождёт.
const redraw = () => { if (!noteTyping() && !afterTouch(redraw)) renderSection(); };

let lastRenderedSection = null;
function renderSection() {
  dropAfterTouch(redraw);
  closeSwipe();   // открытая строка истории: набранный комментарий — сначала в базу
  // Сохраняем прокрутку при перерисовке того же раздела (например, после
  // удаления операции из истории по подписке store) — иначе экран «прыгал»
  // наверх. При переходе в другой раздел прокрутку сбрасываем.
  const sameSection = lastRenderedSection === activeSection;
  const prevScroll = content.scrollTop;
  clear(content);
  const onHome = activeSection === 'home';
  // Шапка с балансом/меткой окна, сигнал лимита и иконка Аналитики — на «Обзоре».
  if (!onHome) {
    content.classList.remove('fit-mode');
    if (modeLabel) { modeLabel.textContent = ''; modeLabel.className = ''; modeLabel.style.minWidth = ''; }
    if (headBalance) { headBalance.textContent = ''; headBalance.style.display = 'none'; }
    if (budgetRing) { clear(budgetRing); budgetRing.style.display = 'none'; }
  }
  if (settingsBtn) settingsBtn.style.display = onHome ? '' : 'none';
  // Кнопка «Назад» — только в разделах (не на «Главной»), см. back выше.
  if (backBtn) backBtn.style.display = onHome ? 'none' : '';
  const section = SECTIONS.find((x) => x.id === activeSection);
  section.render(content);
  content.scrollTop = sameSection ? prevScroll : 0;
  lastRenderedSection = activeSection;
  if (onHome) maybeBackupBanner();
}

// Мягкое напоминание о резервной копии: данные хранятся только на устройстве,
// и некоторые браузеры (особенно iOS Safari без установки на экран «Домой»)
// могут их удалить. Ненавязчиво: только на «Обзоре», при накопленных данных,
// не чаще раза в снуз-период, с кнопкой «Позже».
function maybeBackupBanner() {
  const s = store.getState().settings;
  if (store.getState().transactions.length < 5) return;
  const now = Date.now();
  if (s.backupSnoozeUntil && now < s.backupSnoozeUntil) return;
  const last = s.lastBackupAt || 0;
  const MONTH = 30 * 24 * 3600 * 1000;
  if (last && now - last < MONTH) return;
  const banner = el('.backup-banner', {}, [
    el('.backup-banner-text', { text: t('backup_reminder') }),
    el('.backup-banner-actions', {}, [
      el('button.backup-btn.primary', { type: 'button', text: t('backup_now'), onClick: () => { banner.remove(); exportJSON(); } }),
      el('button.backup-btn', { type: 'button', text: t('later'), onClick: async () => { banner.remove(); await store.setSetting('backupSnoozeUntil', Date.now() + 21 * 24 * 3600 * 1000); } }),
    ]),
  ]);
  content.insertBefore(banner, content.firstChild);
}

// Всплывающее меню со всеми пятью разделами.
function openMenu() {
  const backdrop = el('.menu-backdrop', { role: 'dialog', 'aria-modal': 'true' });
  const panel = el('.menu-panel');
  for (const s of SECTIONS) {
    panel.appendChild(el('button.menu-item', {
      type: 'button',
      class: s.id === activeSection ? 'active' : '',
      onClick: () => { goSection(s.id); close(); },
    }, [
      s.id === 'settings' ? el('.menu-item-icon', { html: GEAR_SVG }) : el('.menu-item-icon', { text: s.icon }),
      el('.menu-item-label', { text: t(s.labelKey) }),
      s.id === activeSection ? el('.menu-item-check', { text: '✓' }) : null,
    ]));
  }
  backdrop.appendChild(panel);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.body.appendChild(backdrop);
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => backdrop.classList.add('open'));

  function close() {
    backdrop.classList.remove('open');
    document.body.classList.remove('modal-open');
    setTimeout(() => backdrop.remove(), 220);
  }
}

// Маленькое меню под заголовком «Расходы ⌄»: два окна, текущее отмечено.
// Выбор другого — та же анимация перелистывания, что и у свайпа.
function openModeMenu() {
  const cur = modeLabel.classList.contains('income') ? 'income' : 'expense';
  const backdrop = el('.menu-backdrop.mode-menu-backdrop', { role: 'dialog', 'aria-modal': 'true' });
  const r = modeLabel.getBoundingClientRect();
  const panel = el('.menu-panel.mode-menu', { style: { top: Math.round(r.bottom + 6) + 'px', left: Math.max(8, Math.round(r.left - 6)) + 'px' } });
  for (const m of ['expense', 'income']) {
    panel.appendChild(el('button.menu-item', {
      type: 'button', class: m === cur ? 'active' : '',
      onClick: () => { close(); if (m !== cur && content._switchMode) setTimeout(() => content._switchMode(m), 60); },
    }, [
      el('span.mode-dot.' + m, { 'aria-hidden': 'true' }),
      el('.menu-item-label', { text: t(m) }),
      m === cur ? el('.menu-item-check', { text: '✓' }) : null,
    ]));
  }
  backdrop.appendChild(panel);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.body.appendChild(backdrop);
  modeLabel.classList.add('open');
  requestAnimationFrame(() => backdrop.classList.add('open'));
  function close() {
    backdrop.classList.remove('open');
    modeLabel.classList.remove('open');
    setTimeout(() => backdrop.remove(), 220);
  }
}

// Направление письма (для арабского — справа налево) и язык документа.
function applyDir() {
  document.documentElement.lang = store.getState().settings.language || 'ru';
  document.documentElement.dir = dir();
}

// Название значка на домашнем экране — на языке приложения. Android берёт его
// из манифеста, iOS — из apple-mobile-web-app-title: подменяем оба при каждой
// смене языка. Пока язык не выбран (первый запуск) — по языку системы.
function applyInstallLang() {
  const s = store.getState().settings;
  const langs = availableLangs();
  let lang = s.langChosen ? s.language : null;
  if (!lang) {
    const nav = (navigator.languages || [navigator.language]).map((l) => String(l || '').slice(0, 2).toLowerCase());
    lang = nav.find((l) => langs.includes(l)) || 'en';
  }
  if (!langs.includes(lang)) lang = 'ru';
  const link = document.querySelector('link[rel="manifest"]');
  const href = `manifest.${lang}.webmanifest`;
  if (link && link.getAttribute('href') !== href) link.setAttribute('href', href);
  const apple = document.querySelector('meta[name="apple-mobile-web-app-title"]');
  if (apple) apple.setAttribute('content', t('app_name'));
}

function rerenderAll() {
  document.title = t('app_name');
  applyDir();
  applyInstallLang();
  renderSection();
}

// Экран выбора языка при первом запуске.
function openLanguageOnboarding(onDone) {
  const backdrop = el('.onboard-backdrop', {}, [
    el('.onboard-card', {}, [
      el('.onboard-emoji', { text: '🌍' }),
      el('.onboard-title', { text: 'Выберите язык · Choose language' }),
      el('.onboard-langs', {}, availableLangs().map((code) =>
        el('button.onboard-lang', {
          type: 'button',
          onClick: async () => {
            await store.setSetting('language', code);
            await store.setSetting('langChosen', true);
            backdrop.remove();
            document.body.classList.remove('modal-open');
            onDone();
          },
        }, [
          el('span.onboard-lang-native', { text: LANG_NAMES[code] }),
          el('span.onboard-lang-code', { text: code.toUpperCase() }),
        ]))),
    ]),
  ]);
  document.body.appendChild(backdrop);
  document.body.classList.add('modal-open');
}

// Встраиваем SVG-спрайт иконок категорий в документ, чтобы <use href="#..">
// работал как ссылка внутри документа (надёжно на всех браузерах, в т.ч. iOS).
async function injectIconSprite() {
  if (document.getElementById('cat-icon-sprite')) return;
  try {
    const txt = await fetch('icons/ui-icons.svg').then((r) => r.text());
    const holder = document.createElement('div');
    holder.id = 'cat-icon-sprite';
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    holder.innerHTML = txt;
    document.body.insertBefore(holder, document.body.firstChild);
  } catch (e) { /* офлайн без кэша — иконки появятся при следующей загрузке */ }
}

// Сообщение «Прогноз и планирование доступны» — один раз, когда выполнены
// все условия (30 дней с первой записи + есть и доходы, и расходы). Не
// перебивает тур, другие диалоги и открытые формы — ждёт следующей проверки.
let announcing = false;
async function maybeAnnounceForecast() {
  if (announcing) return;
  const s = store.getState().settings;
  if (s.forecastUnlockedShown || !s.langChosen || !s.onboarded) return;
  if (!store.forecastReadiness().ready) return;
  if (document.visibilityState !== 'visible') return;
  if (document.querySelector('.tour-overlay, .onboard-backdrop, .alert-backdrop, .sheet-backdrop')) return;
  announcing = true;
  try {
    await store.setSetting('forecastUnlockedShown', true);   // показываем один раз
    const rd = store.forecastReadiness();
    const v = await new Promise((resolve) => {
      const backdrop = el('.alert-backdrop');
      const done = (val) => { backdrop.classList.remove('open'); setTimeout(() => backdrop.remove(), 200); resolve(val); };
      const box = el('.alert.unlock-alert', {}, [
        el('.unlock-icon', { 'aria-hidden': 'true', text: '📈' }),
        el('.unlock-title', { text: t('fc_unlock_title') }),
        el('.alert-msg.unlock-msg', { text: t('fc_unlock_msg', { n: rd.passed, d: daysWord(rd.passed) }) }),
        el('.alert-actions.alert-actions-col', {}, [
          el('button.alert-btn.unlock-main', { type: 'button', text: t('fc_unlock_open_fc'), onClick: () => done('forecast') }),
          el('button.alert-btn', { type: 'button', text: t('fc_unlock_open_pl'), onClick: () => done('planning') }),
          el('button.alert-btn.unlock-later', { type: 'button', text: t('fc_unlock_later'), onClick: () => done(null) }),
        ]),
      ]);
      backdrop.appendChild(box);
      document.body.appendChild(backdrop);
      requestAnimationFrame(() => backdrop.classList.add('open'));
    });
    if (v) goSection(v);
  } finally { announcing = false; }
}

async function main() {
  await store.init();
  await injectIconSprite();
  applyTheme(store.getState().settings.theme);
  applyIconsPlain(!!store.getState().settings.iconsPlain);
  applyBackground();

  menuBtn.addEventListener('click', openMenu);
  // «Расходы ⌄» в шапке главного экрана: тап открывает выбор окна.
  if (modeLabel) {
    modeLabel.setAttribute('role', 'button');
    modeLabel.addEventListener('click', () => { if (activeSection === 'home' && modeLabel.textContent) openModeMenu(); });
  }
  if (backBtn) backBtn.addEventListener('click', () => { const { id, top } = back; goSection(id); content.scrollTop = top; });
  if (settingsBtn) settingsBtn.addEventListener('click', () => goSection('settings'));
  document.addEventListener('go-section', (e) => goSection(e.detail, activeSection === 'settings' && e.detail !== 'home' ? { id: 'settings', top: content.scrollTop } : null));

  // Тень под верхней планкой глубже, когда содержимое прокручено под неё.
  const onContentScroll = () => document.body.classList.toggle('content-scrolled', content.scrollTop > 2);
  content.addEventListener('scroll', onContentScroll, { passive: true });

  // Перерисовка при изменении данных (только активный раздел).
  store.subscribe(redraw);

  // При смене размера/ориентации/видимой области пересчитываем, сколько строк
  // истории помещается на экране.
  let resizeTimer = null;
  const onViewportChange = () => {
    // Не перерисовываем, пока пользователь в поле ввода: открытие клавиатуры
    // меняет visualViewport и иначе рушит открытую строку (например поле
    // комментария в истории закрывалось при попытке поставить курсор).
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable)) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (activeSection === 'home') redraw(); }, 120);
  };
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('orientationchange', onViewportChange);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', onViewportChange);
  }

  rerenderAll();
  // Курсы валют: чиним операции с заведомо неверным курсом и обновляем курсы
  // онлайн, если они устарели (тихо, в фоне; повторно — при возврате в приложение).
  store.repairRates();
  updateRates();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') updateRates(); else saveOpenNote(); });
  // Запланированные операции: в их день спрашиваем «Записать?» — при запуске,
  // при возврате в приложение и при смене суток (если приложение открыто).
  let dayNow = dateISO();
  const checkDay = () => {
    if (dateISO() !== dayNow) { dayNow = dateISO(); redraw(); }   // «Сегодня/Завтра» в истории
    together.sync().catch(() => {});   // «Копить вместе»: свои числа и срок партнёра
    processTogether().catch(() => {}); // «принял/отклонил» и приглашение, открытое в Safari
    // Регулярные платежи: за день до даты — запланированная операция.
    store.syncSeries().catch(() => {}).then(() => {
      if (document.visibilityState === 'visible') promptDuePending();
    });
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(checkDay, 400); });
  setInterval(checkDay, 60000);
  window.addEventListener('online', () => updateRates());
  // Повторный расчёт после первой раскладки — геометрия экрана к этому моменту
  // окончательная (важно для корректного числа строк на реальных устройствах).
  requestAnimationFrame(() => { if (activeSection === 'home') renderSection(); });

  // Прогноз и планирование «открылись» (30 дней + есть доходы и расходы) —
  // один раз сообщаем об этом. Проверяем при запуске, при возврате в
  // приложение, раз в минуту и после любых изменений данных.
  setTimeout(maybeAnnounceForecast, 1500);
  setInterval(maybeAnnounceForecast, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(maybeAnnounceForecast, 1200); });
  store.subscribe(() => setTimeout(maybeAnnounceForecast, 1100));

  // Ссылка-приглашение «Копить вместе» (#t=… или старая #together=FT1.…).
  const handleInviteHash = async () => {
    if (!/^#(t|together)=/.test(location.hash)) return;
    const raw = decodeURIComponent(location.hash);
    history.replaceState(null, '', location.pathname + location.search);
    const inv = await together.parseAny(raw);
    if (!inv) return;
    // Это приложение (с экрана «Домой») или браузер, где уже ведётся учёт, —
    // сразу «Принять / Отклонить». Иначе (на iPhone ссылка открылась в Safari,
    // а данные — в приложении) — страница приглашения с «Открыть в „Финансах“».
    // На iPhone в Safari — всегда страница «Открыть в „Финансах“» (данные
    // приложения с экрана «Домой» отдельные, принимать здесь нельзя).
    if (together.inIPhoneSafari() || (!together.isStandalone() && !store.forecastReadiness().first)) { showLanding(inv); return; }
    const go = () => { goSection('planning'); setTimeout(() => receiveInvite(inv), 300); };
    if (!store.getState().settings.onboarded) setTimeout(go, 1500); else go();
  };
  window.addEventListener('hashchange', handleInviteHash);
  // Нажали на уведомление «Копить вместе» — открыть «Планирование».
  if (location.hash === '#planning') { history.replaceState(null, '', location.pathname + location.search); setTimeout(() => goSection('planning'), 300); }
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'open-planning') { goSection('planning'); setTimeout(() => processTogether().catch(() => {}), 500); }
  });
  setTimeout(handleInviteHash, 600);
  setTimeout(() => processTogether().catch(() => {}), 2500);

  // Первый запуск — предложить выбрать язык, затем показать вводный тур.
  if (!store.getState().settings.langChosen) {
    openLanguageOnboarding(() => { rerenderAll(); maybeOnboard(); });
  } else {
    maybeOnboard();   // язык уже выбран, но тур ещё не показывали
    setTimeout(() => promptDuePending(), 700);
  }

  // Service Worker для офлайн-работы и установки на домашний экран.
  if ('serviceWorker' in navigator) {
    // Когда новая версия SW берёт управление — перезагружаем страницу, чтобы
    // подхватить свежий код (иначе номер версии/правки могли «зависать» на
    // старом кэше). Только если раньше уже был контроллер — на первом запуске
    // лишней перезагрузки не будет.
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });
    navigator.serviceWorker.register('./service-worker.js')
      .then((reg) => { if (reg.update) reg.update(); })
      .catch(() => {});
  }
}

main();
