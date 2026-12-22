// views/planning.js — Планирование: цель (сумма + название) → примерная дата
// накопления по тренду доходов/расходов, плюс справка по займу.

import * as store from '../store.js';
import { t } from '../i18n.js';
import { el, clear, confirmDialog, choiceDialog, toast, sheet, field, toggle } from '../dom.js';
import { money, formatDate, CURRENCIES, dateISO } from '../format.js';
import { forecastWaitCard, daysWord } from './forecast.js';
import * as together from '../together.js';


export function renderPlanning(root) {
  clear(root);
  const base = store.baseCurrency();
  const sym = (CURRENCIES[base] && CURRENCIES[base].symbol) || base;
  root.appendChild(el('.screen-title', { text: t('tab_planning') }));

  // Форма новой цели.
  const nameInput = el('input.select', { type: 'text', placeholder: t('goal_name') });
  const amountInput = el('input.select', { type: 'text', inputmode: 'numeric', placeholder: `${t('goal_amount')}, ${sym}` });
  amountInput.addEventListener('input', () => { amountInput.value = amountInput.value.replace(/[^\d]/g, ''); });
  const readGoal = () => {
    const amount = parseInt(amountInput.value, 10);
    if (!amount || amount <= 0) return null;
    return { name: nameInput.value.trim() || '—', amount, currency: base };
  };
  const calcBtn = el('button.btn-primary', {
    type: 'button', text: t('calc'),
    onClick: async () => {
      const data = readGoal();
      if (!data) { amountInput.focus(); return; }
      await store.saveGoal(data);
      nameInput.value = ''; amountInput.value = '';
      toast(t('calc'));
      // Новая личная цель сдвигает совместный срок — партнёру сразу.
      if (together.state()) together.sync({ force: true });
    },
  });

  const rd = store.forecastReadiness();
  // «Копить вместе»: совместная цель (или ждущее приглашение).
  const tgActive = !!together.state();
  const tgPending = !!together.pendingInvite();
  const tgServer = !!together.apiUrl();
  // Кнопки «Копить вместе» / «по коду» — только когда подключён сервер.
  const tgOn = rd.ready && !tgActive && tgServer;
  // До месяца пользования кнопка видна, но заперта (замок, приглушена):
  // нажатие открывает полное объяснение и через сколько дней откроется.
  const tgLocked = !rd.ready && !tgActive && tgServer;   // с замком — и при ждущем приглашении

  // Кнопка «Копить вместе» — рядом с «Рассчитать», сразу на виду.
  const formKids = [nameInput, el('div', { style: { height: '10px' } }), amountInput, el('div', { style: { height: '12px' } })];
  if (tgOn || tgLocked) {
    const tgBtn = el('button.tg-form-btn' + (tgLocked ? '.locked' : ''), {
      type: 'button',
      'aria-disabled': tgLocked ? 'true' : null,
      onClick: async () => {
        if (tgLocked) { openTogetherInfo(); return; }
        const data = readGoal();
        if (!data) { toast(t('tg_enter_goal')); (nameInput.value ? amountInput : nameInput).focus(); return; }
        const g = await store.saveGoal(data);
        nameInput.value = ''; amountInput.value = '';
        startTogether(g);
      },
    }, [
      el('span', { html: PEOPLE_SVG }), el('span', { text: t('tg_btn') }),
      tgLocked ? el('span.tg-lock', { html: LOCK_SVG }) : null,
    ]);
    formKids.push(el('.pl-btns', {}, [calcBtn, tgBtn]));
    if (tgLocked) {
      formKids.push(el('button.tg-form-note', { type: 'button', onClick: () => openTogetherInfo() }, [
        el('span', { text: lockNote(rd) + ' ' }), el('span.tg-form-more', { text: t('tg_more') + ' ›' }),
      ]));
    }
  } else {
    formKids.push(calcBtn);
  }
  root.appendChild(el('.card', {}, formKids));

  // При совместной цели её исходная цель показывается только карточкой
  // «Вместе», остальные — личные.
  const goals = (tgActive ? together.personalGoals() : [...store.getState().goals]).sort((a, b) => b.createdAt - a.createdAt);
  if (tgActive) {
    root.appendChild(togetherCard());
    together.sync();   // тихо: свежие данные партнёра перерисуют экран
  } else if (tgPending) {
    root.appendChild(pendingInviteCard());
  }

  // Средний темп (в месяц). Как и прогноз — только после полного цикла
  // (30 дней с первой записи, есть доходы и расходы). До этого — компактная
  // карточка ожидания со счётчиком (объяснение — по «Подробнее»), чтобы цели
  // были видны без прокрутки.
  if (!rd.ready) {
    root.appendChild(compactWaitCard(rd));
  } else {
    const est0 = store.planningEstimate(0);
    // Нажатие — «Как посчитано»: период, доходы, расходы, регулярные, крупные траты.
    root.appendChild(el('button.card.avg-card', { type: 'button', onClick: () => openRateBreakdown() }, [
      el('.card-title', { text: t('monthly_rate') }),
      el('.avg-value', { class: est0.monthlyRate < 0 ? 'expense' : '', text: (est0.monthlyRate >= 0 ? '+' : '−') + money(Math.round(Math.abs(est0.monthlyRate)), base) }),
      el('.avg-how', { text: t('rb_tap') + ' ›' }),
    ]));
  }

  // Список целей.
  if (!goals.length) {
    // Совместная цель есть — значит, нет только личных.
    root.appendChild(el('.empty-inline', { text: t(tgActive ? 'no_personal_goals' : 'no_goals') }));
    if (tgServer && !tgActive && !tgPending) root.appendChild(pasteInviteBtn());
    return;
  }
  for (const g of goals) {
    const est = store.planningEstimate(g.amount);
    let resultNode;
    if (est.canBuyNow) {
      resultNode = el('.goal-result', {}, [
        el('.goal-eta', {}, [el('span.goal-eta-date', { text: '✅ ' + t('buy_now') })]),
        el('.goal-loan', { text: `${t('remaining_after')}: ${money(est.remainingAfter, base)}` }),
      ]);
    } else if (!est.enoughData) {
      // Срок появится сам, когда наберётся месяц данных.
      resultNode = el('.goal-note', { text: rd.first && rd.left > 0
        ? t('pl_goal_wait_days', { n: rd.left, d: daysWord(rd.left) })
        : t('pl_goal_wait') });
    } else if (!est.reachable) {
      resultNode = el('.goal-note.warn', { text: t('goal_unreachable') });
    } else {
      resultNode = el('.goal-result', {}, [
        el('.goal-eta', {}, [
          el('span.goal-eta-label', { text: t('goal_eta') + ' ' }),
          el('span.goal-eta-date', { text: formatDate(est.date, { day: 'numeric', month: 'long', year: 'numeric' }) }),
        ]),
        el('.goal-loan', { text: t('loan_info') }),
      ]);
    }
    // При совместной цели: метка «Личная» и переключатель «Копить раньше
    // совместной» — включён: сумма вычитается из своей доли в совместной.
    const before = g.beforeShared !== false;
    const shareRow = tgActive ? el('.goal-share', {}, [
      el('.goal-share-text', {}, [
        el('.goal-share-t', { text: t('tg_before_shared') }),
        el('.goal-share-h', { text: t(before ? 'tg_before_on' : 'tg_before_off') }),
      ]),
      toggle(before, async (v) => { await store.saveGoal({ ...g, beforeShared: v }); together.sync({ force: true }); }),
    ]) : null;
    root.appendChild(el('.card.goal-card', {}, [
      tgActive ? el('.goal-kind', { text: t('tg_personal') }) : null,
      el('.goal-head', {}, [
        el('.goal-name', { text: g.name }),
        el('.goal-amount', { text: money(g.amount, g.currency || base) }),
      ]),
      resultNode,
      shareRow,
      el('.goal-actions', {}, [
        // Копить вместе — после месяца пользования, если совместной цели ещё нет.
        tgOn ? el('button.goal-together', { type: 'button', onClick: () => startTogether(g) }, [
          el('span', { html: PEOPLE_SVG }), el('span', { text: t('tg_btn') }),
        ]) : null,
        // Куплено — цель уходит из расчёта (покупка уже есть в расходах,
        // иначе её сумма вычиталась бы из совместной дважды).
        tgActive ? el('button.goal-bought', {
          type: 'button', text: t('tg_bought'),
          onClick: async () => {
            const ok = await choiceDialog(t('tg_bought_q', { goal: g.name }), [{ label: t('tg_bought'), value: true, primary: true }, { label: t('cancel'), value: false }]);
            if (!ok) return;
            await store.deleteGoal(g.id);
            toast(t('tg_bought_toast', { goal: g.name }));
            together.sync({ force: true });
          },
        }) : null,
        el('button.goal-del', {
          type: 'button', text: t('delete'),
          onClick: async () => {
            if (!(await confirmDialog(t('confirm_delete')))) return;
            await store.deleteGoal(g.id);
            if (tgActive) together.sync({ force: true });
          },
        }),
      ]),
    ]));
  }
  if (tgServer && !tgActive && !tgPending) root.appendChild(pasteInviteBtn());
  if (tgOn) root.appendChild(el('button.tg-what', { type: 'button', text: t('tg_what_q'), onClick: () => openTogetherInfo() }));
}

