/**
 * MEGAPARC — INDEPENDENT EXTERNAL MONITOR (OWNER «GOOGLE ANALYTICS 4 & COMMERCIAL INTELLIGENCE» §10, 2026-12-02).
 *
 * Read-only checks of the public site and of the production server, from outside both. It creates nothing: no conversation,
 * no visit request, no message — only GET requests any visitor's browser makes, plus the protected health endpoint when its
 * secret is given.
 *
 *   node monitor.mjs                 prints the table; exit 1 when a CRITICAL check fails
 *
 * Environment (all optional):
 *   OPS_SECRET             Bearer for GET /v1/ops/health and /v1/ops/readiness — never printed; without it those checks are «not checked».
 *                          The Release Manager's recommendation (02.12.2026): do NOT give it to the scheduler — the server reports its own
 *                          queues, Telegram deliveries and retention in the managers' group; this observer watches availability
 *   ALERT_TELEGRAM_TOKEN   the token of the notifier bot (a SEPARATE bot that can only post — never the production bot's token)
 *   ALERT_TELEGRAM_CHATS   the recipients' chat ids, comma-separated — for the MONITORING topic: the managers' group id (-100…)
 *   ALERT_TELEGRAM_THREAD  the topic's id (message_thread_id) of «MONITORING» in that group — the OWNER's preferred channel
 *   STATE_FILE             a JSON file kept between runs (the scheduler restores it): the critical checks that failed last time and when
 *                          the last message went. A message goes when a critical check FAILS that was not failing (a new or a repeated
 *                          critical failure), once an hour while failures last, and once when everything is RESOLVED — nothing else
 *   PREVIOUS_STATE / REMIND  the older interface (no state file): «ok» | «failed» of the previous run and «1» on the hourly run
 *   ALERT_DRY_RUN          «1» prints the message instead of sending it (a check of the logic)
 *   SITE, BACKEND, MEDIA   other origins (a preview; an unreachable address to rehearse an outage)
 *
 * A complete outage of the server (the Cloudflare Worker unreachable) is a failed fetch here: «server · answers» fails, the run
 * fails, the recipients are told. The server cannot report its own disappearance — this observer, outside Cloudflare, can.
 *
 * Meant for a scheduler outside the monitored infrastructure (GitHub Actions: docs/analytics/monitoring/monitor.workflow.yml —
 * a failed run also sends GitHub's own e-mail). No personal data is read, stored or sent.
 */
const SITE = process.env.SITE ?? "https://www.megaparc.md";
const BACKEND = process.env.BACKEND ?? "https://megaparc-assistant-production.megaparc-assistant-server.workers.dev";
const MEDIA = process.env.MEDIA ?? "https://megaparc-media.megaparc-assistant-server.workers.dev";
const AGENT = "MEGAPARC-monitor/1.0 (read-only availability check)";
const results = [];

async function get(url, { headers = {}, timeout = 20_000 } = {}) {
  const started = Date.now();
  try {
    const response = await fetch(url, { headers: { "user-agent": AGENT, ...headers }, redirect: "follow", signal: AbortSignal.timeout(timeout) });
    return { status: response.status, ms: Date.now() - started, text: await response.text(), type: response.headers.get("content-type") ?? "" };
  } catch (error) {
    return { status: 0, ms: Date.now() - started, text: "", type: "", error: String(error?.cause?.code ?? error?.name ?? "error") };
  }
}
/** level: CRITICAL (the administrator is alerted) · WARNING (reported, no alert) */
const check = (level, name, ok, detail) => results.push({ level, name, ok, detail });
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };

