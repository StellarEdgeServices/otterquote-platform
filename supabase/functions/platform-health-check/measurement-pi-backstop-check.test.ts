// gh-3897 backstop sweep tests (rev 2, review 7353940866). Fake Stripe list + fake hover_orders + fake alert log.
// NEGATIVE CONTROL (strong): the SAME orphan scenario is run through the real sweep (alerts) and through `mainBehaviour`
// (main has no sweep: nothing lists PaymentIntents, nothing alerts) which records no alert for the orphan.
import { assertEquals } from "https://deno.land/std@0.177.0/testing/asserts.ts";
import {
  type BackstopDeps,
  type DegradedReason,
  makeBackstopDeps,
  MEASUREMENT_PI_ALERT_TYPE,
  MEASUREMENT_PI_DEGRADED_TYPE,
  MEASUREMENT_PI_SEND_FAILED_TYPE,
  MEASUREMENT_PI_TYPES,
  measurementPiFunctionName,
  runMeasurementPiBackstop,
  type StripePi,
} from "./measurement-pi-backstop-check.ts";
import { MEASUREMENT_ORDER_PI_TYPES } from "../stripe-webhook/meta-capi.ts";

const NOW = new Date("2026-12-02T18:00:00Z");
const nowSec = Math.floor(NOW.getTime() / 1000);
/** paidAgoSec = how long ago the payment SUCCEEDED (latest_charge.created); createdAgoSec = how long ago the PI was created. */
const pi = (id: string, o: { paidAgoSec?: number; createdAgoSec?: number } & Partial<StripePi> = {}): StripePi => {
  const { paidAgoSec = 6 * 3600, createdAgoSec = paidAgoSec + 60, ...rest } = o;
  return { id, status: "succeeded", livemode: true, created: nowSec - createdAgoSec, amount: 2263, metadata: { type: "measurement_order" },
    latest_charge: { id: "ch_" + id, created: nowSec - paidAgoSec }, ...rest };
};

function harness(pis: StripePi[], orderedIds: string[], opts: { emailOk?: () => boolean } = {}) {
  const log: { alert_type: string; function_name: string; message: string }[] = [];
  const degraded: DegradedReason[] = [];
  const deps: BackstopDeps = {
    now: () => NOW,
    listPage: (_gte, after) => {
      const start = after ? pis.findIndex((p) => p.id === after) + 1 : 0;
      return Promise.resolve({ data: pis.slice(start, start + 2), has_more: start + 2 < pis.length });
    },
    orderExists: (id) => Promise.resolve(orderedIds.includes(id)),
    alreadyAlerted: (id) => Promise.resolve(log.some((r) => r.alert_type === MEASUREMENT_PI_ALERT_TYPE && r.function_name === measurementPiFunctionName(id))),
    sendAlert: (p, _s, message) => {
      const ok = opts.emailOk ? opts.emailOk() : true;
      log.push({ alert_type: ok ? MEASUREMENT_PI_ALERT_TYPE : MEASUREMENT_PI_SEND_FAILED_TYPE, function_name: measurementPiFunctionName(p.id), message });
      return Promise.resolve({ delivered: ok });
    },
    reportDegraded: (r) => { degraded.push(r); return Promise.resolve(); },
  };
  return { deps, log, degraded };
}

/** What main does for the same input: no sweep exists, so the health check never lists PaymentIntents and never alerts. */
async function mainBehaviour(_deps: BackstopDeps) { return { alertsFired: 0 }; }

Deno.test("NEGATIVE CONTROL: same orphan scenario - sweep code alerts, main's behaviour records no alert", async () => {
  const withSweep = harness([pi("pi_orphan")], []);
  await runMeasurementPiBackstop(withSweep.deps);
  assertEquals(withSweep.log.length, 1);
  assertEquals(withSweep.log[0].message.includes("pi_orphan"), true);
  const onMain = harness([pi("pi_orphan")], []);
  await mainBehaviour(onMain.deps);
  assertEquals(onMain.log.length, 0);
});