// «Как посчитано»: из чего складывается средний темп в месяц.
function openRateBreakdown() {
  const b = store.rateBreakdown();
  const base = store.baseCurrency();
  const sgn = (v) => (v >= 0 ? '+' : '−') + money(Math.round(Math.abs(v)), base);
  const row = (label, value, cls = '') => el('.rb-row' + (cls ? '.' + cls : ''), {}, [el('span.rb-l', { text: label }), el('span.rb-v', { text: value })]);
  const cats = store.getState().categories;
  const topRows = b.top.map((x) => {
    const c = cats.find((k) => k.id === x.categoryId);
    const label = `${formatDate(x.date, { day: 'numeric', month: 'short' })} · ${(x.note || (c && store.categoryName(c)) || '—')}`;
    const cur = x.currency && x.currency !== base ? ` (${money(x.amount, x.currency)})` : '';
    return row(label, '−' + money(Math.round(store.baseAmount(x)), base) + cur, 'rb-top');
  });
  const body = el('.form.rb', {}, [
    el('.rb-period', { text: b.from ? t('rb_period', { date: formatDate(b.from, { day: 'numeric', month: 'long', year: 'numeric' }), n: b.span, d: daysWord(b.span) }) : '' }),
    row(t('rb_inc'), '+' + money(Math.round(b.inc), base)),
    row(t('rb_out'), '−' + money(Math.round(b.out), base)),
    row(t('rb_hist'), sgn(b.hist), 'rb-sub'),
    Math.round(b.series) ? row(t('rb_series'), sgn(b.series), 'rb-sub') : null,
    Math.round(b.planned) ? row(t('rb_planned'), sgn(b.planned), 'rb-sub') : null,
    row(t('rb_total'), sgn(b.total), 'rb-total' + (b.total < 0 ? '.neg' : '')),
    b.top.length ? el('.rb-h', { text: t('rb_top') }) : null,
    ...topRows,
    el('.setting-hint', { text: t('rb_hint') }),
  ]);
  sheet(t('rb_title'), body);
}

