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


// ===== Відгуки з підтвердженням кнопкою в Telegram =====
// Потрібно: KV-сховище з назвою біндингу REVIEWS і секрет WEBHOOK_SECRET.
async function tgApi(env, method, body) {
  return fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function parseReview(text) {
  if (text.indexOf("⭐ Новий відгук") !== 0) return null;
  const m = text.match(/Оцінка:\s*(\d)\/5\s*\nІм'я:\s*([^\n]*)\nВідгук:\s*([\s\S]*)$/);
  if (!m) return null;
  const rating = parseInt(m[1], 10);
  const name = m[2].trim().slice(0, 60);
  const body = m[3].trim().slice(0, 1000);
  if (!(rating >= 1 && rating <= 5) || !name || !body) return null;
  return { rating, name, text: body };
}

async function getApproved(env) {
  try { return (await env.REVIEWS.get("approved", "json")) || []; } catch (e) { return []; }
}

async function onCallback(env, cq) {
  const chat = cq.message && cq.message.chat ? String(cq.message.chat.id) : "";
  if (chat !== String(env.CHAT_ID)) {
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id, text: "Немає доступу" });
    return;
  }
  const parts = String(cq.data || "").split(":");
  const act = parts[0];
  const id = parts[1] || "";
  const msg = cq.message;
  const base = String(msg.text || "");
  const edit = (suffix, kb) => tgApi(env, "editMessageText", {
    chat_id: msg.chat.id,
    message_id: msg.message_id,
    text: (base + "\n\n" + suffix).slice(0, 4000),
    reply_markup: { inline_keyboard: kb || [] },
  });
  if (!/^[a-z0-9]{6,20}$/.test(id)) {
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id, text: "Помилка" });
    return;
  }
  if (act === "ok") {
    const raw = await env.REVIEWS.get("p:" + id, "json");
    if (!raw) {
      await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id, text: "Уже оброблено" });
      return;
    }
    const date = new Date().toLocaleDateString("uk-UA", { timeZone: "Europe/Kyiv" });
    let list = await getApproved(env);
    list = list.filter((x) => x[4] !== id);
    list.unshift([raw.name, raw.rating, raw.text, date, id]);
    await env.REVIEWS.put("approved", JSON.stringify(list.slice(0, 50)));
    await env.REVIEWS.delete("p:" + id);
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id, text: "Опубліковано на сайті" });
    await edit("✅ Опубліковано на сайті", [[{ text: "🗑 Зняти з сайту", callback_data: "rm:" + id }]]);
  } else if (act === "no") {
    await env.REVIEWS.delete("p:" + id);
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id, text: "Відхилено" });
    await edit("❌ Відхилено");
  } else if (act === "rm") {
    const list = (await getApproved(env)).filter((x) => x[4] !== id);
    await env.REVIEWS.put("approved", JSON.stringify(list));
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id, text: "Знято з сайту" });
    await edit("🗑 Знято з сайту");
  } else {
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id });
  }
}

