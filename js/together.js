// together.js — «Копить вместе»: общий срок цели для двух человек.
//
// Каждый телефон считает у себя два числа — свободный остаток и средний темп
// «доходы − расходы» в день (то же, что «Планирование») — шифрует их ключом из
// приглашения (AES-GCM, WebCrypto) и кладёт на посредника (Cloudflare Worker,
// server/together-worker.js). Посредник хранит только шифр: ключ есть лишь в
// приглашении и на сервер не уходит. Телефон партнёра расшифровывает пакет и
// показывает ТОЛЬКО общий срок — суммы друг друга на экран не выводятся.
//
// Состояние — settings.together = { api, room, key, slot: 'a'|'b', goal:
// {name, amount, currency, ts}, partner: {p, ts} | null, seen, lastPush,
// pushHash, lastPull, offline }. Приглашение, принятое раньше месяца
// пользования, ждёт в settings.togetherInvite.

import * as store from './store.js';
import { ensureRate } from './rates.js';
import { addDays, dateISO } from './format.js';

// Адрес посредника (Cloudflare Worker). Можно переопределить настройкой
// togetherApi (например, при переезде на свой сервер).
export const DEFAULT_API = 'https://finance-together.sumosvodov.workers.dev';

const PUSH_MIN_MS = 10 * 60 * 1000;      // не чаще раза в 10 минут при изменениях
const PUSH_STALE_MS = 12 * 3600 * 1000;  // и обязательно раз в 12 часов
const PULL_MIN_MS = 60 * 1000;           // забирать данные партнёра — не чаще раза в минуту
const CODE_PREFIX = 'FT1.';

export const apiUrl = () => String(store.getState().settings.togetherApi || DEFAULT_API || '').replace(/\/+$/, '');
export const state = () => store.getState().settings.together || null;
export const pendingInvite = () => store.getState().settings.togetherInvite || null;

// ---- base64url и шифрование -------------------------------------------------
const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '==='.slice((t.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const importKey = (k) => crypto.subtle.importKey('raw', unb64u(k), 'AES-GCM', false, ['encrypt', 'decrypt']);

async function seal(obj, k) {
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await importKey(k), new TextEncoder().encode(JSON.stringify(obj))));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv); out.set(ct, iv.length);
  return b64u(out);
}
async function open(d, k) {
  const bytes = unb64u(d);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await importKey(k), bytes.slice(12));
  return JSON.parse(new TextDecoder().decode(pt));
}