// ---- Копить вместе ---------------------------------------------------------
const PEOPLE_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3 19.5c.6-3.3 3-5.2 6-5.2s5.4 1.9 6 5.2"/><circle cx="17" cy="9" r="2.6"/><path d="M16.2 14.4c2.6.1 4.3 1.8 4.8 4.6"/></svg>';

const LOCK_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

// Подпись под запертой кнопкой: через сколько дней и что нужен месяц у обоих.
function lockNote(rd) {
  return rd.first && rd.left > 0 ? t('tg_lock_note', { n: rd.left, d: daysWord(rd.left) }) : t('tg_lock_note_later');
}

// Компактное ожидание полного цикла: маленькое кольцо со счётчиком,
// заголовок и «Прошло N из 30 дней»; длинное объяснение — по «Подробнее».
// Для редких состояний (нет записей / не хватает дохода) — обычная карточка.
function compactWaitCard(rd) {
  if (!(rd.first && rd.left > 0)) return forecastWaitCard(rd, 'pl');
  const R = 26, C = 2 * Math.PI * R;
  const frac = Math.min(1, rd.passed / store.FORECAST_DAYS);
  const ring = el('.plw-ring', {});
  ring.innerHTML =
    `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="${R}" class="fc-ring-bg"/>` +
    `<circle cx="32" cy="32" r="${R}" class="fc-ring-fg" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - frac)}" transform="rotate(-90 32 32)"/></svg>`;
  ring.appendChild(el('.plw-num', { text: String(rd.left) }));
  const msg = el('.plw-msg', { text: t('pl_msg') });
  msg.hidden = true;
  const more = el('button.plw-more', { type: 'button', text: t('tg_more') + ' ›', onClick: () => { msg.hidden = !msg.hidden; more.hidden = true; } });
  return el('.card.plw', {}, [
    el('.plw-row', {}, [
      ring,
      el('.plw-col', {}, [
        el('.plw-title', { text: t('pl_wait_title') }),
        el('.plw-sub', { text: t('fc_day_of', { n: rd.passed }) }),
        more,
      ]),
    ]),
    msg,
    !rd.hasIncome ? el('.fc-hint', { text: t('pl_hint_income') }) : null,
    el('.plw-hint', { text: t('fc_backdate') }),
  ]);
}

