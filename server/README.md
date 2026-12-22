# Сервер «Копить вместе» (Cloudflare Worker)

`together-worker.js` — посредник для совместной цели. Хранит только
зашифрованные пакеты двух участников; ключ есть лишь в приглашении, сервер
прочитать суммы не может.

## Установка (один раз, всё в браузере)

1. Зарегистрироваться на https://dash.cloudflare.com (бесплатный тариф).
2. **Storage & Databases → KV → Create** — имя `finance-together`.
3. **Workers & Pages → Create → Hello World** — имя `finance-together` → **Deploy**.
4. **Edit code** — удалить всё, вставить содержимое `together-worker.js` → **Deploy**.
5. В Worker: **Bindings → Add binding → KV namespace** —
   Variable name `TOGETHER`, namespace `finance-together` → сохранить/Deploy.
6. Открыть `https://finance-together.<поддомен>.workers.dev` — должно быть `ok v3`.
7. Напоминания (push): Worker → **Settings** → **Trigger Events** → **Add** → **Cron Triggers** → выражение `0 * * * *` (раз в час) → **Add**. Без этого шага уведомления «теперь можно принять» не придут.

Адрес Worker прописывается в `js/together.js` (`DEFAULT_API`).

Бесплатных лимитов (100 000 запросов, 1 000 записей KV в день) хватает с
большим запасом: каждый телефон пишет не чаще раза в 10 минут при изменениях.