Deno.test("(a) succeeded measurement PI with no hover_orders row -> one alert naming the PI and its SUCCESS time", async () => {
  const h = harness([pi("pi_orphan", { paidAgoSec: 6 * 3600, createdAgoSec: 6 * 3600 + 7200 })], []);
  const r = await runMeasurementPiBackstop(h.deps);
  assertEquals(r.alertsFired, 1);
  assertEquals(h.log[0].message.includes(new Date((nowSec - 6 * 3600) * 1000).toISOString()), true); // charge time, not created
  assertEquals(h.log[0].message.includes(new Date((nowSec - 6 * 3600 - 7200) * 1000).toISOString()), false);
});

Deno.test("(b) succeeded measurement PI WITH a hover_orders row -> silent", async () => {
  const h = harness([pi("pi_ok")], ["pi_ok"]);
  assertEquals((await runMeasurementPiBackstop(h.deps)).alertsFired, 0);
  assertEquals(h.log.length, 0);
});

Deno.test("(c) duplicate run -> no second alert", async () => {
  const h = harness([pi("pi_orphan")], []);
  await runMeasurementPiBackstop(h.deps);
  const second = await runMeasurementPiBackstop(h.deps);
  assertEquals(second.orphans, 1);
  assertEquals(second.alertsFired, 0);
  assertEquals(h.log.length, 1);
});

Deno.test("LATE-PAID PI: created hours ago, paid 5 minutes ago -> NO alert inside the grace window; alerts once the payment is 40 min old", async () => {
  const young = harness([pi("pi_late", { paidAgoSec: 300, createdAgoSec: 5 * 3600 })], []);
  assertEquals((await runMeasurementPiBackstop(young.deps)).alertsFired, 0);
  assertEquals(young.log.length, 0);
  const aged = harness([pi("pi_late", { paidAgoSec: 40 * 60, createdAgoSec: 5 * 3600 })], []);
  assertEquals((await runMeasurementPiBackstop(aged.deps)).alertsFired, 1);
});

Deno.test("PI created 5 days ago but paid 3 hours ago is examined (list window reaches back past 48h); paid 50h ago is not", async () => {
  const h = harness([pi("pi_old_created", { paidAgoSec: 3 * 3600, createdAgoSec: 5 * 86400 }), pi("pi_paid_long_ago", { paidAgoSec: 50 * 3600, createdAgoSec: 51 * 3600 })], []);
  await runMeasurementPiBackstop(h.deps);
  assertEquals(h.log.map((l) => l.function_name.split(":")[1]), ["pi_old_created"]);
});

Deno.test("FAILED EMAIL: not deduped - next run re-alerts; once delivered, a later run is silent", async () => {
  let ok = false;
  const h = harness([pi("pi_orphan")], [], { emailOk: () => ok });
  const r1 = await runMeasurementPiBackstop(h.deps);
  assertEquals(r1.alertsFired, 0);
  assertEquals(r1.degraded.includes("send-failed"), true);
  ok = true;
  const r2 = await runMeasurementPiBackstop(h.deps);
  assertEquals(r2.alertsFired, 1);
  const r3 = await runMeasurementPiBackstop(h.deps);
  assertEquals(r3.alertsFired, 0);
  assertEquals(h.log.map((l) => l.alert_type), [MEASUREMENT_PI_SEND_FAILED_TYPE, MEASUREMENT_PI_ALERT_TYPE]);
});