// Полное объяснение: что это, что видно, как пользоваться, когда доступно.
export function openTogetherInfo() {
  const rd = store.forecastReadiness();
  const sec = (title, text) => el('.tg-info-sec', {}, [el('.tg-info-t', { text: title }), el('.tg-info-p', { text })]);
  const when = rd.ready ? t('tg_info_ready')
    : rd.first && rd.left > 0 ? t('tg_info_when', { n: rd.left, d: daysWord(rd.left) })
    : t('tg_info_when_nofirst');
  let m;
  const body = el('.form.tg-info', {}, [
    el('.tg-invite-ic', { html: PEOPLE_SVG.replace(/width="18" height="18"/, 'width="34" height="34"') }),
    sec(t('tg_info_what_t'), t('tg_info_what')),
    sec(t('tg_info_see_t'), t('tg_info_see')),
    sec(t('tg_info_how_t'), t('tg_info_how')),
    sec(t('tg_info_personal_t'), t('tg_info_personal')),
    el('.tg-info-sec.tg-info-when' + (rd.ready ? '.ready' : ''), {}, [el('.tg-info-t', { text: t('tg_info_when_t') }), el('.tg-info-p', { text: when })]),
    el('button.btn-primary', { type: 'button', text: t('ob_done_btn'), onClick: () => m.close() }),
  ]);
  m = sheet(t('tg_invite_title'), body);
}

const longDate = (iso) => formatDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });
function etaText(r, alone = false) {
  if (!r) return '';
  if (r.kind === 'now') return t(alone ? 'tg_alone_now' : 'tg_now');
  if (r.kind === 'never') return t(alone ? 'tg_alone_never' : 'tg_unreachable');
  if (r.kind === 'date') return longDate(r.date);   // только дата — без «≈ N мес.»
  return '—';
}

