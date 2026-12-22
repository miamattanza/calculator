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
export function inviteLink(tg = state()) {
  return location.origin + location.pathname.replace(/[^/]*$/, '') + '#together=' + inviteCode(tg);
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
  const payload = { v: 1, ...me, goal: tg.goal };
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
    tg.partner = { p, ts: other.ts };
    tg.seen = true;
    if (p.goal && (p.goal.ts || 0) > (tg.goal.ts || 0)) { tg.goal = p.goal; goalChanged = true; }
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
    api: apiUrl(), room: b64u(rand(16)), key: b64u(rand(32)), slot: 'a', srcId: goal.id || null,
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
  tg.goal = p.goal; tg.partner = { p, ts: r.a.ts }; tg.seen = true;
  await push(tg, { force: true });
  tg.lastPull = Date.now();
  await store.setSetting('togetherInvite', null);
  await save(tg);
  return tg;
}

export async function setGoalAmount(amount) {
  const tg = { ...state() };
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
  await store.setSetting('togetherInvite', { api: inv.api, room: inv.room, key: inv.key, at: Date.now(), from: extra.from || null, goal: extra.goal || null });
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
  if (!p.ready) { res.state = 'partner_wait'; res.partnerLeft = p.left || 0; return res; }
  if (!me.ready) { res.state = 'me_wait'; return res; }
  // Партнёр не смог перевести свои числа в валюту цели (нет курса).
  if (p.bal == null || p.rate == null || me.bal == null || me.rate == null) { res.state = 'no_rate'; return res; }
  res.state = 'ok';
  res.together = alone(me.bal + p.bal, me.rate + p.rate);
  return res;
}

// ---- Приглашение прямо в приложении (по личному коду) ------------------------
// У каждого телефона есть короткий личный код (8 символов, «K7MQ-4QXR»). Из
// кода выводится (PBKDF2) адрес «почтового ящика» на том же сервере (комната
// с ячейками a — входящее приглашение, b — ответ на моё приглашение) и ключ
// шифрования. Сервер видит только адрес-хэш и шифр; подобрать код по адресу
// дорого (150 000 итераций PBKDF2 на попытку). Отдельный сервер не нужен.
const CODE_ABC = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';   // без 0/O, 1/I/L
const CODE_LEN = 8;
const INBOX_MIN_MS = 30 * 1000;

export function myCode() { return store.getState().settings.tgMyCode || null; }
export async function ensureMyCode() {
  let c = myCode();
  if (!c) {
    const r = rand(CODE_LEN);
    c = Array.from(r, (b) => CODE_ABC[b % CODE_ABC.length]).join('');
    await store.setSetting('tgMyCode', c);
  }
  return c;
}
export const formatCode = (c) => (c ? c.slice(0, 4) + '-' + c.slice(4) : '');
// Код из ввода: регистр, пробелы и дефисы не важны; O→0 не бывает (нет в алфавите).
export function normCode(text) {
  const c = String(text || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (c.length !== CODE_LEN || [...c].some((ch) => !CODE_ABC.includes(ch))) return null;
  return c;
}
export const myName = () => store.getState().settings.tgMyName || '';
export const setMyName = (n) => store.setSetting('tgMyName', String(n || '').trim().slice(0, 40));
export const knownPartner = () => store.getState().settings.tgPartner || null;

const boxCache = new Map();
async function inboxOf(code) {
  if (boxCache.has(code)) return boxCache.get(code);
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('fintracker-inbox-v1'), iterations: 150000 }, base, 384));
  const box = { room: b64u(bits.slice(0, 16)), key: b64u(bits.slice(16, 48)) };
  boxCache.set(code, box);
  return box;
}
const boxApi = (box) => ({ api: apiUrl(), room: box.room });

// Отправить приглашение партнёру по его коду (совместная цель уже создана).
export async function sendInvite(partnerCode, name) {
  const tg = state();
  if (!tg) throw new Error('no state');
  const me = await ensureMyCode();
  if (name != null) await setMyName(name);
  const box = await inboxOf(partnerCode);
  const msg = { t: 'invite', id: tg.room, from: { name: myName(), code: me }, inv: { a: tg.api, r: tg.room, k: tg.key }, goal: tg.goal, ts: Date.now() };
  await api(boxApi(box), 'PUT', '/a', await seal(msg, box.key));
  const kp = knownPartner();
  await store.setSetting('tgPartner', { code: partnerCode, name: kp && kp.code === partnerCode ? kp.name : '' });
  await save({ ...state(), invitedCode: partnerCode });
}

// Ответить пригласившему: принято / отклонено (в его ячейку b).
export async function replyInvite(msg, ok) {
  if (!msg || !msg.from || !msg.from.code) return;
  const box = await inboxOf(msg.from.code);
  const me = await ensureMyCode();
  await api(boxApi(box), 'PUT', '/b', await seal({ t: 'reply', id: msg.id, ok: !!ok, name: myName(), code: me, ts: Date.now() }, box.key));
}

// Проверить свой ящик. Возвращает расшифрованные сообщения [{slot, msg}].
let inboxAt = 0;
export async function checkInbox({ force = false } = {}) {
  const code = myCode();
  if (!apiUrl() || !code) return [];
  if (!force && Date.now() - inboxAt < INBOX_MIN_MS) return [];
  inboxAt = Date.now();
  const box = await inboxOf(code);
  const r = await api(boxApi(box), 'GET');
  const out = [];
  for (const slot of ['a', 'b']) {
    if (!r[slot] || !r[slot].d) continue;
    try { out.push({ slot, msg: await open(r[slot].d, box.key) }); } catch { /* чужой шифр — пропускаем */ }
  }
  return out;
}
export async function clearInbox(slot) {
  const code = myCode();
  if (!code) return;
  const box = await inboxOf(code);
  try { await api(boxApi(box), 'DELETE', '/' + slot); } catch { /* истечёт сама */ }
}

// Запомнить имя партнёра (из приглашения или ответа).
export async function rememberPartner(code, name, room) {
  if (code) await store.setSetting('tgPartner', { code, name: name || '' });
  const tg = state();
  if (tg && room && tg.room === room && name) await save({ ...tg, partnerName: name });
}
export function inviteFromMsg(msg) {
  const o = msg && msg.inv;
  if (!o || !/^https:\/\//.test(o.a) || !/^[A-Za-z0-9_-]{22,64}$/.test(o.r) || !o.k) return null;
  return { api: o.a, room: o.r, key: o.k };
}