// ---- Код и ссылка приглашения ----------------------------------------------
export function inviteCode(tg = state()) {
  return CODE_PREFIX + b64u(new TextEncoder().encode(JSON.stringify({ a: tg.api, r: tg.room, k: tg.key })));
}
const appBase = () => location.origin + location.pathname.replace(/[^/]*$/, '');
// Короткая ссылка: #t=<seed> (22 символа). Из seed выводятся комната и ключ.
export function inviteLink(tg = state()) {
  return appBase() + (tg.seed ? '#t=' + tg.seed : '#together=' + inviteCode(tg));
}
const sha = async (str) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)));
export async function fromSeed(seed, api = apiUrl()) {
  return { api, room: b64u((await sha('ftr:' + seed)).slice(0, 16)), key: b64u(await sha('ftk:' + seed)), seed };
}
// Найти приглашение в тексте: короткая ссылка (#t=…) или старый код FT1.
export async function parseAny(text) {
  const m = String(text || '').match(/[#&?]t=([A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])/);
  if (m) return fromSeed(m[1]);
  return parseInvite(text);
}
// Разобрать код (или целую ссылку / сообщение, где он встречается).
export function parseInvite(text) {
  const m = String(text || '').match(/FT1\.[A-Za-z0-9_-]+/);
  if (!m) return null;
  try {
    const o = JSON.parse(new TextDecoder().decode(unb64u(m[0].slice(CODE_PREFIX.length))));
    if (!o || !/^https:\/\//.test(o.a) || !/^[A-Za-z0-9_-]{22,64}$/.test(o.r) || !o.k) return null;
    return { api: o.a, room: o.r, key: o.k, code: m[0] };
  } catch { return null; }
}

// ---- Сеть -----------------------------------------------------------------
async function api(tg, method, path = '', body) {
  const res = await fetch(`${tg.api}/r/${tg.room}${path}`, {
    method, body, cache: 'no-store',
    headers: body ? { 'Content-Type': 'text/plain' } : undefined,
  });
  if (!res.ok) throw new Error('http ' + res.status);
  return res.json();
}

// ---- Мои числа в валюте цели -------------------------------------------------
// Цель, из которой сделана совместная (у создателя она есть в списке целей).
// Для совместных целей, созданных до 2.73 (без srcId), — по названию и сумме.
export function isSharedSource(g, tg = state()) {
  if (!tg || !tg.goal || !g) return false;
  if (tg.srcId) return g.id === tg.srcId;
  return g.name === tg.goal.name && Number(g.amount) === Number(tg.goal.amount);
}

// Личные цели — все, кроме исходной для совместной.
export function personalGoals(tg = state()) {
  return store.getState().goals.filter((g) => !isSharedSource(g, tg));
}

// Личные цели с отметкой «Копить раньше совместной» (по умолчанию — да):
// их сумма вычитается из своей доли. Возвращает сумму в основной валюте и
// названия (названия остаются на этом телефоне — партнёру не уходят).
export function ownDeduction(tg = state()) {
  let base = 0;
  const names = [];
  for (const g of personalGoals(tg)) {
    if (g.beforeShared === false) continue;
    const r = store.rateToBase(g.currency || store.baseCurrency());
    if (!r) continue;
    base += (Number(g.amount) || 0) * r;
    names.push(g.name);
  }
  return { base, names };
}

async function myNumbers(tg) {
  const goal = tg.goal;
  const rd = store.forecastReadiness();
  const est = store.planningEstimate(0);
  const cur = goal.currency || store.baseCurrency();
  let k = 1;   // 1 единица основной валюты = k единиц валюты цели
  if (cur !== store.baseCurrency()) {
    await ensureRate(cur).catch(() => false);
    const r = store.rateToBase(cur);
    k = r ? 1 / r : null;
  }
  // Своя доля: свободный остаток минус личные цели «раньше совместной»
  // (может уйти в минус — тогда на совместную пойдёт только будущий темп).
  const bal = Math.max(0, est.balance) - ownDeduction(tg).base;
  return {
    ready: rd.ready, left: rd.left,
    bal: k == null ? null : Math.round(bal * k),
    rate: k == null ? null : Math.round(est.dailyRate * k * 100) / 100,
    cur,
  };
}

async function save(tg) { await store.setSetting('together', tg); }

// Отправить свои числа (если изменились или давно не отправляли).
async function push(tg, { force = false } = {}) {
  const me = await myNumbers(tg);
  const payload = { v: 1, ...me, goal: tg.goal, name: myName() };
  const hash = JSON.stringify(payload);
  const now = Date.now();
  if (!force && hash === tg.pushHash && now - (tg.lastPush || 0) < PUSH_STALE_MS) return false;
  if (!force && hash !== tg.pushHash && now - (tg.lastPush || 0) < PUSH_MIN_MS) return false;
  await api(tg, 'PUT', '/' + tg.slot, await seal({ ...payload, ts: now }, tg.key));
  tg.pushHash = hash; tg.lastPush = now;
  return true;
}

// Забрать пакет партнёра. Более свежая цель партнёра (сумма/название)
// заменяет нашу — сумму может изменить любой из двоих.
async function pull(tg) {
  const r = await api(tg, 'GET');
  const other = r[tg.slot === 'a' ? 'b' : 'a'];
  let goalChanged = false;
  if (other && other.d) {
    const p = await open(other.d, tg.key);
    if (p.declined) {
      // Партнёр отклонил приглашение — экран покажет это и закроет цель.
      tg.declinedBy = p.name || '';
      tg.partner = null;
      tg.lastPull = Date.now();
      return false;
    }
    if (!tg.seen && tg.slot === 'a') tg.justJoined = true;   // «Аня приняла приглашение»
    tg.partner = { p, ts: other.ts };
    tg.seen = true;
    if (p.name) tg.partnerName = p.name;
    // Сумму и название меняет только автор цели (ячейка a) — второй их принимает.
    if (tg.slot === 'b' && p.goal && (p.goal.ts || 0) > (tg.goal.ts || 0)) { tg.goal = p.goal; goalChanged = true; }
  } else {
    tg.partner = null;
  }
  tg.lastPull = Date.now();
  return goalChanged;
}

let syncing = null;
// Синхронизация: отправить свои числа и забрать партнёра. Тихо: ошибки сети
// лишь помечают offline (показывается последний известный срок).
export function sync({ force = false } = {}) {
  const tg0 = state();
  if (!tg0 || !tg0.api) return Promise.resolve(false);
  if (!force && Date.now() - (tg0.lastPull || 0) < PULL_MIN_MS) return Promise.resolve(false);
  if (syncing) return syncing;
  syncing = (async () => {
    const tg = { ...tg0 };
    try {
      const goalChanged = await pull(tg);
      await push(tg, { force: force || goalChanged });
      tg.offline = false;
    } catch {
      tg.offline = true;
      tg.lastPull = Date.now();
    }
    await save(tg);
    return true;
  })().finally(() => { syncing = null; });
  return syncing;
}

// Создать совместную цель из своей цели. Возвращает состояние.
export async function create(goal) {
  const tg = {
    ...(await fromSeed(b64u(rand(16)))), slot: 'a', srcId: goal.id || null,
    goal: { name: goal.name, amount: Number(goal.amount) || 0, currency: goal.currency || store.baseCurrency(), ts: Date.now() },
    partner: null, seen: false, createdAt: Date.now(),
  };
  await push(tg, { force: true });
  tg.lastPull = 0;
  await save(tg);
  return tg;
}

// Прочитать приглашение: цель партнёра (для вопроса «Присоединиться?»).
export async function peek(inv) {
  const tg = { ...inv, slot: 'b' };
  const r = await api(tg, 'GET');
  if (!r.a || !r.a.d) return null;
  const p = await open(r.a.d, inv.key);
  return p.goal || null;
}

export async function join(inv) {
  const tg = { api: inv.api, room: inv.room, key: inv.key, slot: 'b', goal: null, partner: null, seen: false, createdAt: Date.now() };
  const r = await api(tg, 'GET');
  if (!r.a || !r.a.d) throw new Error('expired');
  const p = await open(r.a.d, inv.key);
  tg.goal = p.goal; tg.partner = { p, ts: r.a.ts }; tg.seen = true; tg.partnerName = p.name || '';
  await push(tg, { force: true });
  tg.lastPull = Date.now();
  await store.setSetting('togetherInvite', null);
  await save(tg);
  return tg;
}

export async function setGoalAmount(amount) {
  const tg = { ...state() };
  if (tg.slot !== 'a') return;   // только автор цели
  tg.goal = { ...tg.goal, amount: Number(amount) || 0, ts: Date.now() };
  await save(tg);
  try { await push(tg, { force: true }); await save(tg); } catch { /* отправится при следующей синхронизации */ }
}

export async function leave() {
  const tg = state();
  if (tg) { try { await api(tg, 'DELETE', '/' + tg.slot); } catch { /* офлайн — запись истечёт сама */ } }
  await store.setSetting('together', null);
}

export async function savePendingInvite(inv, extra = {}) {
  await store.setSetting('togetherInvite', { api: inv.api, room: inv.room, key: inv.key, seed: inv.seed || null, at: Date.now(), from: extra.from || null, goal: extra.goal || null });
}
export async function dropPendingInvite() { await store.setSetting('togetherInvite', null); }

// ---- Общий срок ---------------------------------------------------------------
// Свои числа считаем «вживую» (точнее), партнёра — из последнего пакета.
export async function estimate() {
  const tg = state();
  if (!tg || !tg.goal) return null;
  const me = await myNumbers(tg);
  const amount = Number(tg.goal.amount) || 0;
  const alone = (bal, rate) => {
    if (bal == null || rate == null) return { kind: 'unknown' };
    // bal уже без личных целей «раньше совместной» и может быть меньше нуля.
    const need = amount - bal;
    if (need <= 0) return { kind: 'now' };
    if (rate <= 0) return { kind: 'never' };
    const days = Math.ceil(need / rate);
    return { kind: 'date', days, date: addDays(dateISO(), days) };
  };
  const res = { goal: tg.goal, mine: alone(me.bal, me.rate), offline: !!tg.offline, partnerTs: tg.partner ? tg.partner.ts : null, ownNames: ownDeduction(tg).names };
  if (!tg.partner) { res.state = tg.seen ? 'left' : 'waiting'; return res; }
  const p = tg.partner.p;
  // Общий срок — только когда полный месяц есть у обоих: ждём того, кому дольше.
  if (!p.ready || !me.ready) {
    res.state = 'wait_both';
    res.waitLeft = Math.max(p.ready ? 0 : (p.left || 0), me.ready ? 0 : (me.left || 0)) || 1;
    return res;
  }
  // Партнёр не смог перевести свои числа в валюту цели (нет курса).
  if (p.bal == null || p.rate == null || me.bal == null || me.rate == null) { res.state = 'no_rate'; return res; }
  res.state = 'ok';
  res.together = alone(me.bal + p.bal, me.rate + p.rate);
  return res;
}

// ---- Имя (его видит партнёр) ---------------------------------------------------
export const myName = () => store.getState().settings.tgMyName || '';
export const setMyName = (n) => store.setSetting('tgMyName', String(n || '').trim().slice(0, 40));

// Снять флаги событий («принял», «отклонил») после показа.
export async function clearFlags(...keys) {
  const tg = state();
  if (!tg) return;
  const next = { ...tg };
  keys.forEach((k) => { delete next[k]; });
  await save(next);
}

// Цель и имя пригласившего — для окна «Миа приглашает…».
export async function peekInvite(inv) {
  const r = await api(inv, 'GET');
  if (!r.a || !r.a.d) return null;
  const p = await open(r.a.d, inv.key);
  return { goal: p.goal || null, name: p.name || '' };
}

// Отклонить: пригласивший увидит «Аня: приглашение отклонено».
export async function decline(inv) {
  await api(inv, 'PUT', '/b', await seal({ v: 1, declined: true, name: myName(), ts: Date.now() }, inv.key));
}

// ---- Передача приглашения из Safari в приложение (тот же телефон) -------------
// На iPhone ссылка из мессенджера открывается в Safari, а данные — в приложении
// с экрана «Домой». Safari оставляет приглашение на сервере под хэшем
// IP-адреса (живёт 2 часа), приложение при запуске его забирает.
const utf8b64 = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
const b64utf8 = (s) => JSON.parse(new TextDecoder().decode(unb64u(s)));
async function putHandoffObj(o) {
  const res = await fetch(apiUrl() + '/h', { method: 'PUT', body: utf8b64({ ...o, ts: Date.now() }), cache: 'no-store', headers: { 'Content-Type': 'text/plain' } });
  if (!res.ok) throw new Error('http ' + res.status);
}
export const putHandoff = (seed) => putHandoffObj({ s: seed });

// iPhone: Safari и приложение с экрана «Домой» хранят данные раздельно.
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isAuthor = (tg = state()) => !!tg && tg.slot === 'a';
export const isStandalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
export const inIPhoneSafari = () => isIOS() && !isStandalone();

// Перенести совместную цель из Safari в приложение: оставляем её на сервере
// под хэшем IP (2 часа), у себя — забываем (на сервере ничего не удаляем).
export async function moveToApp() {
  const tg = state();
  if (!tg) return;
  const st = { api: tg.api, room: tg.room, key: tg.key, seed: tg.seed || null, slot: tg.slot, goal: tg.goal, partnerName: tg.partnerName || '', seen: !!tg.seen };
  await putHandoffObj({ m: st });
  await store.setSetting('together', null);
}
// Принять перенесённую цель в приложении.
export async function importMoved(st) {
  await save({ ...st, partner: null, lastPull: 0, offline: false, createdAt: Date.now() });
  try { await sync({ force: true }); } catch { /* синхронизируется позже */ }
}
export async function takeHandoff() {
  if (!apiUrl()) return null;
  const res = await fetch(apiUrl() + '/h', { cache: 'no-store' });
  if (!res.ok) return null;   // сервер ещё старый — тогда работает «Вставить приглашение»
  const v = await res.json();
  if (!v || !v.d) return null;
  try {
    const o = b64utf8(v.d);
    if (o && typeof o.s === 'string' && /^[A-Za-z0-9_-]{22}$/.test(o.s)) return { seed: o.s };
    const m = o && o.m;
    if (m && /^https:\/\//.test(m.api) && /^[A-Za-z0-9_-]{22,64}$/.test(m.room) && m.key && (m.slot === 'a' || m.slot === 'b') && m.goal) return { move: m };
    return null;
  } catch { return null; }
}
export async function clearHandoff() {
  try { await fetch(apiUrl() + '/h', { method: 'DELETE', cache: 'no-store' }); } catch { /* истечёт сама */ }
}

// ---- Напоминание push-уведомлением (в день, когда можно принять) -------------
// Телефон подписывается на push и сообщает серверу только адрес подписки и
// дату. В тот день сервер присылает пустой push; текст уведомления телефон
// заранее положил к себе (кэш «fintracker-notify»), на своём языке.
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
// Активное напоминание (прошедшее — уже отправлено сервером, не в счёт).
export const reminder = () => { const r = store.getState().settings.tgReminder; return r && r.due > Date.now() ? r : null; };

export async function setReminder({ due, title, body }) {
  // Разрешение — первым делом, пока действует нажатие пользователя.
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { const e = new Error('denied'); e.code = 'denied'; throw e; }
  const reg = await navigator.serviceWorker.ready;
  const kr = await fetch(apiUrl() + '/vapid', { cache: 'no-store' });
  if (!kr.ok) throw new Error('server');
  const { key } = await kr.json();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) });
  const old = store.getState().settings.tgReminder;
  const id = (old && old.id) || b64u(rand(16));
  const res = await fetch(apiUrl() + '/n/' + id, { method: 'PUT', body: JSON.stringify({ e: sub.endpoint, due }), cache: 'no-store', headers: { 'Content-Type': 'text/plain' } });
  if (!res.ok) throw new Error('server');
  const c = await caches.open('fintracker-notify');
  await c.put('./__notify.json', new Response(JSON.stringify({ title, body }), { headers: { 'Content-Type': 'application/json' } }));
  await store.setSetting('tgReminder', { id, due });
}

export async function cancelReminder() {
  const r = store.getState().settings.tgReminder;
  if (!r) return;
  try { await fetch(apiUrl() + '/n/' + r.id, { method: 'DELETE', cache: 'no-store' }); } catch { /* истечёт сама */ }
  await store.setSetting('tgReminder', null);
}