// ---- the site
for (const [name, path, marker] of [["site · home RO", "/", '<html lang="ro"'], ["site · home RU", "/ru/", '<html lang="ru"'], ["site · home EN", "/en/", '<html lang="en"'], ["site · Moscova 20", "/ru/projects/moscova-20/", "Moscova 20"], ["site · leasing", "/ru/leasing/", "MEGAPARC"], ["site · privacy policy", "/ru/privacy/", "MEGAPARC"], ["site · visit planner page", "/ru/visit/moscova-20/", "MEGAPARC"]]) {
  const r = await get(`${SITE}${path}`);
  check("CRITICAL", name, r.status === 200 && r.text.includes(marker), `${r.status || r.error} · ${r.ms} ms`);
  if (r.status === 200) check("WARNING", `${name} · answer under 3 s`, r.ms < 3000, `${r.ms} ms`);
}
{
  const r = await get(`${SITE}/sitemap.xml`);
  const count = (r.text.match(/<loc>/g) ?? []).length;
  check("CRITICAL", "site · sitemap", r.status === 200 && count >= 60, `${r.status || r.error} · ${count} addresses`);
  const robots = await get(`${SITE}/robots.txt`);
  check("WARNING", "site · robots.txt names the sitemap", robots.status === 200 && /Sitemap:\s*https:\/\/www\.megaparc\.md\/sitemap\.xml/i.test(robots.text), String(robots.status || robots.error));
  const missing = await get(`${SITE}/monitor-no-such-page-${Date.now()}/`);
  check("WARNING", "site · an unknown address answers 404", missing.status === 404, String(missing.status || missing.error));
  const rate = await get(`${SITE}/data/nbm-eur-mdl.json`);
  const record = json(rate.text);
  const stamp = record && (record.date ?? record.rateDate ?? record.updated ?? "");
  const day = typeof stamp === "string" ? Date.parse(stamp.split(".").length === 3 ? stamp.split(".").reverse().join("-") : stamp) : NaN;
  check("WARNING", "site · NBM rate record not older than 5 days", rate.status === 200 && Number.isFinite(day) && Date.now() - day < 5 * 86_400_000, `${rate.status || rate.error} · ${stamp || "no date"}`);
  const tour = await get(`${SITE}/Moscova20_3D_tour_site/index.html`);
  check("CRITICAL", "site · 360° tour package", tour.status === 200 && tour.text.length > 10_000, `${tour.status || tour.error} · ${tour.text.length} bytes`);
}
// ---- HTTP → HTTPS and the bare domain → www (RM, 02.12.2026: the OWNER's list «HTTP и HTTPS»)
for (const origin of ["http://www.megaparc.md/", "http://megaparc.md/", "https://megaparc.md/"]) {
  if (process.env.SITE && process.env.SITE !== "https://www.megaparc.md") break;
  try {
    const response = await fetch(origin, { headers: { "user-agent": AGENT }, redirect: "manual", signal: AbortSignal.timeout(20_000) });
    const location = response.headers.get("location") ?? "";
    check("CRITICAL", `site · ${origin} → https://www.megaparc.md/`, [301, 308].includes(response.status) && location.startsWith("https://www.megaparc.md/"), `${response.status} → ${location || "—"}`);
  } catch (error) {
    check("CRITICAL", `site · ${origin} → https://www.megaparc.md/`, false, String(error?.cause?.code ?? error?.name ?? "error"));
  }
}
// ---- Commercial Desk: the page, and the server's cabinet module answering (401 without a session = on and protected)
{
  const page = await get(`${SITE}/desk/`);
  check("CRITICAL", "desk · the cabinet page", page.status === 200 && page.text.includes("Commercial Desk"), `${page.status || page.error} · ${page.ms} ms`);
  const me = await get(`${BACKEND}/v1/desk/me`, { headers: { origin: SITE } });
  check("CRITICAL", "desk · the server's cabinet module (protected)", me.status === 401, `${me.status || me.error}`);
}
// ---- the film (the first kilobyte of each master, as a player's first request)
for (const file of ["moscova-20-promo-4k-ro-v2.mp4", "moscova-20-promo-4k-ru.mp4"]) {
  const started = Date.now();
  try {
    const response = await fetch(`${MEDIA}/moscova-20/${file}`, { headers: { "user-agent": AGENT, range: "bytes=0-1023" }, signal: AbortSignal.timeout(20_000) });
    const bytes = (await response.arrayBuffer()).byteLength;
    check("CRITICAL", `film · ${file}`, response.status === 206 && bytes === 1024 && /video\/mp4/.test(response.headers.get("content-type") ?? ""), `${response.status} · ${bytes} bytes · ${Date.now() - started} ms`);
  } catch (error) {
    check("CRITICAL", `film · ${file}`, false, String(error?.name ?? "error"));
  }
}
// ---- the server
{
  const health = await get(`${BACKEND}/v1/health`);
  check("CRITICAL", "server · answers", health.status === 200 && json(health.text)?.ok === true, `${health.status || health.error} · ${health.ms} ms`);
  const status = await get(`${BACKEND}/v1/status`, { headers: { origin: SITE } });
  const s = json(status.text);
  // «live» = the chat accepts new conversations; «open» = the office is open right now (outside the working hours the chat still accepts
  // and tells the visitor the answer comes in working hours) — information only, never an alarm (dry run 03.12.2026 07:16: a false alarm)
  check("CRITICAL", "chat · accepts new conversations from the site", status.status === 200 && s?.live === true, `${status.status || status.error}${s ? ` · live ${s.live}` : ""}`);
  check("INFO", "chat · office hours now", true, s ? (s.open ? "open" : "closed — enquiries are accepted and answered in working hours") : "no status");
  check("CRITICAL", "chat · Turnstile configured", Boolean(s?.challenge) && typeof s?.siteKey === "string" && s.siteKey.length > 10, s ? `challenge ${s.challenge}` : "no status");
  const turnstile = await get("https://challenges.cloudflare.com/turnstile/v0/api.js");
  check("CRITICAL", "Turnstile · the widget's script loads", turnstile.status === 200 && turnstile.text.length > 1000, String(turnstile.status || turnstile.error));
  const slots = await get(`${BACKEND}/v1/visits/availability?property=moscova-20`, { headers: { origin: SITE } });
  const a = json(slots.text);
  check("CRITICAL", "visits · the calendar answers", slots.status === 200 && Array.isArray(a?.days), String(slots.status || slots.error));
  // commercial readiness, not a technical fault: without a free time nobody can book a viewing
  check("WARNING", "visits · Moscova 20 has at least one free time", Array.isArray(a?.days) && a.days.some((day) => (day.slots ?? []).length > 0), Array.isArray(a?.days) ? `${a.days.length} open days in ${a.horizonDays} days` : "no answer");
  if (process.env.OPS_SECRET) {
    const ops = await get(`${BACKEND}/v1/ops/health`, { headers: { authorization: `Bearer ${process.env.OPS_SECRET}` } });
    const body = json(ops.text);
    check("CRITICAL", "server · operational health (queues, Telegram, deliveries)", ops.status === 200, `${ops.status || ops.error}${body?.status ? ` · ${body.status}` : ""}`);
    const ready = await get(`${BACKEND}/v1/ops/readiness`, { headers: { authorization: `Bearer ${process.env.OPS_SECRET}` } });
    if (ready.status !== 404) check("WARNING", "platform · commercial readiness", ready.status === 200, String(ready.status || ready.error));
  } else {
    results.push({ level: "INFO", name: "server · operational health", ok: true, detail: "not checked — OPS_SECRET not given" });
  }
}

