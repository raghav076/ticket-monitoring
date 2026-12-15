import { isAbsolute } from "node:path";
import { backup } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { localDate } from "./lib.js";
import {
  movies,
  cinemas,
  discover,
  endpoint,
  parse,
  request,
  requireValid,
} from "./listings.js";
import { open, observe, transaction, delay, deliver, send } from "./store.js";
const c = process.env,
  cmd = process.argv[2] || "run";
const num = (key, min = 1, max = 86400) => {
  const v = Number(c[key]);
  requireValid(Number.isInteger(v) && v >= min && v <= max, key);
  return v;
};
const today = () => localDate(new Date(), 330);
const dates = [];
for (
  let d = c.START_DATE;
  d <= c.END_DATE;
  d = localDate(new Date(Date.parse(d) + 86400000), 0)
) {
  requireValid(dates.length < 366, "Date range");
  dates.push(d);
}
requireValid(
  dates.length &&
    [c.START_DATE, c.END_DATE].every(
      (d) => new Date(d).toISOString().slice(0, 10) === d,
    ) &&
    c.TZ === "Asia/Kolkata" &&
    c.ALERT_ON_INITIAL_BASELINE === "false" &&
    /^https:\/\/[\w.-]+(:\d+)?$/.test(c.NTFY_URL) &&
    /^[\w-]+$/.test(c.NTFY_TOPIC || "") &&
    ["true", "false"].includes(c.NTFY_ENABLED) &&
    isAbsolute(c.DATABASE_PATH || ""),
  "Invalid configuration",
);
const cfg = {
  ...c,
  interval: num("POLL_INTERVAL_SECONDS", 10) * 1000,
  base: num("BACKOFF_SECONDS") * 1000,
  timeout: num("REQUEST_TIMEOUT_SECONDS", 1, 120) * 1000,
};
const workers = num("MAX_CONCURRENT_REQUESTS", 1, 4),
  gap = num("REQUEST_GAP_MS", 500),
  retries = num("MAX_RETRIES", 0, 8);
const overrides = [c.AVENGERS_EVENTS, c.DUNE_EVENTS];
overrides.forEach((v, i) => {
  if (v) discover("", i, v);
});
if (cmd === "validate") process.exit();
if (cmd === "test") {
  console.log("ntfy acknowledged", await send(cfg));
  process.exit();
}
const db = open(c.DATABASE_PATH);
const get = (k) => db.prepare("SELECT v FROM meta WHERE k=?").get(k)?.v;
const set = (k, v) =>
  db.prepare("INSERT OR REPLACE INTO meta VALUES(?,?)").run(k, String(v));
const active = () => dates.filter((d) => d >= today());
const key = (i, j, d) => [movies[i], cinemas[j], d].join("|");
for (const d of dates)
  for (const i of movies.keys())
    for (const j of cinemas.keys())
      db.prepare("INSERT OR IGNORE INTO checks(k) VALUES(?)").run(key(i, j, d));
const tables = {
  checks: "checks",
  shows: "shows",
  history: "outbox",
  status: "meta",
};
if (Object.hasOwn(tables, cmd)) {
  console.table(db.prepare("SELECT * FROM " + tables[cmd]).all());
  process.exit();
}
if (cmd === "backup") {
  await backup(db, c.DATABASE_PATH + ".bak");
  process.exit();
}
if (cmd === "trigger") {
  set("trigger", 1);
  process.exit();
}
if (cmd === "health") {
  requireValid(
    db.prepare("PRAGMA quick_check").get().quick_check === "ok" &&
      Number(get("heartbeat")) > Date.now() - 90000,
    "Stale heartbeat or corrupt database",
  );
  process.exit();
}
requireValid(cmd === "once" || cmd === "run", "Unknown command");
let stop = false,
  next = 0,
  blocked = Number(get("blockedUntil") || 0);
for (const sig of ["SIGINT", "SIGTERM"])
  process.on(sig, () => {
    stop = true;
  });
