-- STATUS (gh-1438, as of 2026-12-02T18:29:10Z): NOT APPLIED
-- FILE ROLE: forward file of set gh3896_claims_money_columns_guard (the STATUS is the set's; it describes the forward migration)
-- EVIDENCE: issue #3896 (TRIAGE: ADMIT, production SELECT re-verified 2026-12-02: anon and authenticated hold UPDATE on all four columns and no claims trigger mentions them); Ben's ruling on exec thread #3929 (comment 7354311921): one guard, built like #2710 (PR #3892), protective only (R-134); proof in supabase/tests/gh3896_claims_money_columns_guard_proof.sql (UNEXECUTED, static only: no psql on the authoring host)
-- REPO COPY: none in supabase/migrations/ yet
-- DO NOT RUN FROM THIS DIRECTORY -- see supabase/migrations_drafts/README.md
--
-- gh-3896 (MONEY PATH): a claim owner cannot write claims.deductible_stripe_id, claims.signed_contract_price,
-- claims.live_charge_authorized_at or claims.live_charge_authorized_by.
-- Tier: 3B (new trigger on a money-path table). Protective only (R-134): it only removes capability from client
-- roles. NOT APPLIED by the authoring session or by CI. R-097 notice applies. R177-NEEDED.
-- Rollback: supabase/migrations_rollbacks/gh3896_claims_money_columns_guard_rollback.sql
-- Pre-flight: supabase/migrations_rollbacks/gh3896_claims_money_columns_guard_pre-flight.md
--
-- HELD, NOT IN THIS FILE: claims.deductible_amount. Issue #3896 names five columns; this file guards four. deductible_amount
-- has a legitimate client-role writer, dashboard.html saveDeferredDeductible() (gh-3136: the authenticated owner saves a
-- deductible the parser could not read), so a guard on it would break that save. It stays UNGUARDED here, pending Ben's
-- ruling (question posted on exec thread #3929; the recommendation there is an owner-only bounded RPC for the dashboard save).
-- Until then create-payment-intent still reads deductible_amount * 100 as the deductible charge amount.
--
-- Why. The policy "Users can update own claims" has no column restriction and authenticated and anon hold UPDATE on every
-- column. The platform trusts these four downstream: signed_contract_price is what the price-verify halt compares,
-- live_charge_authorized_at/_by is the human authorisation the live-charge guard reads (create-payment-intent,
-- docusign-webhook, process-dunning, process-hover-rebate, switch-contractor), deductible_stripe_id is the deductible charge id.
-- Writers today (repo grep, no client writer): signed_contract_price by docusign-webhook price-verify and
-- admin-reissue-contract (service-role Edge Functions); live_charge_authorized_at/_by out of band by a human (SQL, owner-level)
-- plus the one-time v117 backfill; deductible_stripe_id has no writer in the repo.
--
-- Change. One new SECURITY INVOKER trigger function, claims_guard_money_columns(), and one trigger, claims_guard_money_columns,
-- BEFORE INSERT OR UPDATE OF deductible_stripe_id, signed_contract_price, live_charge_authorized_at, live_charge_authorized_by
-- ON public.claims. For client callers (current_user is anon or authenticated, the JWT role is not service_role, the caller
-- is not an admin): an INSERT with any of the four non-NULL is refused 42501; an UPDATE that changes any of the four (either
-- direction, including clearing) is refused 42501. A value re-sent unchanged is not a change. service_role (every Edge
-- Function), admins and owner-level sessions are untouched. SECURITY INVOKER on purpose: current_user must be the caller.
--
-- ORDER. Separate trigger and function from gh2710_claims_fee_stripe_columns_guard (PR #3892), gh2491, gh2626, gh2519, gh2564;
-- different names, no shared object, so it applies before or after any of them and its rollback drops only its own two objects.
--
-- Not changed: any existing trigger or guard function, any policy, any grant, any data.
-- Idempotent: CREATE OR REPLACE FUNCTION; DROP TRIGGER IF EXISTS before CREATE TRIGGER. No GRANT or REVOKE.

BEGIN;

CREATE OR REPLACE FUNCTION public.claims_guard_money_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $guard$
BEGIN
  IF current_user IN ('anon', 'authenticated')
     AND COALESCE(auth.role(), '') <> 'service_role'
     AND NOT COALESCE(public.is_admin_email(), false) THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.deductible_stripe_id IS NOT NULL OR NEW.signed_contract_price IS NOT NULL
         OR NEW.live_charge_authorized_at IS NOT NULL OR NEW.live_charge_authorized_by IS NOT NULL THEN
        RAISE EXCEPTION 'claims: deductible_stripe_id, signed_contract_price, live_charge_authorized_at and live_charge_authorized_by can only be set by service_role or an admin (gh-3896)'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.deductible_stripe_id IS DISTINCT FROM OLD.deductible_stripe_id
       OR NEW.signed_contract_price IS DISTINCT FROM OLD.signed_contract_price
       OR NEW.live_charge_authorized_at IS DISTINCT FROM OLD.live_charge_authorized_at
       OR NEW.live_charge_authorized_by IS DISTINCT FROM OLD.live_charge_authorized_by THEN
      RAISE EXCEPTION 'claims: deductible_stripe_id, signed_contract_price, live_charge_authorized_at and live_charge_authorized_by can only be changed by service_role or an admin (gh-3896)'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$guard$;

COMMENT ON FUNCTION public.claims_guard_money_columns() IS
  'gh-3896: BEFORE INSERT OR UPDATE OF deductible_stripe_id, signed_contract_price, live_charge_authorized_at, live_charge_authorized_by guard on public.claims. Client roles (anon, authenticated) that are not admins cannot create a claim with any of them set and cannot change any on UPDATE (42501); an unchanged value is not a change. service_role, admins and owner-level sessions are untouched. deductible_amount is deliberately not covered (held pending a ruling).';

DROP TRIGGER IF EXISTS claims_guard_money_columns ON public.claims;
CREATE TRIGGER claims_guard_money_columns
  BEFORE INSERT OR UPDATE OF deductible_stripe_id, signed_contract_price, live_charge_authorized_at, live_charge_authorized_by ON public.claims
  FOR EACH ROW EXECUTE FUNCTION public.claims_guard_money_columns();

COMMIT;
