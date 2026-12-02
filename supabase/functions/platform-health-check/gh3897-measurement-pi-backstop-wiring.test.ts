// gh-3897 wiring test: index.ts cannot be imported (serve() at module level), so read it as TEXT (same pattern as gh1759).
// FAIL-FIRST / NEGATIVE CONTROL: on origin/main index.ts has no Phase 8.
import { assertStringIncludes } from "https://deno.land/std@0.208.0/assert/mod.ts";

const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
const start = src.indexOf("async function runMeasurementPiBackstopPhase");
const body = start === -1 ? "" : src.slice(start, src.indexOf("// MAIN HANDLER", start));

Deno.test("index.ts imports the sweep and runs Phase 8 through the existing fireAlert", () => {
  assertStringIncludes(src, 'from "./measurement-pi-backstop-check.ts"');
  assertStringIncludes(src, "runMeasurementPiBackstopPhase(");
  if (start === -1) throw new Error("runMeasurementPiBackstopPhase missing");
  assertStringIncludes(body, "fireAlert(");
  assertStringIncludes(body, "runMeasurementPiBackstop(");
});

Deno.test("Phase 8 uses the existing STRIPE_SECRET_KEY only, reads hover_orders by PI id, dedupes on the alert log, and is read-only", () => {
  assertStringIncludes(body, 'Deno.env.get("STRIPE_SECRET_KEY")');
  if (/Deno\.env\.get\("STRIPE_[A-Z_]*"\)/.test(body.replace('Deno.env.get("STRIPE_SECRET_KEY")', ""))) throw new Error("no other Stripe secret may be read");
  assertStringIncludes(body, '.from("hover_orders")');
  assertStringIncludes(body, '.eq("homeowner_stripe_payment_intent_id"');
  assertStringIncludes(body, 'from("platform_alerts_log")');
  assertStringIncludes(body, "MEASUREMENT_PI_ALERT_TYPE");
  for (const w of [".insert(", ".update(", ".delete(", ".upsert("]) {
    if (body.includes(w)) throw new Error(`Phase 8 must be read-only; found ${w}`);
  }
  if (/method:\s*"(POST|DELETE|PUT|PATCH)"/.test(body)) throw new Error("Stripe call must be a GET");
});