function togetherCard() {
  const tg = together.state();
  const g = tg.goal || { name: '—', amount: 0 };
  const body = el('.tg-body', {}, [el('.goal-note', { text: '…' })]);
  const card = el('.card.goal-card.tg-card', {}, [
    el('.tg-badge', {}, [el('span', { html: PEOPLE_SVG }), el('span', { text: tg.partnerName ? t('tg_with', { name: tg.partnerName }) : t('tg_title') })]),
    el('.goal-head', {}, [
      el('.goal-name', { text: g.name }),
      el('.goal-amount', { text: money(g.amount, g.currency || store.baseCurrency()) }),
    ]),
    body,
  ]);
  together.estimate().then((e) => {
    if (!e) return;
    clear(body);
    const actions = [];
    if (e.state === 'waiting') {
      body.appendChild(el('.goal-note', { text: t('tg_wait_accept') }));
      actions.push(el('button.goal-together', { type: 'button', text: t('tg_resend'), onClick: () => openInvite() }));
    } else if (e.state === 'left') {
      body.appendChild(el('.goal-note.warn', { text: t('tg_left') }));
      actions.push(el('button.goal-together', { type: 'button', text: t('tg_resend'), onClick: () => openInvite() }));
    } else if (e.state === 'wait_both') {
      body.appendChild(el('.goal-note', { text: t('tg_wait_both', { n: e.waitLeft, d: daysWord(e.waitLeft) }) }));
      // «🔔 Напомнить <дата>» — когда общий срок будет готов.
      const due = new Date(); due.setDate(due.getDate() + e.waitLeft); due.setHours(10, 0, 0, 0);
      const r = together.reminder();
      body.appendChild(r
        ? el('.tg-remind-set', { text: t('tg_remind_set', { date: dayMonth(new Date(r.due)) }) })
        : el('button.tg-remind', { type: 'button', text: t('tg_remind_btn', { date: dayMonth(due) }), onClick: () => remindFlow(due, t('tg_push_ready', { goal: g.name })) }));
    } else if (e.state === 'no_rate') {
      body.appendChild(el('.goal-note.warn', { text: t('tg_no_rate', { cur: g.currency }) }));
    } else {
      const tgt = e.together;
      body.appendChild(el('.goal-result', {}, [
        tgt.kind === 'date'
          ? el('.goal-eta.tg-eta', {}, [el('span.goal-eta-label', { text: t('tg_eta') + ' ' }), el('span.goal-eta-date', { text: etaText(tgt) })])
          : el('.goal-eta.tg-eta', {}, [el('span.goal-eta-date', { class: tgt.kind === 'never' ? 'warn' : '', text: (tgt.kind === 'now' ? '✅ ' : '') + etaText(tgt) })]),
        el('.tg-alone', { text: t('tg_alone') + ' ' + etaText(e.mine, true) }),
      ]));
    }
    // Свои личные цели «раньше совместной» — видны только себе.
    if (e.ownNames && e.ownNames.length && e.state !== 'left') {
      body.appendChild(el('.tg-own', { text: t('tg_with_personal', { list: e.ownNames.join(', ') }) }));
    }
    if (e.offline) body.appendChild(el('.goal-loan', { text: t('tg_offline') }));
    else if (e.partnerTs && Date.now() - e.partnerTs > 3 * 86400000) body.appendChild(el('.goal-loan', { text: t('tg_updated', { date: formatDate(new Date(e.partnerTs).toISOString().slice(0, 10), { day: 'numeric', month: 'long' }) }) }));
    body.appendChild(el('.goal-loan', { text: t('tg_privacy') }));
    // Открыто в Safari на iPhone — данные приложения с экрана «Домой» отдельные:
    // предлагаем перенести совместную цель туда.
    if (together.inIPhoneSafari()) {
      body.appendChild(el('.tg-move', {}, [
        el('.tg-move-t', { text: t('tg_move_hint') }),
        el('button.tg-remind', { type: 'button', text: t('tg_move_btn'), onClick: async () => {
          try { await together.moveToApp(); } catch { toast(t('tg_net_err')); return; }
          await choiceDialog(t('tg_move_done'), [{ label: t('ob_done_btn'), value: true, primary: true }]);
        } }),
      ]));
    }
    // «Изменить сумму» — только у автора совместной цели.
    if (e.state !== 'left' && together.isAuthor(tg)) actions.push(el('button.goal-together', { type: 'button', text: t('tg_change_sum'), onClick: () => changeSum() }));
    actions.push(el('button.goal-del', {
      type: 'button', text: t('tg_leave'),
      onClick: async () => {
        const ok = await choiceDialog(t('tg_leave_q'), [{ label: t('tg_leave'), value: true, danger: true }, { label: t('cancel'), value: false }]);
        if (ok) { await together.leave(); toast(t('tg_left_toast')); }
      },
    }));
    body.appendChild(el('.goal-actions', {}, actions));
  });
  return card;
}

function changeSum() {
  const tg = together.state();
  const input = el('input.select', { type: 'text', inputmode: 'numeric', value: String(tg.goal.amount || '') });
  input.addEventListener('input', () => { input.value = input.value.replace(/[^\d]/g, ''); });
  const save = el('button.btn-primary', { type: 'button', text: t('save') });
  const body = el('.form', {}, [field(`${t('goal_amount')}, ${tg.goal.currency}`, input).row, el('.setting-hint', { text: t('tg_sum_hint') }), save]);
  const m = sheet(t('tg_change_sum'), body);
  save.addEventListener('click', async () => {
    const v = parseInt(input.value, 10);
    if (!v || v <= 0) { input.focus(); return; }
    await together.setGoalAmount(v);
    m.close();
  });
}

function startTogether(g) {
  if (!together.apiUrl()) { toast(t('tg_no_server')); return; }
  (async () => {
    try {
      if (!together.state()) await together.create(g);
    } catch {
      toast(t('tg_net_err'));
      await store.setSetting('together', null);
      return;
    }
    openInvite();
  })();
}

const BIG_PEOPLE = () => PEOPLE_SVG.replace(/width="18" height="18"/, 'width="34" height="34"');
const partnerLabel = (n) => (n && String(n).trim()) || t('tg_someone');