// ---- the report
const failed = results.filter((item) => !item.ok);
const critical = failed.filter((item) => item.level === "CRITICAL");
for (const item of results) console.log(`${item.ok ? (item.level === "INFO" ? "INFO" : "PASS") : item.level === "CRITICAL" ? "FAIL" : "WARN"}  ${item.name}  —  ${item.detail}`);
console.log(`\nmonitor ${new Date().toISOString()}: ${results.length - failed.length} ok · ${critical.length} critical · ${failed.length - critical.length} warnings`);

// ---- the recipients are told: a critical check that FAILS and was not failing (new or repeated), once an hour while failures last,
// once when everything is RESOLVED — never twice for the same open problem (STATE_FILE keeps the names and the last message's time)
const fs = await import("node:fs");
const now = critical.length ? "failed" : "ok";
const failingNow = critical.map((item) => item.name);
let kind = null;
let fresh = [];
let state = null;
if (process.env.STATE_FILE) {
  try { state = JSON.parse(fs.readFileSync(process.env.STATE_FILE, "utf8")); } catch { state = null; }
  const before = Array.isArray(state?.failing) ? state.failing : [];
  const lastSent = Number(state?.notifiedAt ?? 0);
  fresh = failingNow.filter((name) => !before.includes(name));
  if (fresh.length) kind = before.length ? "NEW" : "PROBLEM";
  else if (failingNow.length && Date.now() - lastSent >= 60 * 60_000) kind = "REMINDER";
  else if (!failingNow.length && before.length) kind = "RESOLVED";
} else {
  const previous = (process.env.PREVIOUS_STATE ?? "").toLowerCase();
  kind = now === "failed" ? (previous === "failed" ? (process.env.REMIND === "1" ? "REMINDER" : null) : "PROBLEM") : previous === "failed" ? "RESOLVED" : null;
}
const stamp = new Date().toLocaleString("ru-RU", { timeZone: "Europe/Chisinau", hour12: false });
const title = { PROBLEM: "ПРОБЛЕМА", NEW: "НОВЫЙ КРИТИЧЕСКИЙ СБОЙ", REMINDER: "ПРОБЛЕМА СОХРАНЯЕТСЯ" }[kind] ?? "";
const text = kind === "RESOLVED"
  ? `MEGAPARC · монитор · ВОССТАНОВЛЕНО\n${stamp} (Кишинёв): все критические проверки сайта и сервера в норме.`
  : kind
    ? `MEGAPARC · монитор · ${title}\n${stamp} (Кишинёв) · критических: ${critical.length}${fresh.length && kind === "NEW" ? ` · новых: ${fresh.length}` : ""}\n${critical.map((item) => `• ${fresh.includes(item.name) && kind === "NEW" ? "НОВОЕ · " : ""}${item.name} — ${item.detail}`).join("\n")}`.slice(0, 3500)
    : null;
