// gh-3896 -- static checks on the DRAFT claims money-column guard (needs --allow-read=supabase/migrations_drafts,supabase/migrations_rollbacks,
// as CI grants). The behavioural proof is supabase/tests/gh3896_claims_money_columns_guard_proof.sql (needs a throwaway Postgres).
// Negative control: with the forward file absent or the trigger column list shortened, these tests fail.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

const FWD = new URL("../../migrations_drafts/gh3896_claims_money_columns_guard.sql", import.meta.url);
const RB = new URL("../../migrations_rollbacks/gh3896_claims_money_columns_guard_rollback.sql", import.meta.url);
const COLS = ["deductible_stripe_id", "signed_contract_price", "live_charge_authorized_at", "live_charge_authorized_by"];
const strip = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

Deno.test("gh3896: forward draft is NOT APPLIED and names the rollback", async () => {
  const sql = await Deno.readTextFile(FWD);
  assert(/^-- STATUS \(gh-1438, as of [0-9T:Z-]+\): NOT APPLIED/.test(sql));
  assert(sql.includes("gh3896_claims_money_columns_guard_rollback.sql"));
  assert(sql.includes("HELD, NOT IN THIS FILE: claims.deductible_amount"));
});

Deno.test("gh3896: trigger covers exactly the four columns, BEFORE INSERT OR UPDATE OF, and never deductible_amount", async () => {
  const code = strip(await Deno.readTextFile(FWD));
  const m = code.match(/CREATE TRIGGER claims_guard_money_columns\s+BEFORE INSERT OR UPDATE OF ([^)]*?) ON public\.claims\s+FOR EACH ROW EXECUTE FUNCTION public\.claims_guard_money_columns\(\)/);
  assert(m, "trigger statement not found");
  assertEquals(m![1].split(",").map((s) => s.trim()).sort(), [...COLS].sort());
  assert(!/deductible_amount/.test(code.replace(/COMMENT ON FUNCTION[\s\S]*?';/, "")), "deductible_amount is held and must not be guarded here (the COMMENT may mention it)");
  for (const c of COLS) {
    assert(code.includes(`NEW.${c} IS DISTINCT FROM OLD.${c}`), `UPDATE branch must compare ${c}`);
    assert(code.includes(`NEW.${c} IS NOT NULL`), `INSERT branch must test ${c}`);
  }
});

Deno.test("gh3896: guard is SECURITY INVOKER, pinned search_path, client-only, 42501, no GRANT/REVOKE/policy/data change", async () => {
  const code = strip(await Deno.readTextFile(FWD));
  assert(!/SECURITY DEFINER/i.test(code));
  assert(code.includes("SET search_path = public, pg_temp"));
  assert(code.includes("current_user IN ('anon', 'authenticated')"));
  assert(code.includes("COALESCE(auth.role(), '') <> 'service_role'"));
  assert(code.includes("NOT COALESCE(public.is_admin_email(), false)"));
  assertEquals((code.match(/ERRCODE = '42501'/g) ?? []).length, 2);
  assert(!/\b(GRANT|REVOKE|CREATE POLICY|ALTER POLICY|DROP POLICY|INSERT INTO|DELETE FROM|ALTER TABLE)\b/.test(code));
  assert(!/\bUPDATE public\./.test(code));
});

Deno.test("gh3896: does not collide with the gh2710 objects", async () => {
  const code = strip(await Deno.readTextFile(FWD));
  assert(!code.includes("claims_guard_fee_stripe_columns"));
  const rb = strip(await Deno.readTextFile(RB));
  assert(rb.includes("DROP TRIGGER IF EXISTS claims_guard_money_columns ON public.claims;"));
  assert(rb.includes("DROP FUNCTION IF EXISTS public.claims_guard_money_columns();"));
  assert(!rb.includes("claims_guard_fee_stripe_columns"));
});
