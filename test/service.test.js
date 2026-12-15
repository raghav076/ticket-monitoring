import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { parseEnv } from "node:util";
import { open, observe, transaction, deliver } from "../src/store.js";
import { parse, discover, request } from "../src/listings.js";
import { localDate } from "../src/lib.js";
// Synthetic listing. No live session IDs or purchases.
const date = "2099-12-18",
  event = discover("/movies/hyderabad/avengers-doomsday/ET00000001", 0)[0];
function fixture(word = "Available") {
  const st = {
    additionalData: {
      sessionId: "1",
      showTimeCode: "1915",
      showDateCode: "20991218",
    },
    cta: { type: "showTimeRedirect" },
    customGestureCTA: {
      additionalData: {
        bottomSheetData: {
          widgets: [
            {
              variableData: {
                seatType: "A",
                seatCost: 450,
                seatAvalibility: word,
              },
            },
          ],
        },
      },
    },
  };
  return {
    data: {
      additionalData: { dateCode: "20991218", eventCode: event.eventCode },
      header: { title: { text: "Avengers: Doomsday" } },
      showtimeWidgets: [
        {
          type: "venue-card",
          additionalData: {
            venueName: "ALLU Cinemas: Kokapet",
            venueCode: "TEST",
          },
          showtimesSections: [{ showtimes: [st] }],
        },
      ],
    },
  };
}
const show = (word) => parse(fixture(word), event, date)[0][0];
const count = (db) => db.prepare("SELECT count(*) AS n FROM outbox").get().n;
const path = () => mkdtempSync(tmpdir() + "/monitor-") + "/test.db";
const tick = (db, ...rows) =>
  transaction(db, () => observe(db, "k", rows, Date.now()));
test("silent baseline, duplicates, price, disappearance and restart", () => {
  const file = path(),
    db = open(file),
    s = show();
  tick(db, s, s);
  tick(db);
  tick(db, { ...s, price: "new" });
  db.close();
  const again = open(file);
  tick(again, s);
  assert.equal(count(again), 0);
  tick(
    again,
    s,
    { ...s, sid: "2", screen: "B" },
    { ...s, sid: "3", time: "21:00" },
  );
  assert.equal(count(again), 2);
});
for (const word of ["Sold Out", "Unknown"])
  test(word + " then verified once", () => {
    const db = open(":memory:");
    tick(db, show(word));
    tick(db, show());
    tick(db, show());
    assert.equal(count(db), 1);
  });
test("rollback on conflicting data", () => {
  const db = open(":memory:");
  tick(db, show());
  assert.throws(() => tick(db, show("Sold Out"), show()));
  tick(db, show());
  assert.equal(count(db), 0);
});
test("date, incomplete and malformed payloads", () => {
  assert.throws(() => parse(fixture(), event, "2099-12-19"));
  for (const data of [null, {}, { ...fixture().data, showtimeWidgets: [] }])
    assert.throws(() => parse({ data }, event, date));
  assert.throws(() => discover("", 1));
});
for (const [status, body, headers] of [
  [403, ""],
  [429, ""],
  [302, ""],
  [200, "CAPTCHA"],
  [200, "Access denied"],
  [200, "{}", { Age: "99" }],
  [500, ""],
])
  test("reject " + status + body, async (t) => {
    t.mock.method(
      globalThis,
      "fetch",
      async () => new Response(body, { status, headers }),
    );
    await assert.rejects(request("https://example.org"));
  });
test("mock listing through persistent retry and acknowledgement", async (t) => {
  const file = path(),
    db = open(file),
    cfg = {
      NTFY_ENABLED: "true",
      NTFY_TOPIC: "mock",
      NTFY_URL: "https://ntfy.sh",
      interval: 60000,
      base: 10,
    };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, opt) => {
    if (!opt.method) return Response.json(fixture());
    calls++;
    assert.match(opt.headers.Click, /20991218/);
    return calls === 1
      ? new Response("", { status: 503 })
      : Response.json({ id: "ok", topic: "mock", event: "message" });
  });
  tick(db);
  tick(db, ...parse(JSON.parse(await request("mock")), event, date)[0]);
  await deliver(db, cfg);
  db.close();
  const again = open(file);
  await deliver(again, cfg, Date.now() + 100);
  await deliver(again, cfg, Date.now() + 200);
  assert.equal(calls, 2);
  assert.equal(again.prepare("select receipt from outbox").get().receipt, "ok");
});
test("IST midnight and expired service makes no checks", () => {
  assert.equal(localDate(new Date("2026-12-25T18:30Z"), 330), "2026-12-26");
  const file = path();
  const env = {
    ...parseEnv(readFileSync(".env.example", "utf8")),
    DATABASE_PATH: file,
    NTFY_TOPIC: "mock",
    START_DATE: "2000-12-17",
    END_DATE: "2000-12-25",
  };
  spawnSync(process.execPath, ["src/service.js"], { env, timeout: 1100 });
  const db = open(file);
  assert.equal(
    db.prepare("select v from meta where k='state'").get().v,
    "expired",
  );
  assert.equal(
    db.prepare("select count(*) n from checks where verified is null").get().n,
    36,
  );
});
test("mocked service discovers two films, checks both venues and persists a silent baseline", () => {
  const file = path();
  const env = {
    ...parseEnv(readFileSync(".env.example", "utf8")),
    DATABASE_PATH: file,
    NTFY_TOPIC: "mock",
    START_DATE: date,
    END_DATE: date,
    REQUEST_GAP_MS: "500",
  };
  const data = fixture();
  const other = structuredClone(data.data.showtimeWidgets[0]);
  other.additionalData = {
    venueName: "AMB Cinemas, Gachibowli",
    venueCode: "AMB1",
  };
  data.data.showtimeWidgets.push(other);
  const mock = `globalThis.fetch=async(url,options)=>{
if(options.method)throw Error("Unexpected notification")
if(url.includes('explore'))return new Response('/movies/hyderabad/avengers-doomsday/ET00000001 /movies/hyderabad/dune-part-three/ET00000002')
const payload=${JSON.stringify(data)}
if(url.includes("ET00000002")){
payload.data.header.title.text="Dune: Part Three"
payload.data.additionalData.eventCode="ET00000002"
}
return Response.json(payload)
}
await import('./src/service.js')`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", mock], {
    env,
    timeout: 3200,
  });
  const db = open(file);
  assert.equal(
    db.prepare("select count(*) n from checks where verified is not null").get()
      .n,
    4,
    String(run.stdout) + String(run.stderr),
  );
  assert.equal(db.prepare("select count(*) n from shows").get().n, 4);
  assert.equal(count(db), 0);
});