console.log(`state: ${state ? (state.failing ?? []).length + " failing before" : process.env.PREVIOUS_STATE || "unknown"} → ${now}${kind ? ` · notify: ${kind}` : " · no notification"}`);
const chats = (process.env.ALERT_TELEGRAM_CHATS ?? process.env.ALERT_TELEGRAM_CHAT ?? "").split(",").map((item) => item.trim()).filter(Boolean);
const thread = Number(process.env.ALERT_TELEGRAM_THREAD) || null;
let notified = false;
if (text && process.env.ALERT_DRY_RUN === "1") console.log(`--- message (not sent: dry run; recipients configured: ${chats.length}${thread ? " · into a topic" : ""})\n${text}\n---`);
else if (text && process.env.ALERT_TELEGRAM_TOKEN && chats.length) {
  for (const chat of chats) {
    const sent = await fetch(`https://api.telegram.org/bot${process.env.ALERT_TELEGRAM_TOKEN}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chat, ...(thread ? { message_thread_id: thread } : {}), text, disable_web_page_preview: true }), signal: AbortSignal.timeout(15_000) }).then((response) => response.ok).catch(() => false);
    console.log(sent ? "a recipient was notified" : "a notification could not be sent");
    notified ||= sent;
  }
}
// the next run's memory: the failing names, and the time of the last message (kept when nothing was sent, so a refused send is tried
// again at the next run only as part of the hourly reminder — never a burst)
if (process.env.STATE_FILE) fs.writeFileSync(process.env.STATE_FILE, JSON.stringify({ failing: failingNow, notifiedAt: kind && (notified || process.env.ALERT_DRY_RUN === "1") ? Date.now() : Number(state?.notifiedAt ?? 0), at: Date.now() }));
// the scheduler reads this line to pass the state to the next run and to send its e-mail
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `state=${now}\nnotify=${kind ?? ""}\n`);
process.exit(critical.length ? 1 : 0);
