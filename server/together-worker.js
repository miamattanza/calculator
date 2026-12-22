// «Финансы» — посредник для совместной цели («Копить вместе»).
// Cloudflare Worker + хранилище KV (привязка с именем TOGETHER).
//
// Сервер хранит только ЗАШИФРОВАННЫЕ пакеты двух участников. Ключ шифрования
// есть только в приглашении (у двух телефонов) и сюда никогда не попадает —
// прочитать суммы сервер не может.
//
//   GET    /             → «ok» (проверка, что всё работает)
//   GET    /r/<комната>   → { a: {d, ts} | null, b: {d, ts} | null }
//   PUT    /r/<комната>/<a|b>   тело — зашифрованный пакет (до 4 КБ)
//   DELETE /r/<комната>/<a|b>   участник вышел
//
//   PUT    /h   передача приглашения из Safari в приложение на том же телефоне
//   GET    /h   (на iPhone ссылка открывается в Safari, а данные — в приложении
//   DELETE /h    с экрана «Домой»). Ключ — хэш IP-адреса; живёт 2 часа.
//
//   GET    /vapid      открытый ключ для push-уведомлений (создаётся сам)
//   PUT    /n/<id>     напоминание: { e: адрес push-подписки, due: когда }
//   DELETE /n/<id>     отменить напоминание
//   Раз в час (Cron Trigger) сервер отправляет пустой push тем, чей срок
//   настал; текст уведомления телефон берёт у себя (сервер его не знает).
//
// Записи живут 180 дней с последнего обновления, потом удаляются сами.

const TTL = 180 * 24 * 3600;
const MAX_BODY = 4096;
const ROOM_RE = /^[A-Za-z0-9_-]{22,64}$/;
const HANDOFF_TTL = 2 * 3600;
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
// Только настоящие push-сервисы (Apple, Google, Mozilla, Microsoft).
const PUSH_HOSTS = ['push.apple.com', 'fcm.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com'];

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const utf8 = (s) => new TextEncoder().encode(s);

// Ключи VAPID: создаются при первом обращении и хранятся в KV.
async function vapid(env, origin) {
  const saved = await env.TOGETHER.get('vapid');
  if (saved) return JSON.parse(saved);
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const v = {
    pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)),
    priv: await crypto.subtle.exportKey('jwk', kp.privateKey),
    sub: origin || 'https://workers.dev',
  };
  await env.TOGETHER.put('vapid', JSON.stringify(v));
  return v;
}

async function sendPush(env, endpoint) {
  const v = await vapid(env);
  const aud = new URL(endpoint).origin;
  const head = b64u(utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(utf8(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: v.sub })));
  const key = await crypto.subtle.importKey('jwk', v.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(head + '.' + body)));
  return fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `vapid t=${head}.${body}.${sig}, k=${v.pub}`, TTL: '86400', Urgency: 'normal', 'Content-Length': '0' },
  });
}

// Раз в час: отправить напоминания, срок которых настал.
async function runReminders(env) {
  let cursor;
  do {
    const page = await env.TOGETHER.list({ prefix: 'n:', cursor });
    for (const k of page.keys) {
      const raw = await env.TOGETHER.get(k.name);
      let n = null;
      try { n = raw ? JSON.parse(raw) : null; } catch { /* битая запись */ }
      if (!n || !n.e) { await env.TOGETHER.delete(k.name); continue; }
      if (n.due > Date.now()) continue;
      try { await sendPush(env, n.e); } catch { /* сервис недоступен — запись удаляем всё равно */ }
      await env.TOGETHER.delete(k.name);
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
}

async function ipKey(request) {
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip + '|fintracker-handoff'));
  return 'h:' + [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

const reply = (body, status = 200, type = 'application/json') =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status, headers: { ...CORS, 'Content-Type': type, 'Cache-Control': 'no-store' },
  });

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if (!parts.length) return reply(env && env.TOGETHER ? 'ok v3' : 'KV TOGETHER не подключено', 200, 'text/plain; charset=utf-8');
    if (!env || !env.TOGETHER) return reply({ error: 'kv' }, 500);
    if (parts[0] === 'vapid' && request.method === 'GET') {
      const v = await vapid(env, url.origin);
      return reply({ key: v.pub });
    }
    if (parts[0] === 'n' && ID_RE.test(parts[1] || '') && parts.length === 2) {
      const key = 'n:' + parts[1];
      if (request.method === 'DELETE') { await env.TOGETHER.delete(key); return reply({ ok: true }); }
      if (request.method === 'PUT') {
        let n;
        try { n = JSON.parse(await request.text()); } catch { return reply({ error: 'body' }, 400); }
        let host = '';
        try { const u = new URL(n.e); host = u.protocol === 'https:' ? u.hostname : ''; } catch { /* не адрес */ }
        const due = Number(n.due);
        if (!PUSH_HOSTS.some((h) => host === h || host.endsWith('.' + h)) || !(due > 0) || String(n.e).length > 1024) return reply({ error: 'body' }, 400);
        const ttl = Math.max(3600, Math.min(120 * 86400, Math.ceil((due - Date.now()) / 1000) + 7 * 86400));
        await env.TOGETHER.put(key, JSON.stringify({ e: n.e, due }), { expirationTtl: ttl });
        return reply({ ok: true });
      }
      return reply({ error: 'method' }, 405);
    }
    if (parts[0] === 'h' && parts.length === 1) {
      const key = await ipKey(request);
      if (request.method === 'GET') {
        const v = await env.TOGETHER.get(key);
        try { return reply(v ? JSON.parse(v) : null); } catch { return reply(null); }
      }
      if (request.method === 'PUT') {
        const d = await request.text();
        if (!d || d.length > MAX_BODY || !/^[A-Za-z0-9_-]+$/.test(d)) return reply({ error: 'body' }, 400);
        await env.TOGETHER.put(key, JSON.stringify({ d, ts: Date.now() }), { expirationTtl: HANDOFF_TTL });
        return reply({ ok: true });
      }
      if (request.method === 'DELETE') { await env.TOGETHER.delete(key); return reply({ ok: true }); }
      return reply({ error: 'method' }, 405);
    }
    if (parts[0] !== 'r' || !ROOM_RE.test(parts[1] || '')) return reply({ error: 'not found' }, 404);
    const room = parts[1];
    const slot = parts[2];

    if (request.method === 'GET' && !slot) {
      const [a, b] = await Promise.all([env.TOGETHER.get(room + ':a'), env.TOGETHER.get(room + ':b')]);
      const parse = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };
      return reply({ a: parse(a), b: parse(b) });
    }
    if (slot !== 'a' && slot !== 'b') return reply({ error: 'slot' }, 400);

    if (request.method === 'PUT') {
      const d = await request.text();
      if (!d || d.length > MAX_BODY || !/^[A-Za-z0-9_-]+$/.test(d)) return reply({ error: 'body' }, 400);
      await env.TOGETHER.put(room + ':' + slot, JSON.stringify({ d, ts: Date.now() }), { expirationTtl: TTL });
      return reply({ ok: true });
    }
    if (request.method === 'DELETE') {
      await env.TOGETHER.delete(room + ':' + slot);
      return reply({ ok: true });
    }
    return reply({ error: 'method' }, 405);
  },
  async scheduled(event, env, ctx) {
    if (env && env.TOGETHER) ctx.waitUntil(runReminders(env));
  },
};
