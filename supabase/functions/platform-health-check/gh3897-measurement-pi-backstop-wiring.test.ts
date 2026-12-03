// gh-3897 wiring test: index.ts cannot be imported (serve() at module level), so read it as TEXT (same pattern as gh1759).
// FAIL-FIRST / NEGATIVE CONTROL: on origin/main index.ts has no Phase 8.
import { assertStringIncludes } from "https://deno.land/std@0.208.0/assert/mod.ts";

const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
const mod = await Deno.readTextFile(new URL("./measurement-pi-backstop-check.ts", import.meta.url));
const start = src.indexOf("async function runMeasurementPiBackstopPhase");
const body = start === -1 ? "" : src.slice(start, src.indexOf("// MAIN HANDLER", start));

Deno.test("index.ts imports the sweep and runs Phase 8 with the existing Mailgun sender", () => {
  assertStringIncludes(src, 'from "./measurement-pi-backstop-check.ts"');
  assertStringIncludes(src, "runMeasurementPiBackstopPhase(");
  if (start === -1) throw new Error("runMeasurementPiBackstopPhase missing");
  assertStringIncludes(body, "runMeasurementPiBackstop(");
  assertStringIncludes(body, "sendMailgunAlert(");
  assertStringIncludes(src, "measurementPiBackstopDegraded");
});

Deno.test("Phase 8 reads only the existing STRIPE_SECRET_KEY; the module is GET-only on Stripe and never uses ilike/update/delete", () => {
  assertStringIncludes(body, 'Deno.env.get("STRIPE_SECRET_KEY")');
  if (/Deno\.env\.get\("STRIPE_[A-Z_]*"\)/.test(body.replace('Deno.env.get("STRIPE_SECRET_KEY")', ""))) throw new Error("no other Stripe secret may be read");
  if (mod.includes(".ilike(")) throw new Error("exact match only");
  for (const w of [".update(", ".delete(", ".upsert("]) if (mod.includes(w)) throw new Error(`read-only; found ${w}`);
  if (/method:\s*"(POST|DELETE|PUT|PATCH)"/.test(mod)) throw new Error("Stripe call must be a GET");
});