// Приглашение: имя + «Отправить приглашение» → системное «Поделиться»
// (WhatsApp, Telegram…). В сообщении — готовый текст и короткая ссылка.
export function openInvite() {
  const tg = together.state();
  if (!tg) return;
  const nameIn = el('input.select', { type: 'text', placeholder: t('tg_inv_name_ph'), value: together.myName(), maxlength: '40', autocomplete: 'given-name' });
  const send = el('button.btn-primary', { type: 'button', text: t('tg_share') });
  const body = el('.form', {}, [
    el('.tg-invite-ic', { html: BIG_PEOPLE() }),
    el('.tg-invite-text', { text: t('tg_share_text', { goal: tg.goal.name }) }),
    field(t('tg_inv_name'), nameIn).row,
    send,
  ]);
  const m = sheet(t('tg_invite_title'), body);
  send.addEventListener('click', () => {
    const name = nameIn.value.trim();
    const link = together.inviteLink(tg);
    const text = name ? t('tg_share_msg_n', { name, goal: tg.goal.name }) : t('tg_share_msg_1', { goal: tg.goal.name });
    // «Поделиться» — сразу в обработчике нажатия (иначе iOS его не откроет).
    const shared = navigator.share ? navigator.share({ text: text + '\n' + link }) : Promise.reject(new Error('no share'));
    // Имя — в пакет, чтобы партнёр увидел «Миа приглашает…».
    together.setMyName(name).then(() => together.sync({ force: true })).catch(() => {});
    shared.then(() => { m.close(); toast(t('tg_inv_sent')); }).catch(async (e) => {
      if (e && e.name === 'AbortError') return;
      try { await navigator.clipboard.writeText(text + '\n' + link); m.close(); toast(t('tg_link_copied')); }
      catch { toast(link); }
    });
  });
}

const dayMonth = (d) => formatDate(dateISO(d), { day: 'numeric', month: 'long' });

// Push-напоминание в день due (например, «общий срок готов»). Вызывать прямо
// из нажатия — iPhone спрашивает разрешение только в ответ на него.
async function remindFlow(due, body) {
  if (!together.pushSupported()) {
    await choiceDialog(t('tg_remind_unsup'), [{ label: t('ob_done_btn'), value: true, primary: true }]);
    return;
  }
  try {
    await together.setReminder({ due: due.getTime(), title: t('app_name'), body });
    toast(t('tg_remind_ok', { date: dayMonth(due) }));
  } catch (e) {
    if (e && e.code === 'denied') await choiceDialog(t('tg_remind_no'), [{ label: t('ob_done_btn'), value: true, primary: true }]);
    else toast(t('tg_remind_err'));
  }
}

// Окно входящего приглашения: «Миа приглашает копить вместе — Принять / Отклонить».
async function showIncoming(pend) {
  const inv = { api: pend.api, room: pend.room, key: pend.key, seed: pend.seed };
  let info = { goal: pend.goal, name: pend.from && pend.from.name };
  if (!info.goal) {
    try { info = (await together.peekInvite(inv)) || info; } catch { /* нет сети — покажем без цели */ }
    if (info.goal) await together.savePendingInvite(inv, { from: { name: info.name || '' }, goal: info.goal });
  }
  const rd = store.forecastReadiness();
  const name = partnerLabel(info.name);
  const g = info.goal || {};
  const nameIn = el('input.select', { type: 'text', placeholder: t('tg_inv_name_ph'), value: together.myName(), maxlength: '40', autocomplete: 'given-name' });
  const accept = el('button.btn-primary', { type: 'button', text: t('tg_accept') });
  const decline = el('button.tg-decline', { type: 'button', text: t('tg_decline') });
  const body = el('.form.tg-incoming', {}, [
    el('.tg-invite-ic', { html: BIG_PEOPLE() }),
    el('.tg-in-title', { text: t('tg_in_title', { name }) }),
    g.name ? el('.tg-in-goal', {}, [el('span.tg-in-goal-name', { text: g.name }), el('span.tg-in-goal-sum', { text: money(g.amount || 0, g.currency || store.baseCurrency()) })]) : null,
    el('.tg-invite-text', { text: t('tg_in_privacy') }),
    !rd.ready ? el('.tg-in-wait', { text: t('tg_in_later') }) : null,
    field(t('tg_in_name'), nameIn).row,
    accept, decline,
  ]);
  const m = sheet(t('tg_join_title'), body);
  return new Promise((resolve) => {
    accept.addEventListener('click', async () => {
      await together.setMyName(nameIn.value);
      m.close();
      await acceptPending(together.pendingInvite() || pend);
      resolve();
    });
    decline.addEventListener('click', async () => {
      await together.setMyName(nameIn.value);
      m.close();
      await declinePending(together.pendingInvite() || pend);
      resolve();
    });
  });
}

