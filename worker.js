// AutoVIN: приймає заявки з сайту й надсилає їх вам у Telegram.
// Секрети (BOT_TOKEN, CHAT_ID) задаються в Cloudflare у Settings -> Variables and Secrets, НЕ в цьому файлі.
const ALLOWED_ORIGIN = "https://zatirkaan-dev.github.io";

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

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(report(env));
  },

  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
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
    if (request.headers.get("Origin") !== ALLOWED_ORIGIN) return reply({ ok: false }, 403);

    let text = "";
    try {
      const body = JSON.parse(await request.text());
      text = String(body.text || "").trim();
    } catch (e) {
      return reply({ ok: false }, 400);
    }
    if (!text || text.length > 3000) return reply({ ok: false }, 400);

    const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: env.CHAT_ID, text: "AutoVIN (сайт)\n\n" + text }),
    });
    return reply({ ok: r.ok }, r.ok ? 200 : 502);
  },
};
