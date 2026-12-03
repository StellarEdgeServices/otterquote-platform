// gh-3896 (REVIEW 7393120625 F1, defence in depth): a deductible_escrow charge at or below 0 or above 2,500,000 cents is refused before any Stripe call.
// Structural like guard-unconditional.test.ts, because index.ts starts a server at import. Needs --allow-read=supabase/functions,supabase/migrations_drafts.
// NEGATIVE CONTROL: on main there is no deductible-bound.ts and index.ts has no range check, so every test here fails there.
import { assert, assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import { checkDeductibleCents, DEDUCTIBLE_OUT_OF_RANGE_CODE, DEDUCTIBLE_OUT_OF_RANGE_STATUS, MAX_DEDUCTIBLE_CENTS } from "./deductible-bound.ts";

Deno.test("gh3896 cpi: the cent cap is 100 x the SQL constant (25000 dollars)", async () => {
  assertEquals(MAX_DEDUCTIBLE_CENTS, 2_500_000);
  const sql = await Deno.readTextFile(new URL("../../migrations_drafts/gh3896_claims_deductible_amount_rpc_guard.sql", import.meta.url));
  const m = /c_max_deductible CONSTANT numeric := (\d+);/.exec(sql);
  assert(m);
  assertEquals(Number(m![1]) * 100, MAX_DEDUCTIBLE_CENTS);
});

Deno.test("gh3896 cpi: in-range amounts are allowed, the boundary included", () => {
  for (const c of [1, 50, 100000, 2_500_000]) assertEquals(checkDeductibleCents(c), { ok: true }, String(c));
});

Deno.test("gh3896 cpi: above 2,500,000 cents, zero, negative and non-finite are refused with the code", () => {
  for (const c of [2_500_001, 9_999_999_999, 0, -1, -100, NaN, Infinity]) {
    const v = checkDeductibleCents(c);
    assert(!v.ok, String(c));
    if (!v.ok) { assertEquals(v.code, DEDUCTIBLE_OUT_OF_RANGE_CODE); assert(v.error.length > 0); }
  }
  assertEquals(DEDUCTIBLE_OUT_OF_RANGE_CODE, "DEDUCTIBLE_AMOUNT_OUT_OF_RANGE");
  assertEquals(DEDUCTIBLE_OUT_OF_RANGE_STATUS, 400);
});

Deno.test("gh3896 cpi: index.ts checks the range right after deriving the deductible amount and before the live-charge guard, rate limit and any Stripe call", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assert(src.includes('import { checkDeductibleCents, DEDUCTIBLE_OUT_OF_RANGE_STATUS } from "./deductible-bound.ts"'));
  const derive = src.indexOf("amount = Math.round(Number(claimRow.deductible_amount) * 100);");
  const check = src.indexOf("checkDeductibleCents(amount)");
  const guard = src.indexOf("#1760 UNCONDITIONAL LIVE-CHARGE GUARD");
  const firstStripe = src.indexOf("/payment_intents`");
  assert(derive > 0 && check > derive && guard > check && firstStripe > check, "order: derive < range check < #1760 guard < Stripe call");
  assert(src.includes("code: deductibleVerdict.code"));
  assert(src.includes("status: DEDUCTIBLE_OUT_OF_RANGE_STATUS"));
});

Deno.test("gh3896 cpi: the measurement pause (gh-3911) is still in index.ts, before the deductible check", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assert(src.includes('from "./measurement-pause.ts"'));
  assert(src.includes("measurementChargePaused"));
  assert(src.indexOf("measurementChargePaused(") < src.indexOf("checkDeductibleCents(amount)"));
});
