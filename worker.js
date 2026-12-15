// AutoVIN: приймає заявки з сайту й надсилає їх вам у Telegram.
// Секрети (BOT_TOKEN, CHAT_ID) задаються в Cloudflare у Settings -> Variables and Secrets, НЕ в цьому файлі.
const ALLOWED_ORIGIN = "https://zatirkaan-dev.github.io";

export default {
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
