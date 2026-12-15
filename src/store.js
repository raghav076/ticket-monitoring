import { DatabaseSync } from "node:sqlite";
import { request, requireValid } from "./listings.js";
export function open(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS checks(k TEXT PRIMARY KEY,verified INTEGER);
CREATE TABLE IF NOT EXISTS shows(id TEXT PRIMARY KEY,k TEXT,data TEXT,first INTEGER,verified INTEGER,notified INTEGER,armed INTEGER,revision INTEGER,present INTEGER);
CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY,show TEXT,created INTEGER,due INTEGER,attempts INTEGER DEFAULT 0,receipt TEXT);
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT);`);
  return db;
}
export function transaction(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    fn();
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function observe(db, k, rows, now) {
  const baseline = !db.prepare("SELECT verified FROM checks WHERE k=?").get(k)
    ?.verified;
  db.prepare("UPDATE shows SET present=0 WHERE k=?").run(k);
  const unique = new Map();
  for (const s of rows) {
    if (s.starts <= now) continue;
    const id = JSON.stringify([
      k,
      s.venueCode,
      s.sid || [s.time, s.screen, s.language, s.format, s.eventId],
    ]);
    if (unique.has(id)) {
      requireValid(
        unique.get(id).status === s.status && unique.get(id).time === s.time,
        "Conflicting observations",
      );
      continue;
    }
    unique.set(id, s);
    const old = db.prepare("SELECT * FROM shows WHERE id=?").get(id);
    const ready = s.status === "bookable";
    const alert = !baseline && ready && (!old || old.armed);
    const armed = ready
      ? 0
      : s.status === "unavailable"
        ? 1
        : (old?.armed ?? 1);
    const rev = (old?.revision ?? 0) + Number(alert);
    db.prepare("INSERT OR REPLACE INTO shows VALUES(?,?,?,?,?,?,?,?,1)").run(
      id,
      k,
      JSON.stringify(s),
      old?.first ?? now,
      now,
      old?.notified ?? null,
      armed,
      rev,
    );
    if (alert)
      db.prepare("INSERT INTO outbox(id,show,created,due) VALUES(?,?,?,?)").run(
        id + ":" + rev,
        id,
        now,
        now,
      );
  }
  db.prepare(
    "UPDATE outbox SET receipt='cancelled' WHERE receipt IS NULL AND show IN (SELECT id FROM shows WHERE k=? AND (present=0 OR json_extract(data,'$.status')='unavailable'))",
  ).run(k);
  db.prepare("INSERT OR REPLACE INTO checks VALUES(?,?)").run(k, now);
}
export const delay = (n, base) =>
  Math.min(3600000, base * 2 ** Math.min(n, 12) * (1 + Math.random() / 3));
export async function send(c, s, created) {
  const headers = {
    Priority: c.NTFY_PRIORITY,
    Tags: "movie_ticket,popcorn",
    Title: s
      ? s.movie + " - " + s.cinema + " - new show available"
      : "TEST - BookMyShow monitor",
  };
  if (c.NTFY_TOKEN) headers.Authorization = "Bearer " + c.NTFY_TOKEN;
  if (s) headers.Click = s.url;
  const body = s
    ? "🎬 NEW SHOW AVAILABLE\n" +
      Object.entries({
        Movie: s.movie,
        Cinema: s.cinema,
        Date: s.date,
        Time: s.time + " IST",
        Language: s.language,
        Format: s.format,
        Screen: s.screen,
        Price: s.price,
        Status: "Booking available",
        Detected:
          new Date(created).toLocaleString("en-IN", {
            timeZone: "Asia/Kolkata",
          }) + " IST",
      })
        .map(([k, v]) => k + ": " + (v || "Unknown"))
        .join("\n") +
      "\nTap to book on BookMyShow."
    : "TEST only. No ticket availability implied.";
  const ack = JSON.parse(
    await request(
      c.NTFY_URL + "/" + c.NTFY_TOPIC,
      { method: "POST", headers, body },
      c.timeout,
    ),
  );
  requireValid(
    ack.event === "message" && ack.topic === c.NTFY_TOPIC && ack.id,
    "Missing ntfy receipt",
  );
  return ack.id;
}
export async function deliver(db, c, now = Date.now(), since = 0) {
  if (c.NTFY_ENABLED !== "true") return;
  const rows = db
    .prepare(
      "SELECT o.*,s.data FROM outbox o JOIN shows s ON o.show=s.id WHERE receipt IS NULL AND due<=? AND present AND verified>=? AND json_extract(data,'$.status')='bookable'",
    )
    .all(now, Math.max(since, now - 2 * c.interval));
  for (const row of rows) {
    const s = JSON.parse(row.data);
    if (s.starts <= Date.now()) continue;
    let receipt;
    try {
      receipt = await send(c, s, row.created);
    } catch (e) {
      db.prepare("UPDATE outbox SET due=?,attempts=attempts+1 WHERE id=?").run(
        Date.now() + Math.max(e.delay || 0, delay(row.attempts, c.base)),
        row.id,
      );
      console.error(
        JSON.stringify({ error: "ntfy delivery failed", status: e.status }),
      );
      break;
    }
    transaction(db, () => {
      db.prepare(
        "UPDATE outbox SET receipt=?,attempts=attempts+1 WHERE id=?",
      ).run(receipt, row.id);
      db.prepare("UPDATE shows SET notified=? WHERE id=?").run(
        Date.now(),
        row.show,
      );
    });
  }
}