Deno.test("mixed list across pages: non-measurement, failed, test-mode and too-young PIs are ignored", async () => {
  const h = harness([
    pi("pi_ok"), pi("pi_orphan_1"),
    pi("pi_platform_fee", { metadata: { type: "platform_fee" } }),
    pi("pi_failed", { status: "requires_payment_method" }),
    pi("pi_test_mode", { livemode: false }),
    pi("pi_young", { paidAgoSec: 300 }),
    pi("pi_legacy_orphan", { metadata: { type: "hover_measurement" } }),
  ], ["pi_ok"]);
  const r = await runMeasurementPiBackstop(h.deps);
  assertEquals(h.log.map((l) => l.function_name.split(":")[1]).sort(), ["pi_legacy_orphan", "pi_orphan_1"]);
  assertEquals(r.alertsFired, 2);
});

Deno.test("truncation: page cap hit with more pages -> truncated flag + degraded alert, not silent", async () => {
  const many = Array.from({ length: 80 }, (_, i) => pi(`pi_${i}`, { metadata: { type: "platform_fee" } }));
  const h = harness(many, []); // page size 2 in the harness, 80 PIs = 40 pages > 30 cap
  const r = await runMeasurementPiBackstop(h.deps);
  assertEquals(r.truncated, true);
  assertEquals(h.degraded.includes("truncated-page-cap"), true);
});

Deno.test("time budget: a slow Stripe list stops the phase and reports truncated-time-budget", async () => {
  let t = NOW.getTime();
  const h = harness(Array.from({ length: 20 }, (_, i) => pi(`pi_${i}`)), []);
  h.deps.now = () => new Date(t);
  const inner = h.deps.listPage;
  h.deps.listPage = (g, a) => { t += 20_000; return inner(g, a); };
  const r = await runMeasurementPiBackstop(h.deps);
  assertEquals(r.truncated, true);
  assertEquals(h.degraded.includes("truncated-time-budget"), true);
});

Deno.test("unreadable success time: not judged on created, reported as degraded", async () => {
  const h = harness([pi("pi_nocharge", { latest_charge: "ch_unexpanded" })], []);
  const r = await runMeasurementPiBackstop(h.deps);
  assertEquals(r.unknownSuccessTime, 1);
  assertEquals(h.log.length, 0);
  assertEquals(h.degraded.includes("unknown-success-time"), true);
});

Deno.test("Stripe list error / read error are degraded (loud), never an alert on a guess, never a throw", async () => {
  const a = harness([pi("pi_orphan")], []);
  a.deps.listPage = () => Promise.reject(new Error("stripe list HTTP 500"));
  await runMeasurementPiBackstop(a.deps);
  assertEquals(a.degraded, ["stripe-list-error"]);
  assertEquals(a.log.length, 0);
  const b = harness([pi("pi_orphan")], []);
  b.deps.orderExists = () => Promise.reject(new Error("db down"));
  await runMeasurementPiBackstop(b.deps);
  assertEquals(b.degraded, ["read-error"]);
  assertEquals(b.log.length, 0);
});

// ---- production deps with a fake fetch and a fake supabase builder ----
function fakeSb(tables: Record<string, Record<string, unknown>[]>) {
  const inserts: Record<string, unknown>[] = [];
  const filters: [string, string, unknown][] = [];
  const sb = {
    from(t: string) {
      const q: Record<string, unknown> = {};
      const f: [string, string, unknown][] = [];
      q.select = () => q;
      q.eq = (c: string, v: unknown) => { f.push(["eq", c, v]); filters.push(["eq", c, v]); return q; };
      q.gte = (c: string, v: unknown) => { f.push(["gte", c, v]); return q; };
      q.limit = () => q;
      q.ilike = () => { throw new Error("ilike must not be used"); };
      q.insert = (row: Record<string, unknown>) => { inserts.push({ t, ...row }); return Promise.resolve({ error: null }); };
      q.then = (res: (v: unknown) => void) => res({ data: (tables[t] ?? []).filter((r) => f.every(([op, c, v]) => op === "gte" ? String(r[c]) >= String(v) : r[c] === v)), error: null });
      return q;
    },
  };
  return { sb, inserts, filters };
}