async function declinePending(pend) {
  together.cancelReminder().catch(() => {});
  try { await together.decline({ api: pend.api, room: pend.room, key: pend.key }); } catch { /* офлайн — приглашение истечёт само */ }
  await together.dropPendingInvite();
  toast(t('tg_declined'));
}

// Принять: войти в совместную цель (пригласивший увидит «Аня приняла»).
async function acceptPending(pend) {
  const inv = { api: pend.api, room: pend.room, key: pend.key };
  const cur = together.state();
  if (cur && cur.room === inv.room) { await together.dropPendingInvite(); toast(t('tg_already')); return; }
  if (cur) {
    const ok = await choiceDialog(t('tg_replace_q'), [{ label: t('tg_join_btn'), value: true, primary: true }, { label: t('cancel'), value: false }]);
    if (!ok) return;
    await together.leave();
  }
  try { await together.join(inv); } catch (e) {
    if (e && e.message === 'expired') { toast(t('tg_expired')); await together.dropPendingInvite(); } else toast(t('tg_net_err'));
    return;
  }
  together.cancelReminder().catch(() => {});
  toast(t('tg_joined'));
}

// Приглашение открыто (ссылкой, из Safari или вставкой) — сохранить и спросить.
export async function receiveInvite(inv) {
  const cur = together.state();
  if (cur && cur.room === inv.room) { toast(t('tg_already')); return; }
  await together.savePendingInvite(inv);
  await showIncoming(together.pendingInvite());
}

// Вставить приглашение из буфера (если приложение не подхватило его само).
function pasteInviteBtn() {
  return el('button.tg-old', {
    type: 'button', text: t('tg_paste_btn'),
    onClick: async () => {
      let text = '';
      try { text = await navigator.clipboard.readText(); } catch { /* нет доступа — окно со вставкой */ }
      const inv = text ? await together.parseAny(text) : null;
      if (inv) { receiveInvite(inv); return; }
      openJoinByCode(text);
    },
  });
}

// События совместной цели: передача из Safari, «принял», «отклонил».
// При запуске, при возврате и раз в минуту; не перебивает открытые окна.
let tgBusy = false;
export async function processTogether() {
  if (tgBusy || !together.apiUrl()) return;
  if (!store.getState().settings.onboarded) return;
  if (document.visibilityState !== 'visible') return;
  if (document.querySelector('.tour-overlay, .onboard-backdrop, .alert-backdrop, .sheet-backdrop, .tg-landing')) return;
  tgBusy = true;
  try {
    const tg = together.state();
    if (tg && tg.justJoined) {
      await together.clearFlags('justJoined');
      await choiceDialog('🎉 ' + t('tg_reply_ok', { name: partnerLabel(tg.partnerName), goal: tg.goal.name }), [{ label: t('ob_done_btn'), value: true, primary: true }]);
      return;
    }
    if (tg && tg.declinedBy != null) {
      const goal = tg.goal.name;
      await together.leave();
      await choiceDialog(t('tg_reply_no', { name: partnerLabel(tg.declinedBy), goal }), [{ label: t('ob_done_btn'), value: true, primary: true }]);
      return;
    }
    // Приглашение, открытое в Safari на этом телефоне.
    // В Safari на iPhone передачу не забираем — она для приложения.
    if (together.inIPhoneSafari()) return;
    let h = null;
    try { h = await together.takeHandoff(); } catch { /* офлайн */ }
    if (!h) return;
    if (h.move) {
      // Совместная цель, перенесённая из Safari.
      const cur0 = together.state();
      if (cur0 && cur0.room === h.move.room) { await together.clearHandoff(); return; }
      if (cur0) {
        const ok = await choiceDialog(t('tg_replace_q'), [{ label: t('tg_join_btn'), value: true, primary: true }, { label: t('cancel'), value: false }]);
        if (!ok) return;
        await together.leave();
      }
      await together.clearHandoff();
      await together.importMoved(h.move);
      await choiceDialog('✅ ' + t('tg_moved_in', { goal: h.move.goal.name }), [{ label: t('ob_done_btn'), value: true, primary: true }]);
      return;
    }
    const seed = h.seed;
    const inv = await together.fromSeed(seed);
    const cur = together.state();
    const pend = together.pendingInvite();
    if (cur && cur.room === inv.room) return;            // это моё же приглашение (одна сеть) — не трогаем
    await together.clearHandoff();
    if (pend && pend.room === inv.room) return;           // уже ждёт в «Планировании»
    await receiveInvite(inv);
  } finally { tgBusy = false; }
}

