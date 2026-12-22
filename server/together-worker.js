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
// Записи живут 180 дней с последнего обновления, потом удаляются сами.

const TTL = 180 * 24 * 3600;
const MAX_BODY = 4096;
const ROOM_RE = /^[A-Za-z0-9_-]{22,64}$/;
const HANDOFF_TTL = 2 * 3600;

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
    if (!parts.length) return reply(env && env.TOGETHER ? 'ok v2' : 'KV TOGETHER не подключено', 200, 'text/plain; charset=utf-8');
    if (!env || !env.TOGETHER) return reply({ error: 'kv' }, 500);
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
};
