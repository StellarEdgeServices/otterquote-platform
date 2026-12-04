// gh-3896 (REVIEW 7393120625 F1): parse-loss-sheet writes NULL for a parsed deductible outside (0, 25000]. Needs --allow-read=supabase/functions,supabase/migrations_drafts (as CI grants).
// NEGATIVE CONTROL: on main there is no deductible-range.ts and index.ts writes parsed.summary?.deductible unchanged, so the import and the wiring test fail there.
import { assert, assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import { MAX_DEDUCTIBLE_USD, sanitizeParsedDeductible } from "./deductible-range.ts";

Deno.test("gh3896 parse: cap equals the SQL constant and the CHECK (25000)", async () => {
  assertEquals(MAX_DEDUCTIBLE_USD, 25000);
  const sql = await Deno.readTextFile(new URL("../../migrations_drafts/gh3896_claims_deductible_amount_rpc_guard.sql", import.meta.url));
  const m = /c_max_deductible CONSTANT numeric := (\d+);/.exec(sql);
  assert(m);
  assertEquals(Number(m![1]), MAX_DEDUCTIBLE_USD);
});

Deno.test("gh3896 parse: in-range values pass through, rounded to cents", () => {
  for (const [raw, want] of [[2500, 2500], [0.01, 0.01], [25000, 25000], [1234.5, 1234.5], ["1000", 1000], [1000.004, 1000], [24999.999, 25000]] as const) {
    const r = sanitizeParsedDeductible(raw);
    assertEquals(r.value, want, String(raw));
    assertEquals(r.warning, null, String(raw));
  }
});

Deno.test("gh3896 parse: absent stays NULL with no warning (unchanged behaviour)", () => {
  for (const raw of [null, undefined, ""]) assertEquals(sanitizeParsedDeductible(raw), { value: null, warning: null });
});

Deno.test("gh3896 parse: zero, negative, rounds-to-zero, above the cap, non-numeric: NULL plus a reason", () => {
  for (const raw of [0, -1, -0.5, 0.004, 25000.01, 25000.006, 250000, 99999999.99, "abc", "$1,000", NaN, Infinity, -Infinity, {}, [], true]) {
    const r = sanitizeParsedDeductible(raw);
    assertEquals(r.value, null, String(raw));
    assert(r.warning && r.warning.includes("wrote NULL"), String(raw));
  }
});

Deno.test("gh3896 parse: index.ts routes the parsed deductible through the sanitizer and logs the warning with the existing console.warn", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assert(src.includes('import { sanitizeParsedDeductible } from "./deductible-range.ts"'));
  assert(src.includes("sanitizeParsedDeductible(parsed.summary?.deductible ?? null)"));
  assert(src.includes("const deductibleAmount = parsedDeductible.value;"));
  assert(src.includes("if (parsedDeductible.warning) console.warn("));
  assert(!src.includes("const deductibleAmount = parsed.summary?.deductible"), "the unbounded write is gone");
  assert(src.includes("deductible_amount: deductibleAmount,"), "the update still writes the column, from the sanitized value");
});