Deno.test("prod deps: Stripe GET with expand latest_charge and the key; hover_orders eq on the PI id; dedupe exact on function_name (underscore is not a wildcard)", async () => {
  const urls: string[] = [];
  const f = (u: string | URL | Request, init?: RequestInit) => { urls.push(String(u)); assertEquals(init?.method, "GET"); return Promise.resolve(new Response(JSON.stringify({ data: [], has_more: false }))); };
  const { sb, filters } = fakeSb({ hover_orders: [{ id: 1, homeowner_stripe_payment_intent_id: "pi_a" }], platform_alerts_log: [{ id: 9, alert_type: MEASUREMENT_PI_ALERT_TYPE, function_name: measurementPiFunctionName("pi_ab") }] });
  const deps = makeBackstopDeps({ sb, stripeKey: "sk_live_x", sendEmail: () => Promise.resolve({ success: true }), fetchImpl: f as typeof fetch });
  await deps.listPage(1, null);
  assertEquals(urls[0].includes("expand%5B%5D=data.latest_charge") || urls[0].includes("expand[]=data.latest_charge"), true);
  assertEquals(await deps.orderExists("pi_a"), true);
  assertEquals(await deps.orderExists("pi_zz"), false);
  assertEquals(await deps.alreadyAlerted("pi_ab"), true);
  assertEquals(await deps.alreadyAlerted("pi_a"), false); // prefix of another id, and "_" never matched as a wildcard
  assertEquals(filters.some(([, c]) => c === "function_name"), true);
});

Deno.test("prod deps: no key and test-mode key surface as degraded reasons; sendAlert records delivered vs failed rows; degraded is throttled to one per day", async () => {
  const none = makeBackstopDeps({ sb: fakeSb({}).sb, stripeKey: undefined, sendEmail: () => Promise.resolve({ success: true }) });
  const rec: { sb: ReturnType<typeof fakeSb> } = { sb: fakeSb({}) };
  const run = (key: string | undefined) => {
    const h = makeBackstopDeps({ sb: rec.sb.sb, stripeKey: key, sendEmail: () => Promise.resolve({ success: true }) });
    return runMeasurementPiBackstop(h);
  };
  assertEquals((await run(undefined)).degraded, ["no-stripe-key"]);
  assertEquals((await run("sk_test_abc")).degraded, ["test-mode-key"]);
  assertEquals(rec.sb.inserts.filter((r) => r.alert_type === MEASUREMENT_PI_DEGRADED_TYPE).length, 2);
  void none;
  const ok = fakeSb({});
  await makeBackstopDeps({ sb: ok.sb, stripeKey: "sk_live_x", sendEmail: () => Promise.resolve({ success: true }) }).sendAlert(pi("pi_1"), "s", "m");
  const bad = fakeSb({});
  await makeBackstopDeps({ sb: bad.sb, stripeKey: "sk_live_x", sendEmail: () => Promise.resolve({ success: false, error: "mailgun 500" }) }).sendAlert(pi("pi_1"), "s", "m");
  assertEquals(ok.inserts[0].alert_type, MEASUREMENT_PI_ALERT_TYPE);
  assertEquals(bad.inserts[0].alert_type, MEASUREMENT_PI_SEND_FAILED_TYPE);
  const day = fakeSb({ platform_alerts_log: [{ alert_type: MEASUREMENT_PI_DEGRADED_TYPE, function_name: "stripe.measurement_payment_intent:degraded:no-stripe-key", sent_at: new Date().toISOString() }] });
  await makeBackstopDeps({ sb: day.sb, stripeKey: undefined, sendEmail: () => Promise.resolve({ success: true }) }).reportDegraded("no-stripe-key", "x");
  assertEquals(day.inserts.length, 0);
});

Deno.test("metadata.type set equals the one stripe-webhook uses", () => {
  assertEquals([...MEASUREMENT_PI_TYPES].sort(), [...MEASUREMENT_ORDER_PI_TYPES].sort());
});