// Страница приглашения в Safari (на iPhone ссылка из мессенджера открывается
// не в приложении): «Миа приглашает… → Открыть в „Финансах“».
export async function showLanding(inv) {
  const wrap = el('.tg-landing', { role: 'dialog', 'aria-modal': 'true' });
  const box = el('.tg-landing-box');
  wrap.appendChild(box);
  document.body.appendChild(wrap);
  const render = (info) => {
    clear(box);
    const name = partnerLabel(info && info.name);
    const g = info && info.goal;
    const openBtn = el('button.btn-primary', { type: 'button', text: t('tg_land_open') });
    box.append(
      el('img.tg-landing-icon', { src: 'icons/icon-192.png', alt: '' }),
      el('.tg-in-title', { text: info ? t('tg_in_title', { name }) : t('tg_land_generic') }),
      g ? el('.tg-in-goal', {}, [el('span.tg-in-goal-name', { text: g.name }), el('span.tg-in-goal-sum', { text: money(g.amount || 0, g.currency || 'USD') })]) : null,
      el('.tg-invite-text', { text: t('tg_in_privacy') }),
      openBtn,
    );
    openBtn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(together.inviteLink({ seed: inv.seed })); } catch { /* не обязательно */ }
      try { await together.putHandoff(inv.seed); } catch { /* тогда — «Вставить приглашение» в приложении */ }
      clear(box);
      box.append(
        el('img.tg-landing-icon', { src: 'icons/icon-192.png', alt: '' }),
        el('.tg-in-title', { text: t('tg_land_done_t') }),
        el('.tg-invite-text', { text: t('tg_land_done') }),
        el('.tg-land-hint', { text: t('tg_land_install') }),
        el('.tg-land-hint', { text: t('tg_land_fallback') }),
      );
    });
  };
  render(null);
  try { const info = await together.peekInvite(inv); render(info); } catch { /* без имени и цели */ }
}

export function openJoinByCode(prefill = '') {
  const input = el('textarea.tg-code', { rows: 3, placeholder: t('tg_code_ph'), text: prefill });
  const err = el('.form-error');
  const btn = el('button.btn-primary', { type: 'button', text: t('tg_join_btn') });
  const m = sheet(t('tg_join_title'), el('.form', {}, [input, err, btn]));
  btn.addEventListener('click', async () => {
    const inv = await together.parseAny(input.value);
    if (!inv) { err.textContent = t('tg_bad_code'); return; }
    m.close();
    receiveInvite(inv);
  });
}

function pendingInviteCard() {
  const inv = together.pendingInvite();
  const name = partnerLabel(inv.from && inv.from.name);
  const g = inv.goal;
  return el('.card.goal-card.tg-card', {}, [
    el('.tg-badge', {}, [el('span', { html: PEOPLE_SVG }), el('span', { text: t('tg_title') })]),
    g ? el('.goal-head', {}, [el('.goal-name', { text: g.name }), el('.goal-amount', { text: money(g.amount || 0, g.currency || store.baseCurrency()) })]) : null,
    el('.goal-note', { text: g ? t('tg_pending_from_ready', { name, goal: g.name || '—' }) : t('tg_pending_ready') }),
    el('.goal-actions', {}, [
      together.inIPhoneSafari() && inv.seed
        ? el('button.goal-together', { type: 'button', text: t('tg_land_open'), onClick: async () => {
          try { await together.putHandoff(inv.seed); } catch { toast(t('tg_net_err')); return; }
          await together.dropPendingInvite();
          await choiceDialog(t('tg_land_done'), [{ label: t('ob_done_btn'), value: true, primary: true }]);
        } })
        : el('button.goal-together', { type: 'button', text: t('tg_accept'), onClick: () => acceptPending(inv) }),
      el('button.goal-del', { type: 'button', text: t('tg_decline'), onClick: () => declinePending(inv) }),
    ]),
  ]);
}

// Старые ссылки (#together=FT1.…) — тот же путь, что и новые.
export function showCodeForApp(inv) { showLanding(inv); }
export async function acceptInvite(inv) { await receiveInvite(inv); }