// Виправлення слів, які ШІ розпізнав неточно (латиницею або з помилками).
const KW = ["гальмівні","гальмівний","колодки","диски","диск","супорт","барабани","амортизатори","амортизатор","стійка","стійки","пружини","фільтр","фільтри","масляний","повітряний","салонний","паливний","масло","моторне","свічки","запалювання","ремінь","ланцюг","помпа","радіатор","термостат","сальник","прокладка","ролик","підшипник","ступиця","важіль","сайлентблок","тяга","наконечник","рульова","кульова","опора","пильовик","датчик","генератор","стартер","акумулятор","лампа","щітки","склоочисника","зчеплення","комплект","антифриз","тосол","рідина","двигун","коробка","карданний","приводний","вихлопна","глушник","каталізатор"];
const BRANDS = ["audi","bmw","mercedes","volkswagen","skoda","toyota","renault","ford","opel","honda","hyundai","kia","mazda","nissan","peugeot","citroen","fiat","volvo","seat","subaru","mitsubishi","suzuki","lexus","chevrolet","daewoo","lada","vw"];
const TR = { a:"а", b:"б", c:"к", d:"д", e:"е", f:"ф", g:"г", h:"х", i:"і", j:"й", k:"к", l:"л", m:"м", n:"н", o:"о", p:"п", q:"к", r:"р", s:"с", t:"т", u:"у", v:"в", w:"в", x:"кс", y:"и", z:"з" };
const translit = (w) => w.replace(/sh/g, "ш").replace(/ch/g, "ч").replace(/zh/g, "ж").replace(/[a-z]/g, (c) => TR[c] || c);
const norm = (w) => w.replace(/[іїы]/g, "и").replace(/є/g, "е").replace(/ё/g, "е").replace(/ґ/g, "г");
function lev(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function fixWord(w) {
  const low = w.toLowerCase();
  if (/\d/.test(low) || BRANDS.includes(low)) return w;
  const cand = /^[a-z]+$/.test(low) ? translit(low) : low;
  if (cand.length < 5) return w;
  let best = null, bd = 99;
  for (const k of KW) {
    const d = lev(norm(cand), norm(k));
    if (d < bd) { bd = d; best = k; }
  }
  return best && bd <= Math.floor(cand.length / 4) ? best : w;
}
const NUM = { "нуль": 0, "ноль": 0, "п'ять": 5, "п’ять": 5, "пять": 5, "десять": 10, "п'ятнадцять": 15, "п’ятнадцять": 15, "двадцять": 20, "тридцять": 30, "сорок": 40, "п'ятдесят": 50, "п’ятдесят": 50, "шістдесят": 60 };
function viscosity(t) {
  const re = /(нуль|ноль|п['’]ять|пять|десять|п['’]ятнадцять|двадцять)\s+(?:вэ|ве|ві|в|w|дубль\s*в|дабл\s*ю)\s+(двадцять|тридцять|сорок|п['’]ятдесят|шістдесят)/gi;
  return t.replace(re, (m, a, b) => NUM[a.toLowerCase()] + "W-" + NUM[b.toLowerCase()]);
}
function fixText(t) {
  const ok = (w) => !/[^a-zA-Zа-щьюяіїєґА-ЩЬЮЯІЇЄҐ0-9'’\-.]/.test(w);
  const words = viscosity(t).split(/\s+/).filter(Boolean).filter(ok);
  return words.map((w) => fixWord(w.replace(/[.,!?;:]+$/g, ""))).join(" ");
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
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    const reply = (obj, status = 200) =>
      new Response(JSON.stringify(obj), {
        status,
        headers: { "Content-Type": "application/json", ...cors },
      });

    const path = new URL(request.url).pathname;
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    // Голос у текст: сайт надсилає короткий запис, Cloudflare AI повертає текст.
    if (request.method === "POST" && path === "/stt") {
      if (!okOrigin) return reply({ error: "origin" }, 403);
      if (!env.AI) return reply({ error: "no-ai" }, 500);
      const buf = await request.arrayBuffer();
      if (buf.byteLength < 500 || buf.byteLength > 1500000) return reply({ error: "size" }, 400);
      try {
        const u = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < u.length; i += 8192) bin += String.fromCharCode.apply(null, u.subarray(i, i + 8192));
        const hint = "Автозапчастини: гальмівні колодки, гальмівні диски, амортизатори, масляний фільтр, повітряний фільтр, масло десять вэ сорок, 10W-40, 5W-30, 5W-40, свічки запалювання, ремінь ГРМ, Ауді, БМВ, Фольксваген, Мерседес, Рено, Шкода, Тойота.";
        const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: btoa(bin), language: "uk", initial_prompt: hint });
        let txt = String((r && r.text) || "").trim();
        if (txt.indexOf("Автозапчастини:") >= 0) txt = "";
        return reply({ text: fixText(txt).slice(0, 200) });
      } catch (e) {
        return reply({ error: "stt", detail: String((e && e.message) || e).slice(0, 120) }, 502);
      }
    }

    if (request.method === "GET" && path === "/reviews") {
      const list = env.REVIEWS ? await getApproved(env) : [];
      return new Response(JSON.stringify(list), {
        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=60" },
      });
    }

    // Одноразове підключення кнопок: відкрийте /setup?key=<WEBHOOK_SECRET> у браузері.
    if (request.method === "GET" && path === "/setup") {
      const key = new URL(request.url).searchParams.get("key") || "";
      if (!env.WEBHOOK_SECRET) return new Response("forbidden", { status: 403 });
      const hookUrl = new URL(request.url).origin + "/tg";
      const sr = await tgApi(env, "setWebhook", {
        url: hookUrl,
        secret_token: env.WEBHOOK_SECRET,
        allowed_updates: ["callback_query"],
      });
      const sj = await sr.json().catch(() => ({}));
      return new Response(JSON.stringify({ ok: sj.ok === true, description: sj.description || "" }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    if (request.method === "POST" && path === "/tg") {
      if (!env.WEBHOOK_SECRET || request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        const upd = await request.json();
        if (upd && upd.callback_query && env.REVIEWS) await onCallback(env, upd.callback_query);
      } catch (e) {}
      return new Response("ok");
    }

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
  // фото першого товару із замовлення (маркер §IMG:URL в кінці тексту)
  const _pm = text.match(/\n§IMG:(https:\/\/cdn\.bm\.parts\/\S+)\s*$/);
  if (_pm) {
    text = text.replace(_pm[0], "").trim();
    if (photos.length === 0) {
      try {
        const _rr = await fetch(_pm[1]);
        if (_rr.ok) { const _bl = await _rr.blob(); if (_bl.size > 0 && _bl.size < 8 * 1024 * 1024) photos.push(_bl); }
      } catch (_e) {}
    }
  }
    const msgBody = { chat_id: env.CHAT_ID, text: "AutoVIN (сайт)\n\n" + text };
    const rv = parseReview(text);
    if (rv && env.REVIEWS) {
      try {
        const id = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
        await env.REVIEWS.put("p:" + id, JSON.stringify(rv), { expirationTtl: 60 * 24 * 3600 });
        msgBody.reply_markup = { inline_keyboard: [[
          { text: "✅ Опублікувати", callback_data: "ok:" + id },
          { text: "❌ Відхилити", callback_data: "no:" + id },
        ]] };
      } catch (e) {}
    }    // замовлення з фото: одне повідомлення, артикул блоком (<pre>)
    if (photos.length === 1 && !msgBody.reply_markup && msgBody.text.indexOf("Нове замовлення") !== -1) {
      let cap = msgBody.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/\(([^()]+)\) ×/g, "\n<pre>$1</pre>×");
      if (cap.length <= 1024) {
        try {
          const f = new FormData();
          f.append("chat_id", env.CHAT_ID);
          f.append("caption", cap);
          f.append("parse_mode", "HTML");
          f.append("photo", photos[0], "photo1.jpg");
          const pr = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, { method: "POST", body: f });
          if (pr.ok) return reply({ ok: true, photos: 1, total: 1 });
        } catch (e) {}
      }
    }
        if (photos.length >= 1 && !msgBody.reply_markup && msgBody.text.length <= 1024) {
      try {
        const f = new FormData();
        f.append("chat_id", env.CHAT_ID);
        let pr;
        if (photos.length === 1) {
          f.append("caption", msgBody.text);
          f.append("photo", photos[0], "photo1.jpg");
          pr = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, { method: "POST", body: f });
        } else {
          const media = photos.map((p, i) => {
            const o = { type: "photo", media: "attach://p" + i };
            if (i === 0) o.caption = msgBody.text;
            return o;
          });
          f.append("media", JSON.stringify(media));
          photos.forEach((p, i) => f.append("p" + i, p, "p" + i + ".jpg"));
          pr = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMediaGroup`, { method: "POST", body: f });
        }
        if (pr.ok) return reply({ ok: true, photos: photos.length, total: photos.length, why }, 200);
      } catch (e) {}
    }    if (msgBody.text.indexOf("Нове замовлення") !== -1) {
      msgBody.text = msgBody.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/\(([^()]+)\) ×/g, "(<code>$1</code>) ×");
      msgBody.parse_mode = "HTML";
    }      msgBody.text = msgBody.text.replace(/\(<code>([^<]+)<\/code>\) ×/g, "\n<pre>$1</pre>×");
    const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(msgBody),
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
