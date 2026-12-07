// gh-3896 (REVIEW 7393120625 finding F1, defence in depth): the deductible_escrow charge amount is read from claims.deductible_amount. Whatever the column holds,
// a charge above the owner's ceiling ($25,000, "$25,000 (Recommended)", ask issue #3959 comment 7391579333 = 2,500,000 cents) or at or below zero is refused
// BEFORE any Stripe call. Pure; no Deno API, no network. MAX_DEDUCTIBLE_CENTS must equal 100 x c_max_deductible in
// supabase/migrations_drafts/gh3896_claims_deductible_amount_rpc_guard.sql (deductible-bound.test.ts checks).
export const MAX_DEDUCTIBLE_CENTS = 2_500_000;
export const DEDUCTIBLE_OUT_OF_RANGE_CODE = "DEDUCTIBLE_AMOUNT_OUT_OF_RANGE";
export const DEDUCTIBLE_OUT_OF_RANGE_STATUS = 400;

export type DeductibleCentsVerdict = { ok: true } | { ok: false; code: string; error: string };

export function checkDeductibleCents(amountCents: number): DeductibleCentsVerdict {
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return { ok: false, code: DEDUCTIBLE_OUT_OF_RANGE_CODE, error: "Invalid deductible_amount on claim" }; // the existing message, now with a code
  }
  if (amountCents > MAX_DEDUCTIBLE_CENTS) {
    return { ok: false, code: DEDUCTIBLE_OUT_OF_RANGE_CODE, error: `deductible_amount on claim is above the ${MAX_DEDUCTIBLE_CENTS / 100} maximum; no charge was created` };
  }
  return { ok: true };
}
