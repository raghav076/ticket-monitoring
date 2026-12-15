import {
  apiUrl,
  collectVenueCards,
  extract,
  toDateCode,
} from "./providers/bookmyshow.js";
export const movies = ["Avengers: Doomsday", "Dune: Part Three"];
export const cinemas = ["ALLU Cinemas, Kokapet", "AMB Cinemas, Gachibowli"];
const patterns = [
  /^avengers doomsday( |$)/,
  /^dune (part three|part 3|3)( |$)/,
];
const clean = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export function requireValid(ok, msg = "Incomplete listing") {
  if (!ok) throw Error(msg);
}
export function discover(html, i, override) {
  const pairs = override
    ? override.split(",")
    : [
        ...html.matchAll(
          /\/movies\/(?:hyderabad\/)?([\w-]+)\/(?:buytickets\/)?(ET\d{8})\b/g,
        ),
      ]
        .map((m) => m[1] + "/" + m[2])
        .filter((x) => patterns[i].test(clean(x)));
  const events = new Map();
  for (const pair of pairs) {
    requireValid(
      /^[a-z0-9-]+\/ET\d{8}$/.test(pair) && patterns[i].test(clean(pair)),
      "Invalid event",
    );
    const [slug, eventCode] = pair.split("/");
    events.set(eventCode, { slug, eventCode, i });
  }
  requireValid(events.size, "No verified movie links for " + movies[i]);
  return [...events.values()];
}
export const endpoint = (event, date) =>
  apiUrl({ ...event, regionCode: "HYD" }, date);
export function parse(payload, event, date, ids = []) {
  const d = payload?.data,
    a = d?.additionalData,
    code = toDateCode(date);
  requireValid(
    a?.dateCode === code &&
      a.eventCode === event.eventCode &&
      patterns[event.i].test(clean(d.header?.title?.text)),
    "Wrong date or film",
  );
  requireValid(
    !a.hasMore &&
      !d.hasMore &&
      !d.nextPage &&
      !d.error &&
      Array.isArray(d.showtimeWidgets),
  );
  const cards = collectVenueCards(d.showtimeWidgets);
  requireValid(cards.length, "No complete venue cards");
  const result = [[], []];
  for (const card of cards) {
    const { venueName, venueCode } = card.additionalData ?? {};
    requireValid(venueName && venueCode && card.showtimesSections?.length);
    const j = cinemas.findIndex(
      (name, k) =>
        clean(venueName) === clean(name) && (!ids[k] || ids[k] === venueCode),
    );
    if (j < 0) continue;
    for (const section of card.showtimesSections) {
      requireValid(section.showtimes?.length);
      for (const st of section.showtimes) {
        const ad = st.additionalData,
          t = ad?.showTimeCode;
        requireValid(
          ad?.showDateCode === code && /^([01]\d|2[0-3])[0-5]\d$/.test(t),
        );
        const one = { ...card, showtimesSections: [{ showtimes: [st] }] };
        const [s] = extract(
          { data: { showtimeWidgets: [one] } },
          { currency: "₹" },
          {},
        ).matched;
        const eventId = section.additionalData?.eventCode || event.eventCode;
        requireValid(/^ET\d{8}$/.test(eventId));
        const status =
          /sold out|housefull|unavailable/i.test(st.status || "") ||
          s.bookable === false
            ? "unavailable"
            : s.bookable &&
                st.cta?.type === "showTimeRedirect" &&
                !st.disabled &&
                ad.sessionId
              ? "bookable"
              : "unverified";
        const time = t.slice(0, 2) + ":" + t.slice(2);
        result[j].push({
          movie: movies[event.i],
          eventId,
          cinema: cinemas[j],
          venueCode,
          date,
          time,
          starts: Date.parse(date + "T" + time + ":00+05:30"),
          sid: ad.sessionId || null,
          screen: s.audi,
          format: s.format,
          price: s.tiers,
          language:
            ad.language || section.additionalData?.language || a.language || "",
          status,
          url:
            "https://in.bookmyshow.com/movies/hyderabad/" +
            event.slug +
            "/buytickets/" +
            event.eventCode +
            "/" +
            code,
        });
      }
    }
  }
  return result;
}
export async function request(url, opt = {}, timeout = 15000) {
  const res = await fetch(url, {
    ...opt,
    redirect: "manual",
    signal: AbortSignal.timeout(timeout),
  });
  if (res.status !== 200) {
    const retry = res.headers.get("retry-after");
    throw Object.assign(Error("HTTP " + res.status), {
      status: res.status,
      delay: Math.max(
        0,
        Number(retry) * 1000 || Date.parse(retry) - Date.now() || 0,
      ),
    });
  }
  if (!opt.method) {
    const h = res.headers;
    requireValid(
      !(
        Number(h.get("age")) > 0 ||
        /hit|stale/i.test(
          [h.get("x-cache"), h.get("cf-cache-status")].join(),
        ) ||
        Date.now() - Date.parse(h.get("date")) > 60000
      ),
      "Cached response",
    );
  }
  const body = await res.text();
  if (
    /captcha|access denied|just a moment|attention required|cf-chl-/i.test(body)
  )
    throw Object.assign(Error("Access restricted"), { status: 403 });
  return body;
}
