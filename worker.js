// AutoVIN: приймає заявки з сайту й надсилає їх вам у Telegram.
// Секрети (BOT_TOKEN, CHAT_ID) задаються в Cloudflare у Settings -> Variables and Secrets, НЕ в цьому файлі.
const ALLOWED_ORIGINS = ["https://zatirkaan-dev.github.io", "https://autovin.net.ua", "https://www.autovin.net.ua"];

// Щоденний звіт про відвідувачів (Cloudflare Web Analytics) у Telegram.
// Додаткові секрети: CF_API_TOKEN (токен з правом Account Analytics: Read) і CF_ACCOUNT_ID.
async function tg(env, text) {
  return fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: env.CHAT_ID, text }),
  });
}

async function report(env) {
  try {
    if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) {
      await tg(env, "⚠️ Звіт про відвідувачів: не задано CF_API_TOKEN або CF_ACCOUNT_ID.");
      return;
    }
    const to = new Date();
    const from = new Date(to.getTime() - 24 * 3600 * 1000);
    const f = "filter: { datetime_geq: $from, datetime_lt: $to }";
    const query = `query($a: String!, $from: Time!, $to: Time!) { viewer { accounts(filter: { accountTag: $a }) {
      total: rumPageloadEventsAdaptiveGroups(limit: 1, ${f}) { count sum { visits } }
      pages: rumPageloadEventsAdaptiveGroups(limit: 5, orderBy: [count_DESC], ${f}) { count dimensions { requestPath } }
      countries: rumPageloadEventsAdaptiveGroups(limit: 3, orderBy: [count_DESC], ${f}) { count dimensions { countryName } }
    } } }`;
    const r = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.CF_API_TOKEN}` },
      body: JSON.stringify({ query, variables: { a: env.CF_ACCOUNT_ID, from: from.toISOString(), to: to.toISOString() } }),
    });
    const j = await r.json();
    if (j.errors && j.errors.length) {
      await tg(env, "⚠️ Звіт про відвідувачів: помилка Cloudflare: " + String(j.errors[0].message || "").slice(0, 300));
      return;
    }
    const acc = (((j.data || {}).viewer || {}).accounts || [])[0] || {};
    const t = (acc.total || [])[0] || { count: 0, sum: { visits: 0 } };
    let msg = "📊 AutoVIN: відвідувачі за останні 24 години\n\n";
    msg += "Візити: " + ((t.sum && t.sum.visits) || 0) + "\n";
    msg += "Перегляди сторінок: " + (t.count || 0);
    const pages = (acc.pages || []).filter((x) => x.count > 0);
    if (pages.length) msg += "\n\nПопулярні сторінки:\n" + pages.map((x) => (x.dimensions.requestPath || "/") + " — " + x.count).join("\n");
    const cs = (acc.countries || []).filter((x) => x.count > 0);
    if (cs.length) msg += "\n\nКраїни: " + cs.map((x) => x.dimensions.countryName + " — " + x.count).join(", ");
    await tg(env, msg);
  } catch (e) {
    try { await tg(env, "⚠️ Звіт про відвідувачів: збій (" + String(e).slice(0, 200) + ")"); } catch (_) {}
  }
}

// Сторож: перевіряє сайт, каталог і Telegram. Нічого не змінює, лише повідомляє.
const SITE_URL = "https://autovin.net.ua/";
const API_URL = "https://194-28-86-101.sslip.io";

async function getJson(url, ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms || 10000);
  try {
    const r = await fetch(url, { signal: c.signal });
    let j = null;
    try { j = await r.json(); } catch (_) {}
    return { status: r.status, json: j };
  } finally { clearTimeout(t); }
}

async function checkOnce(env) {
  const bad = [];
  let total = null;
  try {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 10000);
    const r = await fetch(SITE_URL, { signal: c.signal });
    const body = await r.text();
    clearTimeout(t);
    if (r.status !== 200 || body.indexOf("AutoVIN") < 0) bad.push("Сайт не відкривається нормально (код " + r.status + ")");
  } catch (e) { bad.push("Сайт не відповідає"); }
  try {
    const r = await getJson(API_URL + "/api/items?section=" + encodeURIComponent("Деталі для ТО") + "&page=1", 12000);
    const d = r.json || {};
    total = typeof d.total === "number" ? d.total : null;
    if (r.status !== 200) bad.push("Сервер каталогу відповідає з помилкою (код " + r.status + ")");
    else if (total === null || total < 500 || !(d.items && d.items.length)) bad.push("Каталог порожній або пошкоджений (знайдено: " + total + ")");
  } catch (e) { bad.push("Сервер каталогу не відповідає"); }
  try {
    const r = await getJson("https://api.telegram.org/bot" + env.BOT_TOKEN + "/getMe", 10000);
    if (!(r.json && r.json.ok)) bad.push("Telegram не приймає токен бота: заявки з сайту не дійдуть");
  } catch (e) { bad.push("Telegram недоступний з Cloudflare"); }
  return { bad, total };
}

async function check(env) {
  let res = await checkOnce(env);
  if (res.bad.length) {
    await new Promise((r) => setTimeout(r, 15000));
    res = await checkOnce(env);
  }
  return res;
}

// Щохвилини 5: якщо щось не так, пише раз на 15 хвилин, поки не виправиться.
async function watch(env, minute) {
  try {
    const res = await check(env);
    if (res.bad.length && minute % 15 < 5) {
      await tg(env, "⚠️ AutoVIN: проблема\n\n" + res.bad.map((x) => "• " + x).join("\n") + "\n\nНапишіть Claude, що саме у цьому повідомленні.");
    }
  } catch (e) {}
}

async function dailyStatus(env) {
  try {
    const res = await check(env);
    if (res.bad.length) await tg(env, "⚠️ AutoVIN: стан зараз\n\n" + res.bad.map((x) => "• " + x).join("\n"));
    else await tg(env, "✅ AutoVIN: усе працює. Сайт відкривається, каталог відповідає, Telegram приймає заявки.");
  } catch (e) {}
}

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === "0 19 * * *") {
      ctx.waitUntil(report(env).then(() => dailyStatus(env)));
    } else {
      ctx.waitUntil(watch(env, new Date(event.scheduledTime || Date.now()).getUTCMinutes()));
    }
  },

  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const okOrigin = ALLOWED_ORIGINS.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": okOrigin ? origin : ALLOWED_ORIGINS[0],
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    const reply = (obj, status = 200) =>
      new Response(JSON.stringify(obj), {
        status,
        headers: { "Content-Type": "application/json", ...cors },
      });

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.method !== "POST") return reply({ ok: false }, 405);
    if (!okOrigin) return reply({ ok: false }, 403);

    let text = "";
    let photos = [];
    let why = "";
    try {
      const ct = request.headers.get("Content-Type") || "";
      if (ct.includes("multipart/form-data")) {
        const fd = await request.formData();
        text = String(fd.get("text") || "").trim();
        photos = fd.getAll("photo").filter((f) => f && typeof f === "object" && f.size > 0);
      } else {
        const body = JSON.parse(await request.text());
        text = String(body.text || "").trim();
        const arr = Array.isArray(body.photos) ? body.photos.slice(0, 3) : [];
        for (const b64 of arr) {
          const s = String(b64 || "");
          if (!s || s.length > 8 * 1024 * 1024) { why = "photo-size"; continue; }
          const bin = atob(s);
          const u8 = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
          photos.push(new Blob([u8], { type: "image/jpeg" }));
        }
      }
    } catch (e) {
      return reply({ ok: false, why: "parse: " + String(e).slice(0, 80) }, 400);
    }
    if (photos.length > 3) return reply({ ok: false, why: "too-many" }, 400);
    if (!text) return reply({ ok: false, why: "no-text" }, 400);
    if (text.length > 3000) return reply({ ok: false, why: "long-text" }, 400);

    const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: env.CHAT_ID, text: "AutoVIN (сайт)\n\n" + text }),
    });
    let sent = 0;
    if (r.ok) {
      for (let i = 0; i < photos.length; i++) {
        try {
          const f = new FormData();
          f.append("chat_id", env.CHAT_ID);
          f.append("caption", "📎 Фото до заявки (" + (i + 1) + "/" + photos.length + ")");
          f.append("photo", photos[i], "photo" + (i + 1) + ".jpg");
          const pr = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, { method: "POST", body: f });
          if (pr.ok) sent++;
        } catch (e) {}
      }
    }
    return reply({ ok: r.ok, photos: sent, total: photos.length, why }, r.ok ? 200 : 502);
  },
};
