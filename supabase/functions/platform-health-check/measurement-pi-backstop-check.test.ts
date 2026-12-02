// gh-3897 backstop sweep tests. Fake Stripe list + fake hover_orders + a fake alert log that applies the same
// "named in an existing alert row" dedupe the production deps use.
// NEGATIVE CONTROL: against main (no sweep: the module does not exist, or a no-op sweep) case (a) records no alert.
import { assertEquals } from "https://deno.land/std@0.177.0/testing/asserts.ts";
import {
  type BackstopDeps,
  MEASUREMENT_PI_ALERT_TYPE,
  MEASUREMENT_PI_TYPES,
  runMeasurementPiBackstop,
  type StripePi,
} from "./measurement-pi-backstop-check.ts";
import { MEASUREMENT_ORDER_PI_TYPES } from "../stripe-webhook/meta-capi.ts";

const NOW = new Date("2026-12-02T18:00:00Z");
const nowSec = Math.floor(NOW.getTime() / 1000);
const pi = (id: string, over: Partial<StripePi> = {}): StripePi => ({
  id, status: "succeeded", livemode: true, created: nowSec - 6 * 3600, amount: 2263, metadata: { type: "measurement_order" }, ...over,
});

function harness(pis: StripePi[], orderedIds: string[]) {
  const log: { alert_type: string; function_name: string; message: string }[] = [];
  const deps: BackstopDeps = {
    now: () => NOW,
    listPage: (_gte, after) => {
      const start = after ? pis.findIndex((p) => p.id === after) + 1 : 0;
      const slice = pis.slice(start, start + 2); // page size 2 exercises pagination
      return Promise.resolve({ data: slice, has_more: start + 2 < pis.length });
    },
    orderExists: (id) => Promise.resolve(orderedIds.includes(id)),
    alreadyAlerted: (id) => Promise.resolve(log.some((r) => r.alert_type === MEASUREMENT_PI_ALERT_TYPE && r.message.includes(id))),
    fire: (alert_type, function_name, _subject, message) => {
      log.push({ alert_type, function_name, message });
      return Promise.resolve({ alerted: true });
    },
  };
  return { deps, log };
}

Deno.test("(a) succeeded measurement PI with no hover_orders row -> one alert naming the PI", async () => {
  const h = harness([pi("pi_orphan")], []);
  const r = await runMeasurementPiBackstop(h.deps);
  assertEquals(r.alertsFired, 1);
  assertEquals(h.log.length, 1);
  assertEquals(h.log[0].alert_type, MEASUREMENT_PI_ALERT_TYPE);
  assertEquals(h.log[0].message.includes("pi_orphan"), true);
});

Deno.test("(b) succeeded measurement PI WITH a hover_orders row -> silent", async () => {
  const h = harness([pi("pi_ok")], ["pi_ok"]);
  const r = await runMeasurementPiBackstop(h.deps);
  assertEquals(r.alertsFired, 0);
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

Deno.test("mixed list across pages: only the orphan alerts; non-measurement, failed, test-mode and too-young PIs are ignored", async () => {
  const h = harness([
    pi("pi_ok"),
    pi("pi_orphan_1"),
    pi("pi_platform_fee", { metadata: { type: "platform_fee" } }),
    pi("pi_failed", { status: "requires_payment_method" }),
    pi("pi_test_mode", { livemode: false }),
    pi("pi_young", { created: nowSec - 5 * 60 }),
    pi("pi_legacy_orphan", { metadata: { type: "hover_measurement" } }),
  ], ["pi_ok"]);
  const r = await runMeasurementPiBackstop(h.deps);
  assertEquals(h.log.map((l) => l.function_name.split(":")[1]).sort(), ["pi_legacy_orphan", "pi_orphan_1"]);
  assertEquals(r.alertsFired, 2);
});

Deno.test("a Stripe list error soft-fails: no alert, no throw", async () => {
  const h = harness([pi("pi_orphan")], []);
  h.deps.listPage = () => Promise.reject(new Error("stripe down"));
  const r = await runMeasurementPiBackstop(h.deps);
  assertEquals(r.skipped, "stripe-list-error");
  assertEquals(h.log.length, 0);
});

Deno.test("a hover_orders read error does not alert on a guess", async () => {
  const h = harness([pi("pi_orphan")], []);
  h.deps.orderExists = () => Promise.reject(new Error("db down"));
  const r = await runMeasurementPiBackstop(h.deps);
  assertEquals(r.alertsFired, 0);
  assertEquals(h.log.length, 0);
});

Deno.test("metadata.type set equals the one stripe-webhook uses", () => {
  assertEquals([...MEASUREMENT_PI_TYPES].sort(), [...MEASUREMENT_ORDER_PI_TYPES].sort());
});
