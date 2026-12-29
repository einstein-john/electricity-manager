import test from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.js";
import { translator } from "../src/i18n.js";
import { daysLeftText, usualDay, warningLevel } from "../src/report.js";
import { derive, period } from "../dashboard/lib/derive.js";

const OPEN = { vars: { SIGNUP: "open" } };
const run = (name, opts, fn) => test(name, async () => { const w = await start(opts); try { await fn(w); } finally { await w.stop(); } });
const TZ = "Europe/Athens", H = 3600e3, DAY = 24 * H;

test("the usual day is the one the app shows", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let compared = 0;
  for (let k = 0; k < 600; k++) {
    const end = Date.parse("2027-02-10T00:00:00Z") + Math.floor(rnd() * 24) * H;
    const readings = [], chargeAt = [];
    let b = 300 * rnd() + 20;
    for (let t = end - Math.ceil(rnd() * 9 * 8) * 3 * H; t <= end; t += 3 * H) {
      if (rnd() < 0.05) t += Math.floor(DAY * rnd());
      if (t > end) break;
      const x = rnd();
      if (new Date(t).getUTCHours() < 3) b -= x < 0.7 ? 30 * rnd() : x < 0.85 ? -20 * rnd() : 0;
      else if (x < 0.02) b += 300;
      else if (x < 0.03) { b -= 100; chargeAt.push(t); }
      b = Math.round(b * 100) / 100;
      readings.push({ t, b });
    }
    if (!readings.length) continue;
    const now = readings.at(-1).t;
    const d = derive({ timezone: TZ, readings: readings.map((r) => ({ time: new Date(r.t).toISOString(), balance: r.b })) }, now, { chargeAt: chargeAt.map((t) => new Date(t).toISOString()) });
    const p = period(d, "week", now), got = usualDay(readings, TZ, chargeAt);
    if (p.bars.filter((x) => x.value !== null).length < 2 || !p.avg) assert.equal(got, null);
    else { compared++; assert.ok(Math.abs(got - p.avg) <= 0.011, `${k}: ${got} ${p.avg}`); }
  }
  assert.ok(compared > 100);
});

test("levels don't flap around a limit, and a top-up starts over", () => {
  const seen = [];
  let level = 0;
  for (const days of [6, 3.1, 2.9, 3.4, 2.8, null, 1.2, 0.9, 1.3, 0.8, 2.5, 9, 2.9]) seen.push(level = warningLevel(days, level));
  assert.deepEqual(seen, [0, 0, 3, 3, 3, 3, 3, 1, 1, 1, 3, 0, 3]);
});

test("says which day is the last one to top up", () => {
  const mon = Date.parse("2027-01-04T07:00:00Z");
  assert.deepEqual(daysLeftText(25, 2.5, mon, TZ), { title: "About 3 days of electricity left", act: "Top up by Wednesday." });
  assert.equal(daysLeftText(14, 1.4, mon, TZ).title, "About a day of electricity left");
  assert.equal(daysLeftText(14, 1.4, mon, TZ).act, "Top up tomorrow.");
  assert.deepEqual(daysLeftText(5, 0.5, mon, TZ), { title: "Less than a day of electricity left", act: "Top up today." });
  assert.match(daysLeftText(-3, 0, mon, TZ).title, /run out/);
  assert.deepEqual(daysLeftText(25, 2.5, mon, TZ, translator("tr")), { title: "Yaklaşık 3 günlük elektriğiniz kaldı", act: "En geç Çarşamba günü yükleme yapın." });
});

run("warned at three days and at one, by day, once each, and again after a top-up", OPEN, async (w) => {
  w.net.balances["00777777"] = 100;
  const s = await w.signIn("a@example.com");
  await w.call("PUT", "/app/meter", { session: s, body: { account: "00777777", mine: true } });
  await w.call("PUT", "/app/limit", { session: s, body: { limit: 0 } }); // so only days-left warnings are left
  await w.db.prepare("DELETE FROM readings").run();
  await w.db.prepare("UPDATE meters SET status = '{}'").run();
  w.net.emails.length = 0;
  const at = async (iso, balance) => { w.net.balances["00777777"] = balance; await w.db.prepare("UPDATE meters SET next_read_at = 0").run(); await w.tick(iso); return w.net.emails.length; };
  const morning = async (day, balance) => { // the 03:00 update, then 09:00 and 12:00
    const n = w.net.emails.length;
    assert.equal(await at(`2027-01-${day}T01:00:00Z`, balance), n); // asleep
    const nine = await at(`2027-01-${day}T07:00:00Z`, balance);
    assert.equal(await at(`2027-01-${day}T10:00:00Z`, balance), nine);
    return nine;
  };
  assert.equal(await morning("04", 60), 0);
  assert.equal(await morning("05", 50), 0);
  assert.equal(await morning("06", 40), 0); // one known day isn't enough to go on
  w.net.emailStatus = 500;
  await at("2027-01-07T07:00:00Z", 30);
  w.net.emailStatus = 200;
  w.net.emails.length = 0;
  await at("2027-01-07T10:00:00Z", 30); // the first try failed
  assert.deepEqual(w.net.emails.map((e) => e.subject), ["⚠️ About 3 days of electricity left"]);
  assert.match(w.net.emails[0].text, /Top up by Saturday\.[^]*lasts about 3 days/);
  assert.equal(await morning("08", 20), 1);
  assert.equal(await morning("09", 10), 2);
  assert.equal(w.net.emails[1].subject, "⚠️ Less than a day of electricity left");
  assert.equal(await at("2027-01-09T16:00:00Z", 200), 2);
  assert.equal(await morning("10", 190), 2);
  assert.equal(await morning("11", 30), 3); // the average jumped: warned again
});

run("after 35 days only the changes are kept, and they reach the app", OPEN, async (w) => {
  w.net.balances["00777777"] = 100;
  const s = await w.signIn("a@example.com");
  await w.call("PUT", "/app/meter", { session: s, body: { account: "00777777", mine: true } });
  const { id } = await w.db.prepare("SELECT id FROM meters").first();
  await w.db.prepare("DELETE FROM readings").run();
  const now = Date.now(), old = now - 38 * DAY;
  const put = (t, b) => w.db.prepare("INSERT INTO readings (meter_id, t, b) VALUES (?, ?, ?)").bind(id, t, b).run();
  for (const [i, b] of [90, 90, 90, 90, 80, 80, 80, 200, 190, 190].entries()) await put(old + i * 3 * H, b);
  await put(now - 801 * DAY, 5);
  await put(now - 3 * H, 100); await put(now - 2 * H, 100);
  await w.db.prepare("UPDATE meters SET next_read_at = 0").run();
  await w.tick(new Date(now).toISOString());
  const d = await w.call("GET", "/app/data", { session: s });
  assert.deepEqual(d.older.map(([t, b]) => [(t - old) / H, b]), [[0, 90], [9, 90], [12, 80], [18, 80], [21, 200], [24, 190], [27, 190]]);
  assert.equal(d.readings.length, 3);
});
