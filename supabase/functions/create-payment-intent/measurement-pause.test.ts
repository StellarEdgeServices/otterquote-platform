// gh-3911 ("3858 pause"): the server refusal for the static $22.63 measurement path.
// Owner answer relayed in #3929 comment 7354904969. Structural like guard-unconditional.test.ts, because index.ts starts a server at import.
//
// NEGATIVE CONTROL: tests 3 and 4 FAIL against origin/main's index.ts (no guard, no import of measurement-pause.ts) and pass here;
// the PR body pastes both runs.
import { assert, assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import {
  MEASUREMENT_CHARGE_FLAG_ENV,
  MEASUREMENT_PAUSED_CODE,
  MEASUREMENT_PAUSED_STATUS,
  measurementChargePaused,
  measurementPausedResponseBody,
} from "./measurement-pause.ts";

const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));

Deno.test("paused unless MEASUREMENT_CHARGE_ENABLED is exactly the string true (the P23 flag)", () => {
  assertEquals(MEASUREMENT_CHARGE_FLAG_ENV, "MEASUREMENT_CHARGE_ENABLED");
  const env = (v: string | undefined) => (k: string) => (k === MEASUREMENT_CHARGE_FLAG_ENV ? v : undefined);
  for (const v of [undefined, "", "false", "TRUE", "True", "1", "yes", " true", "true "]) assertEquals(measurementChargePaused(env(v)), true, `value ${JSON.stringify(v)}`);
  assertEquals(measurementChargePaused(env("true")), false); // P23's deliberate switch-on lifts the pause
});

Deno.test("the refusal carries a code and no customer wording", () => {
  const body = measurementPausedResponseBody();
  assertEquals(body.code, MEASUREMENT_PAUSED_CODE);
  assertEquals(MEASUREMENT_PAUSED_STATUS, 503);
  assertEquals(Object.keys(body).sort(), ["code", "error"]);
  assert(/^[a-z_]+$/.test(body.error));
});

Deno.test("index.ts refuses a hover_measurement PaymentIntent while paused, before the price read and any Stripe call", () => {
  const guard = source.indexOf('metadata?.type === "hover_measurement" && measurementChargePaused(');
  assert(guard > 0, "index.ts has no pause guard for hover_measurement");
  const refusal = source.indexOf("measurementPausedResponseBody()", guard);
  assert(refusal > guard, "the guard does not return the paused refusal");
  const priceRead = source.indexOf('.eq("key", "hover_measurement_price")');
  assert(priceRead > refusal, "the price read must come after the refusal");
  const firstStripe = source.indexOf("STRIPE_API_BASE}", 0);
  const firstUse = source.indexOf("fetchStripeWithTimeout(", source.indexOf("serve(async"));
  assert(firstUse > refusal, "a Stripe call precedes the refusal");
  assert(firstStripe < 0 || source.indexOf("`${STRIPE_API_BASE}", source.indexOf("serve(async")) > refusal, "a Stripe URL is built before the refusal");
});

Deno.test("index.ts imports the pause helper and gates only hover_measurement", () => {
  assert(source.includes('from "./measurement-pause.ts"'), "index.ts does not import measurement-pause.ts");
  const guardLine = source.split("\n").find((l) => l.includes("measurementChargePaused((k)")) ?? "";
  assert(guardLine.includes('"hover_measurement"'), "the guard must be scoped to hover_measurement");
  assert(!/platform_fee|deductible_escrow|measurement_upgrade/.test(guardLine), "other charge types must not be gated");
});