const log = (event, fields = {}) => {
  if (event === "error" || c.LOG_LEVEL === "INFO")
    console.log(JSON.stringify({ at: new Date(), event, ...fields }));
};
async function wait(until) {
  while (!stop && Date.now() < until && active().length)
    await sleep(Math.min(1000, until - Date.now()));
}
async function read(url) {
  for (let n = 0; ; n++) {
    const slot = Math.max(Date.now(), next);
    next = slot + gap;
    await wait(slot);
    requireValid(!stop && active().length && Date.now() >= blocked, "Paused");
    try {
      return await request(
        url,
        {
          headers: {
            "Cache-Control": "no-cache",
            "x-region-code": "HYD",
            "x-region-slug": "hyderabad",
          },
        },
        cfg.timeout,
      );
    } catch (e) {
      if ([401, 403, 429].includes(e.status) || e.delay || n >= retries) {
        const count = Number(get("failures") || 0);
        blocked = Math.max(
          blocked,
          Date.now() +
            Math.max(
              e.delay || 0,
              delay(count, cfg.base),
              [403, 401].includes(e.status) ? 3600000 : 0,
            ),
        );
        set("blockedUntil", blocked);
        set("failures", count + 1);
        throw e;
      }
      await wait(Date.now() + delay(n, cfg.base));
    }
  }
}
async function cycle() {
  let html = "",
    success = 0;
  if (overrides.some((v) => !v)) {
    try {
      html = await read("https://in.bookmyshow.com/explore/movies-hyderabad");
    } catch (e) {
      log("error", { reason: e.message });
    }
  }
  const jobs = [];
  for (const i of movies.keys()) {
    try {
      const events = discover(html, i, overrides[i]);
      for (const d of active())
        jobs.push(async () => {
          const rows = [[], []];
          for (const event of events) {
            const data = JSON.parse(await read(endpoint(event, d)));
            parse(data, event, d, [c.ALLU_ID, c.AMB_ID]).forEach((r, j) => {
              rows[j].push(...r);
            });
          }
          transaction(db, () =>
            rows.forEach((r, j) => {
              const venueKey = "venue" + j;
              const codes = new Set(r.map((x) => x.venueCode));
              const known = get(venueKey);
              if (known) codes.add(known);
              requireValid(codes.size <= 1, "Venue ID changed");
              if (r.length) set(venueKey, r[0].venueCode);
              observe(db, key(i, j, d), r, Date.now());
            }),
          );
          success += 2;
        });
    } catch (e) {
      log("error", { movie: movies[i], reason: e.message });
    }
  }
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (jobs.length && !stop && Date.now() >= blocked) {
        try {
          await jobs.shift()();
        } catch (e) {
          log("error", {
            reason: e instanceof SyntaxError ? "Malformed JSON" : e.message,
          });
        }
      }
    }),
  );
  if (success && Date.now() >= blocked) set("failures", 0);
  set("cycleSuccess", success);
  log("cycle", { success, expected: active().length * 4 });
}
set("heartbeat", Date.now());
const heartbeat = setInterval(() => set("heartbeat", Date.now()), 15000);
while (!stop) {
  if (!active().length) {
    if (get("state") !== "expired") set("state", "expired");
    if(cmd==="once")break;
    await sleep(1000);
    continue;
  }
  if (Date.now() < blocked) {
    set("state", "backoff");
    if(cmd==="once")break;
    await wait(blocked);
    continue;
  }
  const start = Date.now();
  set("trigger", 0);
  set("state", "checking");
  set("cycleSuccess", 0);
  try {
    await cycle();
    if (!stop && active().length) await deliver(db, cfg, Date.now(), start);
  } catch (e) {
    log("error", { reason: e.message });
  }
  set(
    "state",
    get("venue0") &&
      get("venue1") &&
      Number(get("cycleSuccess")) === active().length * 4
      ? "verified"
      : "degraded",
  );
  if(cmd==="once")break;
  while (
    cmd!=="once" &&
    !stop &&
    active().length &&
    Date.now() < start + cfg.interval &&
    get("trigger") !== "1"
  )
    await sleep(1000);
}
clearInterval(heartbeat);
db.close();
