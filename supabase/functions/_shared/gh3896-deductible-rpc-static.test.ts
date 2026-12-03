// gh-3896 -- static checks on the DRAFT deductible_amount RPC + guard (needs --allow-read=supabase/migrations_drafts,supabase/migrations_rollbacks,
// as CI grants). The behavioural proof is supabase/tests/gh3896_deductible_rpc_proof.mjs (PGlite). The page side is tests/gh3896-dashboard-deductible-rpc.mjs.
// Negative control: with the forward file absent, the cap changed, the REVOKE removed or the trigger column list changed, these tests fail.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

const FWD = new URL("../../migrations_drafts/gh3896_claims_deductible_amount_rpc_guard.sql", import.meta.url);
const RB = new URL("../../migrations_rollbacks/gh3896_claims_deductible_amount_rpc_guard_rollback.sql", import.meta.url);
const OLD = new URL("../../migrations_drafts/gh3896_claims_money_columns_guard.sql", import.meta.url);
const strip = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

Deno.test("gh3896 deductible: forward draft is NOT APPLIED, names its rollback and cites the owner's answer", async () => {
  const sql = await Deno.readTextFile(FWD);
  assert(/^-- STATUS \(gh-1438, as of [0-9T:Z-]+\): NOT APPLIED/.test(sql));
  assert(sql.includes("gh3896_claims_deductible_amount_rpc_guard_rollback.sql"));
  assert(sql.includes("7391579333") && sql.includes("$25,000 (Recommended)"));
});

Deno.test("gh3896 deductible: the cap is defined once, as 25000", async () => {
  const code = strip(await Deno.readTextFile(FWD));
  assertEquals((code.match(/c_max_deductible CONSTANT numeric := 25000;/g) ?? []).length, 1);
  assertEquals((code.match(/\b25000\b/g) ?? []).length, 2, "25000 appears in the constant and in the function COMMENT only");
  assert(code.includes("p_amount > c_max_deductible"));
});

Deno.test("gh3896 deductible: SECURITY DEFINER RPC, pinned search_path, owner check, set-once, 2 decimals, locked row, distinct SQLSTATEs", async () => {
  const code = strip(await Deno.readTextFile(FWD));
  assert(/CREATE OR REPLACE FUNCTION public\.set_claim_deductible\(p_claim_id uuid, p_amount numeric\)\s+RETURNS jsonb\s+LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path = public, pg_temp/.test(code));
  assert(code.includes("v_owner IS DISTINCT FROM v_uid") && code.includes("auth.uid()"));
  assert(code.includes("FOR UPDATE"));
  assert(code.includes("p_amount <> round(p_amount, 2)"));
  assert(code.includes("v_current IS NOT NULL") && code.includes("v_pi IS NOT NULL"));
  assert(code.includes("deductible_stripe_id"));
  for (const c of ["28000", "22004", "22023", "22003", "42501", "55000", "55006"]) assert(code.includes(`ERRCODE = '${c}'`), c);
  assert(code.includes("WHERE id = p_claim_id AND deductible_amount IS NULL"));
});

Deno.test("gh3896 deductible: EXECUTE to authenticated only (revoked from PUBLIC and anon)", async () => {
  const code = strip(await Deno.readTextFile(FWD));
  assert(code.includes("REVOKE ALL ON FUNCTION public.set_claim_deductible(uuid, numeric) FROM PUBLIC;"));
  assert(code.includes("REVOKE ALL ON FUNCTION public.set_claim_deductible(uuid, numeric) FROM anon;"));
  assert(code.includes("GRANT EXECUTE ON FUNCTION public.set_claim_deductible(uuid, numeric) TO authenticated;"));
  assertEquals((code.match(/\bGRANT\b/g) ?? []).length, 1);
});

Deno.test("gh3896 deductible: trigger guard is built like the merged guards (INVOKER, client-only, 42501) and covers exactly deductible_amount", async () => {
  const code = strip(await Deno.readTextFile(FWD));
  const gStart = code.indexOf("CREATE OR REPLACE FUNCTION public.claims_guard_deductible_amount()");
  const guard = code.slice(gStart, code.indexOf("$guard$;", gStart));
  assert(!/SECURITY DEFINER/i.test(guard));
  assert(guard.includes("SET search_path = public, pg_temp"));
  assert(guard.includes("current_user IN ('anon', 'authenticated')"));
  assert(guard.includes("COALESCE(auth.role(), '') <> 'service_role'"));
  assert(guard.includes("NOT COALESCE(public.is_admin_email(), false)"));
  assertEquals((guard.match(/ERRCODE = '42501'/g) ?? []).length, 2);
  assert(guard.includes("NEW.deductible_amount IS NOT NULL") && guard.includes("NEW.deductible_amount IS DISTINCT FROM OLD.deductible_amount"));
  assert(!/set_config|current_setting/i.test(guard), "no transaction-local setting: nothing for a client to forge");
  assert(/CREATE TRIGGER claims_guard_deductible_amount\s+BEFORE INSERT OR UPDATE OF deductible_amount ON public\.claims\s+FOR EACH ROW EXECUTE FUNCTION public\.claims_guard_deductible_amount\(\)/.test(code));
});

Deno.test("gh3896 deductible: touches no object of the merged guards; rollback drops exactly its three objects", async () => {
  const code = strip(await Deno.readTextFile(FWD));
  assert(!code.includes("claims_guard_money_columns") && !code.includes("claims_guard_fee_stripe_columns"));
  assert(!/\b(CREATE POLICY|ALTER POLICY|DROP POLICY|ALTER TABLE|DELETE FROM|INSERT INTO)\b/.test(code));
  const rb = strip(await Deno.readTextFile(RB));
  assert(rb.includes("DROP TRIGGER IF EXISTS claims_guard_deductible_amount ON public.claims;"));
  assert(rb.includes("DROP FUNCTION IF EXISTS public.claims_guard_deductible_amount();"));
  assert(rb.includes("DROP FUNCTION IF EXISTS public.set_claim_deductible(uuid, numeric);"));
  assertEquals((rb.match(/\bDROP\b/g) ?? []).length, 3);
  // the already-applied four-column draft is unchanged in meaning: it still does not cover deductible_amount
  const old = strip(await Deno.readTextFile(OLD));
  assert(!/deductible_amount/.test(old.replace(/COMMENT ON FUNCTION[\s\S]*?';/, "")));
});
