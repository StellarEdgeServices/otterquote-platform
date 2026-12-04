/**
 * OtterQuote Edge Function: create-payment-intent
 * Creates a Stripe PaymentIntent for three use cases:
 *   - Measurement report purchases (server-side priced from platform_settings —
 *     gh-1537: the price is read live, never hardcoded here; see price-setting.ts)
 *   - Deductible escrow
 *   - Contractor platform fees (5% of job value)
 *
 * D-181 (Apr 23, 2026, ClickUp 86e117ty3): For hover_measurement charges the
 * amount is read server-side from platform_settings.hover_measurement_price.
 * Client-sent amount is ignored for that branch (Deploy Review Checklist #25 —
 * amount validated server-side). All other branches unchanged.
 *
 * Multi-payment-method support (platform_fee branch):
 *   - Default method first, then ACH, then cards
 *   - ACH charges: exact platform fee (no surcharge)
 *   - Card charges: 2.9% + $0.30 passthrough so we net the full fee
 *
 * Rate-limited via Supabase check_rate_limit() RPC.
 *
 * Environment variables:
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *   STRIPE_SECRET_KEY
 */

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.114.0";
import {
  describeGuardVerdict,
  evaluateLiveChargeGuard,
  GUARD_SELECT,
  REFUSAL_CODE,
} from "./live-charge-guard.ts";
import { PlatformSettingMissingError, resolveRequiredPriceCents } from "./price-setting.ts";
import { keyRefusalResponse, selectStripeKey } from "../_shared/stripe-key-select.ts";
import { attachVariantMetadata } from "./variant-metadata.ts";
import { buildStandardCreateForm, HOVER_MEASUREMENT_DESCRIPTION, standardIdempotencyKey } from "./standard-create-form.ts";
import {
  buildPriorUpgradeLookupQuery,
  evaluateMeasurementUpgradeGate,
  resolveContractorAlreadyPurchased,
} from "./measurement-upgrade-gate.ts";
import {
  assertCreatedIntentNotPaid,
  cancelSupersededIntents,
  checkClaimHasNotPaid,
  loadHoverOrders,
  type PaidVerdict,
  refusalFor,
  alertKindFor,
  supersededPaidVerdict,
} from "./measurement-paid-gate.ts";
import {
  makePaidAlertDbDeps,
  PAID_GATE_ALERT_SEND_TIMEOUT_MS,
  postPaidGateAlertEmail,
  raisePaidGateAlert,
} from "./measurement-paid-alert.ts";
import { detectGpcSignal, makeGpcStore, recordGpcOptOut } from "./ad-sharing-opt-out.ts";
import { AMBIGUOUS_OUTCOME_CODE, fetchStripeWithTimeout } from "./stripe-fetch.ts";
import { AmbiguousChargeOutcomeError, runOffSessionPlatformFeeCharge } from "./off-session-charge.ts";
import { checkRowsWritten, zeroRowWriteMessage } from "../_shared/zero-row-update-guard.ts";
import { platformFeeCents } from "../_shared/platform-fee.ts"; // gh-3488 / D-267
import { measurementChargePaused, measurementPausedResponseBody, MEASUREMENT_PAUSED_STATUS } from "./measurement-pause.ts"; // gh-3911
import { checkDeductibleCents, DEDUCTIBLE_OUT_OF_RANGE_STATUS } from "./deductible-bound.ts"; // gh-3896

const FUNCTION_NAME = "create-payment-intent";
const STRIPE_API_BASE = "https://api.stripe.com/v1";

// CORS tightened Apr 15, 2026 (Session 181): payment intent creation is
// high-sensitivity — origin allowlisted instead of wildcard.
const ALLOWED_ORIGINS = [
  "https://otterquote.com",
  "https://app.otterquote.com",
  "https://app-staging.otterquote.com",
  "https://jade-alpaca-b82b5e.netlify.app",
  "https://staging--jade-alpaca-b82b5e.netlify.app",
];

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") || "";
  const allowedOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type",
    "Vary": "Origin",
  };
}

/**
 * gh-3356: tell an operator about a paid-claim refusal. A claim that PAID with no hover_orders row is a customer with no report queued
 * for fulfilment ("paid_without_order"; a very recent charge may still be waiting for its order row, and the email says so); an
 * unavailable check ("check_unavailable") means a broken Stripe search or orders read blocks purchases; a replayed cancelled intent
 * ("cancelled_replay") means a homeowner is stuck at this price; a replayed fully refunded payment ("refunded_replay") is the same for that claim only. Each raises a platform_alerts_log row AND an admin email through notify-measurement-order, bounded to one per claim per
 * window (measurement-paid-alert.ts). Never throws, never carries Stripe text.
 */
async function logPaidGateRefusal(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  supabaseUrl: string,
  serviceKey: string,
  verdict: PaidVerdict,
  claimId: string,
  stage: string,
): Promise<void> {
  console.error(`[${FUNCTION_NAME}] gh-3356 refusal (${stage}): ${verdict.kind}${verdict.kind === "paid" ? ` ${verdict.reason}` : ""} claim=${claimId}`);
  // The FIRST refused request alerts (bounded per claim and kind in measurement-paid-alert.ts); there is no grace period.
  const kind = alertKindFor(verdict);
  if (!kind) return;
  await raisePaidGateAlert(
    {
      ...makePaidAlertDbDeps(supabase),
      sendAdminEmail: (body) =>
        postPaidGateAlertEmail({ fetchImpl: fetch, supabaseUrl, serviceKey, body, timeoutMs: PAID_GATE_ALERT_SEND_TIMEOUT_MS }),
      log: (m) => console.error(m),
    },
    {
      kind,
      claimId,
      paymentIntentId: verdict.kind === "paid" || verdict.kind === "cancelled_replay" || verdict.kind === "refunded_replay" ? verdict.paymentIntentId : null,
      stage: stage.replace(/[^a-z_ ]/g, " ").trim(),
      reason: verdict.kind === "unavailable" ? verdict.why : undefined,
    },
  );
}

/**
 * charge_amount = (platform_fee + 0.30) / (1 - 0.029). All in cents.
 */
function calculateCardChargeAmount(platformFeeCents: number): number {
  return Math.ceil((platformFeeCents + 30) / (1 - 0.029));
}

serve(async (req) => {
  const corsHeaders = buildCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  // Health check ping — used by platform-health-check every 15 minutes.
  try {
    const bodyPeek = await req.clone().json().catch(() => ({}));
    if (bodyPeek?.health_check === true) {
      return new Response(JSON.stringify({ status: "ok" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 200,
      });
    }
  } catch { /* no-op */ }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, supabaseKey);

  // ===== AUTH (86e1v6nnh) =====
  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  const jwtToken = authHeader.slice(7);
  const isServiceRole = jwtToken === supabaseKey;
  let callerId: string | null = null;
  if (!isServiceRole) {
    const { data: { user: caller }, error: authErr } = await supabase.auth.getUser(jwtToken);
    if (authErr || !caller) {
      return new Response(JSON.stringify({ error: "Unauthorized: invalid token" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    callerId = caller.id;
  }

  try {
    const requestBody = await req.json();
    const { amount: clientAmount, currency, description, metadata, contractor_id, off_session } = requestBody;

    // gh-3911 ("3858 pause", owner answer relayed in #3929 comment 7354904969): while the P23 measurement-charge flag is off, no homeowner
    // measurement PaymentIntent is created: refused before the price read, the GPC write and any Stripe call. Lifted only by setting
    // MEASUREMENT_CHARGE_ENABLED to exactly "true" (the same switch the P23 reconcile and hand-off use). Other charge types are untouched.
    if (metadata?.type === "hover_measurement" && measurementChargePaused((k) => Deno.env.get(k))) {
      console.warn(`[${FUNCTION_NAME}] gh-3911: hover_measurement PaymentIntent refused, measurement charge is paused`);
      return new Response(JSON.stringify(measurementPausedResponseBody()),
        { status: MEASUREMENT_PAUSED_STATUS, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // gh-2107 / D-330 half 2: honour a Global Privacy Control advertising-sharing opt-out (Sec-GPC: 1 on the request, or
    // gpc: true from the page's navigator.globalPrivacyControl) by flagging the caller's profile BEFORE any Purchase exists;
    // the Stripe webhook then skips the Meta CAPI send. Sets the flag only, never clears it; never blocks or fails the payment.
    // gh-2105 must-fix 1 (PR #2266 review 5860481443): the store is built by makeGpcStore in
    // ad-sharing-opt-out.ts (not inlined here) so its zero-row-vs-already-opted-out disambiguation
    // can be unit-tested with a fake Supabase client.
    const gpcStore = makeGpcStore(supabase);
    await recordGpcOptOut({ callerId, piType: metadata?.type, headers: req.headers, body: requestBody, store: gpcStore });
    // gh-2107 (REVIEW: FAIL 5806828503 F2 on #2134): the signal is ALSO carried on the PaymentIntent (below, via the non-keyed
    // post-create update), derived from the REQUEST ALONE and not from whether the profile write succeeded, so a failed write
    // does not fail toward sharing: the Stripe webhook skips the CAPI Purchase on either the profile flag or this metadata.
    const gpcSignalPresent = detectGpcSignal(req.headers, requestBody) !== null;

    // D-181: server-side price enforcement for hover_measurement.
    let amount: number = clientAmount;
    if (metadata?.type === "hover_measurement") {
      const { data: priceRow, error: priceErr } = await supabase
        .from("platform_settings")
        .select("value")
        .eq("key", "hover_measurement_price")
        .maybeSingle();
      // gh-1537: no defensive numeric default. The prior fallback (7900,
      // "$79") was three price changes stale against the live price at audit
      // time — a defensive default is a silent overcharge risk one deleted
      // row away. Missing/invalid setting must fail closed, never guess.
      let resolvedPrice: number;
      try {
        resolvedPrice = resolveRequiredPriceCents("hover_measurement_price", priceRow, priceErr);
      } catch (err) {
        const message = err instanceof PlatformSettingMissingError ? err.message : "platform_setting_missing: hover_measurement_price";
        console.error(`[${FUNCTION_NAME}] ${message}`, priceErr ?? "");
        try {
          await supabase.from("platform_alerts_log").insert({
            alert_type: "platform_setting_missing",
            function_name: FUNCTION_NAME,
            message,
            sent_at: new Date().toISOString(),
          });
        } catch (alertErr) {
          console.error("platform_alerts_log insert failed:", alertErr);
        }
        return new Response(JSON.stringify({ error: message }),
          { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      amount = resolvedPrice;
      console.log("[hover_measurement] Server-side price enforced:", amount, "(client sent:", clientAmount, ")");
    }

    // measurement_upgrade's amount is entirely server-derived from the SQ
    // tier gate below (never trusted from the client — same reasoning as
    // D-181's hover_measurement price), so it is not known yet at this point
    // and is exempted from this pre-authorization check rather than made to
    // pass with a meaningless placeholder.
    if (
      metadata?.type !== "measurement_upgrade" &&
      (!amount || typeof amount !== "number" || amount <= 0 || !Number.isInteger(amount))
    ) {
      return new Response(JSON.stringify({ error: "Invalid amount. Must be a positive integer (in cents)." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (!currency || typeof currency !== "string") {
      return new Response(JSON.stringify({ error: "Invalid currency. Must be a string (e.g., 'usd')." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (!metadata || !metadata.claim_id || !metadata.type) {
      return new Response(JSON.stringify({
        error: "Missing required metadata fields: claim_id and type (hover_measurement, deductible_escrow, or platform_fee).",
      }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    const validTypes = ["hover_measurement", "deductible_escrow", "platform_fee", "measurement_upgrade"];
    if (!validTypes.includes(metadata.type)) {
      return new Response(JSON.stringify({ error: `Invalid metadata.type. Must be one of: ${validTypes.join(", ")}` }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (metadata.type === "platform_fee" && off_session && !contractor_id) {
      return new Response(JSON.stringify({ error: "Missing contractor_id for off-session platform fee charge." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // ===== CALLER AUTHORIZATION + SERVER-SIDE AMOUNT DERIVATION (86e1v6nnh) =====
    if (metadata.type === "platform_fee") {
      // Only internal service-role calls may trigger contractor platform-fee charges.
      if (!isServiceRole) {
        return new Response(JSON.stringify({ error: "Forbidden: platform_fee requires service authorization" }), {
          status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      // ── #1467 GATE 2: live-charge authorization, independent of the caller ──
      // Deliberately redundant with docusign-webhook's own gate. One gate is a
      // code path; two gates is a property — and this one also covers every
      // FUTURE caller of the platform_fee branch, which the upstream gate
      // cannot. Fails CLOSED: if the claim row cannot be read, the charge is
      // refused rather than attempted. See live-charge-guard.ts.
      const { data: guardClaim } = await supabase
        .from("claims")
        .select(GUARD_SELECT)
        .eq("id", metadata.claim_id)
        .maybeSingle();
      const chargeGuard = evaluateLiveChargeGuard(guardClaim);
      if (!chargeGuard.allow) {
        const guardMessage = describeGuardVerdict(
          chargeGuard,
          metadata.claim_id,
          typeof amount === "number" ? amount : null
        );
        console.error(`[${FUNCTION_NAME}] ${guardMessage}`);
        try {
          await supabase.from("platform_alerts_log").insert({
            alert_type: "platform_fee_refused_unauthorized_test",
            function_name: FUNCTION_NAME,
            message: guardMessage,
            sent_at: new Date().toISOString(),
          });
        } catch (alertErr) {
          console.error("platform_alerts_log insert failed:", alertErr);
        }
        // 422, not 400/403: distinguishable from every existing refusal in this
        // function, so the caller's log says WHICH gate stopped the charge.
        return new Response(
          JSON.stringify({
            error: guardMessage,
            code: REFUSAL_CODE,
            reason: chargeGuard.reason,
          }),
          {
            status: 422,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      // Re-derive fee amount from DB to prevent a compromised upstream EF from fabricating the charge.
      if (off_session && contractor_id) {
        const { data: quote, error: quoteErr } = await supabase
          .from("quotes")
          .select("total_price, platform_fee_pct")
          .eq("claim_id", metadata.claim_id)
          .eq("contractor_id", contractor_id)
          .eq("status", "selected")
          .limit(1)
          .single();
        if (quoteErr || !quote) {
          return new Response(JSON.stringify({ error: "No matching quote found for platform_fee charge" }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        const { data: settings } = await supabase
          .from("platform_settings")
          .select("value")
          .eq("key", "platform_fee_percentage")
          .single();
        const feePct = quote.platform_fee_pct ?? settings?.value;
        if (feePct == null) {
          return new Response(JSON.stringify({ error: "Cannot determine platform fee percentage" }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        // gh-3488 / D-267: the one shared whole-cent definition (shown fee = charged fee).
        amount = platformFeeCents(Number(quote.total_price), Number(feePct));
        if (!Number.isFinite(amount) || amount <= 0) {
          return new Response(JSON.stringify({ error: "Computed platform fee amount is invalid" }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }
    } else if (metadata.type === "measurement_upgrade") {
      // ===== gh-1411 / D-317 cl. 4-5: contractor detailed-measurement upgrade =====
      // Contractor-initiated, so ownership is "does this contractor belong to
      // this caller," not "does this caller own the claim" (the branch below).
      if (!callerId) {
        return new Response(JSON.stringify({ error: "Forbidden: this operation requires user authentication" }), {
          status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (!contractor_id || typeof contractor_id !== "string") {
        return new Response(JSON.stringify({ error: "Missing contractor_id." }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: contractorRow, error: contractorErr } = await supabase
        .from("contractors")
        .select("id, user_id")
        .eq("id", contractor_id)
        .maybeSingle();
      if (contractorErr || !contractorRow || contractorRow.user_id !== callerId) {
        return new Response(JSON.stringify({ error: "Forbidden: caller does not own this contractor account." }), {
          status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // select('*'): per #1410 (js/measurement-shape.js), claims.measurement_shape
      // may not exist in the live schema yet, and an explicit column list
      // naming it is a 42703 error against today's schema. hover_measurements
      // (for squares) and the #1467 guard columns all ride along on '*'.
      const { data: upgradeClaimRow, error: upgradeClaimErr } = await supabase
        .from("claims")
        .select("*")
        .eq("id", metadata.claim_id)
        .maybeSingle();
      if (upgradeClaimErr) {
        console.error(`[${FUNCTION_NAME}] measurement_upgrade claim lookup failed:`, upgradeClaimErr);
      }

      const { data: basicOrderRow } = await supabase
        .from("hover_orders")
        .select("status")
        .eq("claim_id", metadata.claim_id)
        .eq("product_code", "roof_basic")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      // D-317 cl. 4 (#1411 comment 5856964558, "APPROVE TO ALL"): a claim
      // already flipped to Shape B does not wave every later contractor
      // through free -- only THIS contractor buying it a second time is
      // refused. Scoped to contractor_id, not claim-wide, unlike the
      // isFirstBuyer check on the create-measurement-order recording side
      // (which stays claim-wide -- the vendor-credit bookkeeping is a
      // one-time-per-claim entry, not a per-contractor one).
      //
      // REVIEW: FAIL 5869709815 must-fix 1: this lookup is itself a
      // money-relevant unknown -- a query ERROR must fail CLOSED (refuse),
      // never be silently read as "no prior purchase found." The query
      // itself is built from buildPriorUpgradeLookupQuery so the column
      // names / product-code constant are pinned and unit-testable; the
      // {data, error} -> decision step goes through
      // resolveContractorAlreadyPurchased for the same reason.
      const priorUpgradeLookup = buildPriorUpgradeLookupQuery({
        claimId: metadata.claim_id,
        contractorId: contractor_id,
        buyerUserId: callerId,
        // gh-3459: key null-id rows on the contractor (the claim's award), not only on the caller. upgradeClaimRow is select('*').
        awardedContractorId: typeof upgradeClaimRow?.selected_contractor_id === "string" ? upgradeClaimRow.selected_contractor_id : null,
      });
      const { data: priorUpgradeForThisContractor, error: priorUpgradeErr } = await supabase
        .from(priorUpgradeLookup.table)
        .select(priorUpgradeLookup.select)
        .eq(priorUpgradeLookup.eq[0][0], priorUpgradeLookup.eq[0][1])
        .eq(priorUpgradeLookup.eq[1][0], priorUpgradeLookup.eq[1][1])
        .or(priorUpgradeLookup.or)
        .limit(1)
        .maybeSingle();

      const purchaseCheck = resolveContractorAlreadyPurchased({
        data: priorUpgradeForThisContractor,
        error: priorUpgradeErr,
      });
      if (!purchaseCheck.ok) {
        console.error(`[${FUNCTION_NAME}] measurement_upgrade prior-purchase lookup failed (failing closed):`, priorUpgradeErr);
        return new Response(
          JSON.stringify({ error: purchaseCheck.error, code: purchaseCheck.code }),
          { status: purchaseCheck.status, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      const gate = evaluateMeasurementUpgradeGate(
        upgradeClaimRow,
        basicOrderRow?.status ?? null,
        purchaseCheck.alreadyPurchased,
      );
      if (!gate.allow) {
        if (gate.code === "TEST_CLAIM_CHARGE_REFUSED") {
          const guardMessage = describeGuardVerdict(
            evaluateLiveChargeGuard(upgradeClaimRow),
            metadata.claim_id,
            null,
          );
          console.error(`[${FUNCTION_NAME}] ${guardMessage}`);
          try {
            await supabase.from("platform_alerts_log").insert({
              alert_type: "measurement_upgrade_refused_unauthorized_test",
              function_name: FUNCTION_NAME,
              message: guardMessage,
              sent_at: new Date().toISOString(),
            });
          } catch (alertErr) {
            console.error("platform_alerts_log insert failed:", alertErr);
          }
        }
        return new Response(
          JSON.stringify({ error: gate.error, code: gate.code }),
          { status: gate.status, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      // Server-side price, from the tier gate — never trusted from the client.
      amount = gate.amountCents;
    } else {
      // hover_measurement / deductible_escrow: must be an authenticated user who owns the claim.
      if (!callerId) {
        return new Response(JSON.stringify({ error: "Forbidden: this operation requires user authentication" }), {
          status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: claimRow, error: claimErr } = await supabase
        .from("claims")
        .select("user_id, deductible_amount")
        .eq("id", metadata.claim_id)
        .single();
      if (claimErr || !claimRow || claimRow.user_id !== callerId) {
        return new Response(JSON.stringify({ error: "Forbidden: caller does not own this claim" }), {
          status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (metadata.type === "deductible_escrow") {
        if (claimRow.deductible_amount == null) {
          return new Response(JSON.stringify({ error: "Deductible amount not recorded on this claim" }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        // deductible_amount is stored in dollars (NUMERIC(10,2)); Stripe needs cents.
        amount = Math.round(Number(claimRow.deductible_amount) * 100);
        // gh-3896: refuse a deductible charge at or below 0 or above 2,500,000 cents ($25,000, owner answer #3959 comment 7391579333) before any Stripe call.
        const deductibleVerdict = checkDeductibleCents(amount);
        if (!deductibleVerdict.ok) {
          return new Response(JSON.stringify({ error: deductibleVerdict.error, code: deductibleVerdict.code }), {
            status: DEDUCTIBLE_OUT_OF_RANGE_STATUS, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }
      // hover_measurement amount is already enforced server-side by D-181 above.
    }

    // ===== #1760 UNCONDITIONAL LIVE-CHARGE GUARD ============================
    // gh-1760. Read claims.is_test for EVERY charge type, regardless of
    // metadata.type, and refuse a live charge on an unauthorized test claim.
    //
    // WHY THIS EXISTS SEPARATELY FROM THE PER-TYPE GUARDS ABOVE. #1467's guard
    // is correct and deployed, but it is applied INSIDE the metadata.type
    // switch, and only two of the four branches carry it:
    //
    //   platform_fee        :181 -> guarded (GATE 2, service-role only)
    //   measurement_upgrade :265 -> guarded (via evaluateMeasurementUpgradeGate)
    //   hover_measurement   :341 -> ownership check ONLY   <-- the gap
    //   deductible_escrow   :341 -> ownership check ONLY   <-- the gap
    //
    // The live-vs-test Stripe key is selected from the request Origin (below),
    // so a real browser on a production origin receives the LIVE key on those
    // two paths irrespective of claims.is_test. Measured ceiling on
    // 2026-09-07: 11 is_test claims with no live_charge_authorized_at marker x
    // $15.00 hover price = $165.00, plus one carrying deductible_amount
    // 1000.00 = $1,165.00. Nothing has ever been charged through it.
    //
    // A PER-TYPE GUARD IS THE SHAPE THAT PRODUCED THIS GAP and it will produce
    // the next one when charge type five is added. This check is unconditional
    // by construction: it sits at the same brace depth as the rate-limit call,
    // outside every metadata.type branch, and guard-unconditional.test.ts
    // asserts that depth equality and fails when it is reversed.
    //
    // PLACEMENT, AND WHY IT IS BELOW THE SWITCH RATHER THAN ABOVE IT. Two
    // reasons, both about not changing anything that already works:
    //   1. Every existing authorization branch keeps its exact status code and
    //      ordering (403 service-role, 403 ownership, 400 missing deductible).
    //      Hoisting above the switch would turn some of those into a 422 and
    //      would leak a claim's test status to an unauthenticated caller.
    //   2. `amount` has been server-derived by this point, so the refusal can
    //      name the amount NOT taken -- which live-charge-guard.ts explicitly
    //      requires ("a refusal that does not say what it cost is
    //      indistinguishable from a charge that never had a reason to happen").
    // It is still ONE unconditional check, and it is the last thing evaluated
    // before any Stripe key is selected or any PaymentIntent is created.
    //
    // The per-type guards above are DELIBERATELY LEFT IN PLACE. They keep
    // their existing platform_alerts_log alert_type names
    // (`platform_fee_refused_unauthorized_test`,
    // `measurement_upgrade_refused_unauthorized_test`) so nothing querying
    // that table changes behaviour, and they remain defence in depth if this
    // block is ever moved. live-charge-guard.ts is NOT edited by this change,
    // so the byte-identical-copies invariant asserted by
    // tools/live_charge_guard_parity_check.py cannot be broken by it.
    const { data: unconditionalGuardClaim } = await supabase
      .from("claims")
      .select(GUARD_SELECT)
      .eq("id", metadata.claim_id)
      .maybeSingle();
    const unconditionalGuard = evaluateLiveChargeGuard(unconditionalGuardClaim);
    if (!unconditionalGuard.allow) {
      const unconditionalMessage =
        `[gh-1760 unconditional guard, metadata.type=${metadata.type}] ` +
        describeGuardVerdict(
          unconditionalGuard,
          metadata.claim_id,
          typeof amount === "number" ? amount : null,
        );
      console.error(`[${FUNCTION_NAME}] ${unconditionalMessage}`);
      try {
        await supabase.from("platform_alerts_log").insert({
          // New name, not a reuse: the two existing per-type names stay bound
          // to their own branches so an operator can tell WHICH check refused.
          alert_type: "live_charge_refused_unauthorized_test",
          function_name: FUNCTION_NAME,
          message: unconditionalMessage,
          sent_at: new Date().toISOString(),
        });
      } catch (alertErr) {
        console.error("platform_alerts_log insert failed:", alertErr);
      }
      // Same 422 + same REFUSAL_CODE as the per-type gates: a caller that
      // already handles one refusal handles this one unchanged.
      return new Response(
        JSON.stringify({
          error: unconditionalMessage,
          code: REFUSAL_CODE,
          reason: unconditionalGuard.reason,
          guard: "unconditional",
        }),
        { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    // ===== end #1760 UNCONDITIONAL LIVE-CHARGE GUARD ========================

    // ===== RATE LIMIT =====
    const { data: rateLimitResult, error: rlError } = await supabase.rpc("check_rate_limit", {
      p_function_name: FUNCTION_NAME,
      p_user_id: callerId ?? null,
    });
    if (rlError) {
      console.error("Rate limit check failed:", rlError);
      return new Response(JSON.stringify({
        error: "Rate limit check failed. Refusing to create payment intent for safety.",
        detail: rlError.message,
      }), { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (!rateLimitResult?.allowed) {
      console.warn(`RATE LIMITED [${FUNCTION_NAME}]: ${rateLimitResult?.reason}`);
      return new Response(JSON.stringify({
        error: "Rate limit exceeded",
        reason: rateLimitResult?.reason,
        counts: rateLimitResult?.counts,
      }), { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Staging detection — use test-mode key when origin is staging (fix #86e19wk6z).
    // gh-1536: exact-match, not substring — "app-staging." falsely matched
    // app-staging.otterquote.com, a Netlify DOMAIN ALIAS on the PRODUCTION app
    // site (not staging), which selected Stripe TEST-mode keys against real
    // production data. This must never match a production hostname.
    const _reqOrigin = req.headers.get("Origin") || "";
    const isStaging = _reqOrigin === "https://jade-alpaca-b82b5e.netlify.app" ||
      _reqOrigin === "https://staging--jade-alpaca-b82b5e.netlify.app";
    // gh-3293: an is_test claim never gets the LIVE key (see stripe-key-select.ts).
    const keyChoice = selectStripeKey({
      isStaging,
      claimIsTest: unconditionalGuardClaim?.is_test === true,
      env: (n) => Deno.env.get(n),
    });
    if (!keyChoice.ok) {
      console.error(`[${FUNCTION_NAME}] gh-3293 Stripe key refused: ${keyChoice.reason} claim=${metadata.claim_id}`);
      // gh-3293 REVIEW B: a test-claim key refusal carries REFUSAL_CODE so docusign-webhook never routes it to dunning.
      const refusal = keyRefusalResponse(keyChoice.reason, REFUSAL_CODE);
      return new Response(
        JSON.stringify(refusal.body),
        { status: refusal.status, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    const stripeSecretKey = keyChoice.key;
    const basicAuth = btoa(`${stripeSecretKey}:`);

    let paymentIntentData: any;

    // ===== OFF-SESSION contractor platform fee =====
    if (metadata.type === "platform_fee" && off_session && contractor_id) {
      const { data: contractorData, error: contractorError } = await supabase
        .from("contractors")
        .select("stripe_customer_id, stripe_payment_method_id")
        .eq("id", contractor_id)
        .single();
      if (contractorError || !contractorData) {
        throw new Error(`Failed to look up contractor: ${contractorError?.message || "contractor not found"}`);
      }
      if (!contractorData.stripe_customer_id) {
        throw new Error("Contractor does not have a Stripe customer on file. Charge cannot proceed.");
      }

      const { data: paymentMethods } = await supabase
        .from("contractor_payment_methods")
        .select("*")
        .eq("contractor_id", contractor_id)
        .order("is_default", { ascending: false })
        .order("payment_type", { ascending: true });

      interface PaymentMethodAttempt { stripe_payment_method_id: string; payment_type: string; id: string | null; }
      const methodsToTry: PaymentMethodAttempt[] = [];
      if (paymentMethods && paymentMethods.length > 0) {
        const defaultMethod = paymentMethods.find((m: any) => m.is_default);
        const nonDefault = paymentMethods.filter((m: any) => !m.is_default);
        const achMethods = nonDefault.filter((m: any) => m.payment_type === "us_bank_account");
        const cardMethods = nonDefault.filter((m: any) => m.payment_type === "card");
        if (defaultMethod) {
          methodsToTry.push({
            stripe_payment_method_id: defaultMethod.stripe_payment_method_id,
            payment_type: defaultMethod.payment_type,
            id: defaultMethod.id,
          });
        }
        for (const m of achMethods) {
          if (!defaultMethod || m.id !== defaultMethod.id) {
            methodsToTry.push({ stripe_payment_method_id: m.stripe_payment_method_id, payment_type: m.payment_type, id: m.id });
          }
        }
        for (const m of cardMethods) {
          if (!defaultMethod || m.id !== defaultMethod.id) {
            methodsToTry.push({ stripe_payment_method_id: m.stripe_payment_method_id, payment_type: m.payment_type, id: m.id });
          }
        }
      } else if (contractorData.stripe_payment_method_id) {
        methodsToTry.push({ stripe_payment_method_id: contractorData.stripe_payment_method_id, payment_type: "card", id: null });
      }
      if (methodsToTry.length === 0) {
        throw new Error("Contractor does not have any payment methods on file. Charge cannot proceed.");
      }

      // gh-1886 B1/B2 (independent review on #2198, 2026-09-25): the per-method attempt loop -- including
      // the timeout-retry-then-stop logic that prevents a double charge across two payment methods -- now
      // lives in off-session-charge.ts, where it can be driven with a fake Stripe in a test. See that
      // module's header for why a create timeout must not fall through to a different payment method.
      let offSessionResult;
      try {
        offSessionResult = await runOffSessionPlatformFeeCharge({
          fetchFn: fetch,
          apiBase: STRIPE_API_BASE,
          basicAuth,
          claimId: metadata.claim_id,
          contractorId: contractor_id,
          stripeCustomerId: contractorData.stripe_customer_id,
          currency,
          description,
          amount,
          methodsToTry,
          calculateCardChargeAmount,
        });
      } catch (e) {
        // gh-1886 re-review #2 (B1-c, independent review on #2198, 2026-09-25T22:02:35Z): an ambiguous
        // charge outcome must NEVER surface as this function's ordinary 500 -- the outer catch(error)
        // below would return a generic `{error}` body indistinguishable from a genuine, non-money-path
        // bug, and docusign-webhook's caller (the only caller of this branch) treats every non-422,
        // non-200 response as a hard_failure that goes straight into the dunning path, which charges the
        // SAME contractor again under a DIFFERENT Idempotency-Key
        // (`dunning-<quote_id>-<payment_method>`, which never collides with
        // `plat-fee-<claim>-<contractor>-<payment_method>`). Mirrors the existing #1467 guard-refusal 422
        // shape exactly (distinct `code`, same envelope) so a caller that already special-cases that one
        // 422 can add this one the same way.
        if (e instanceof AmbiguousChargeOutcomeError) {
          console.error(`[${FUNCTION_NAME}] ${e.message}`);
          return new Response(
            JSON.stringify({
              error: e.message,
              code: AMBIGUOUS_OUTCOME_CODE,
              idempotency_key: e.idempotencyKey,
              claim_id: metadata.claim_id,
              contractor_id,
            }),
            { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
        throw e;
      }
      const { paymentIntentData: offSessionPaymentIntent, usedMethod, cardFeeCents } = offSessionResult;
      paymentIntentData = offSessionPaymentIntent;
      if (metadata.quote_id) {
        // gh-948: 'processing' (ACH in flight) is NOT success. Map it to the
        // existing 'pending' quotes.payment_status value (allowed by
        // quotes_payment_status_check) instead of fabricating a premature
        // 'succeeded'. Any other non-succeeded status is treated as failed —
        // by the time we reach here requires_action/requires_payment_method
        // have already been filtered out of methodsToTry above.
        const dbPaymentStatus =
          paymentIntentData.status === "succeeded"
            ? "succeeded"
            : paymentIntentData.status === "processing"
            ? "pending"
            : "failed";
        const quoteUpdate: Record<string, any> = {
          payment_method_type: usedMethod.payment_type,
          payment_status: dbPaymentStatus,
          payment_intent_id: paymentIntentData.id,
        };
        if (usedMethod.id) quoteUpdate.payment_method_id = usedMethod.id;
        if (cardFeeCents > 0) quoteUpdate.card_fee_cents = cardFeeCents;
        // gh-2105 (batch 2, decision a): this records whether the off-session
        // (contractor-initiated) ACH/card charge succeeded, is pending, or
        // failed -- a zero-row match here means Stripe was actually charged
        // (or not) and the quote row never learns which, silently.
        const { data: offSessionRows, error: offSessionUpdErr } = await supabase
          .from("quotes")
          .update(quoteUpdate)
          .eq("id", metadata.quote_id)
          .select("id");
        if (offSessionUpdErr) {
          console.error(`[${FUNCTION_NAME}] off-session quotes update failed for quote ${metadata.quote_id}:`, offSessionUpdErr);
        } else if (!checkRowsWritten(offSessionRows).wroteRows) {
          console.error(zeroRowWriteMessage(FUNCTION_NAME, `off-session quotes update (payment_status=${dbPaymentStatus}) for quote ${metadata.quote_id}`));
        }
      }
    } else {
      // ===== Standard flow (hover_measurement, deductible_escrow, measurement_upgrade) =====
      // The create body and its idempotency key (`<type>-<claim>-<amount>`) are functions of the claim, the request type and the
      // amount ONLY (see standard-create-form.ts): Stripe refuses a reused key with a different body, and for a claim that has
      // already paid that key is the only thing that returns the SAME PaymentIntent on a reload instead of a second chargeable
      // one. So nothing per-request may be in this create, and neither the key nor the hover_measurement body may ever change:
      // buildStandardCreateForm pins the hover_measurement description to the pre-rename string whatever the client sent
      // (gh-3350). The router variant and the visible description ("Aerial Roof Report") are set AFTER it, below.
      // gh-3356: a claim that has already paid for its report gets NO new PaymentIntent, whatever the age of the idempotency key.
      // Checked BEFORE the create (once Stripe has removed the key the create would mint a second chargeable intent), against
      // hover_orders AND Stripe (a card that succeeded whose order step failed has no order row). Fails closed: see
      // measurement-paid-gate.ts. The key and the keyed create body below are deliberately untouched.
      const paidGateDeps = {
        fetchFn: fetch,
        apiBase: STRIPE_API_BASE,
        basicAuth,
        claimId: String(metadata.claim_id),
        loadOrders: () => loadHoverOrders(supabase, String(metadata.claim_id)),
      };
      // Unpaid intents of this claim the search returned: cancelled (best effort) once this request has its own intent, see below.
      let supersedeCandidates: string[] = [];
      if (metadata.type === "hover_measurement") {
        const paidVerdict = await checkClaimHasNotPaid(paidGateDeps);
        const paidRefusal = refusalFor(paidVerdict);
        if (paidVerdict.kind === "not_paid") supersedeCandidates = paidVerdict.cancelable ?? [];
        if (paidRefusal) {
          await logPaidGateRefusal(supabase, supabaseUrl, supabaseKey, paidVerdict, metadata.claim_id, "before create");
          return new Response(JSON.stringify(paidRefusal.body),
            { status: paidRefusal.status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }
      const form = buildStandardCreateForm({ amount, currency, description, metadata, contractor_id });
      const idempotencyKey = standardIdempotencyKey(metadata, amount);
      // gh-1886: bounded timeout. This call has no surrounding try/catch, so a timeout (like any
      // other thrown error here) propagates to the handler's outer catch(error) below, which already
      // maps it to the existing 500 JSON error-response path -- no new response shape, no change to
      // the success path. The per-claim Idempotency-Key above is unchanged by this.
      const r = await fetchStripeWithTimeout(fetch, `${STRIPE_API_BASE}/payment_intents`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${basicAuth}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": idempotencyKey,
        },
        body: form.toString(),
      });
      if (!r.ok) {
        const err = await r.text();
        throw new Error(`Stripe API error (HTTP ${r.status}): ${err}`);
      }
      paymentIntentData = await r.json();
      if (metadata.type === "hover_measurement") {
        // gh-3356: while Stripe still holds the key the create above REPLAYS the first response, whose status can be stale: a
        // PaymentIntent that has since succeeded still reads requires_payment_method. Re-read it (only when it looks like a
        // replay) and never hand back the client_secret of one that has been paid. Before the variant/description update.
        const replayVerdict = await assertCreatedIntentNotPaid(paidGateDeps, paymentIntentData, r);
        const replayRefusal = refusalFor(replayVerdict);
        if (replayRefusal) {
          await logPaidGateRefusal(supabase, supabaseUrl, supabaseKey, replayVerdict, metadata.claim_id, "idempotent replay");
          return new Response(JSON.stringify(replayRefusal.body),
            { status: replayRefusal.status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        // gh-3356: this request now has its intent (a new one, or the replayed one). Cancel the claim's OTHER unpaid intents (an older
        // tab's client_secret), best effort, so only one stays payable. A cancel failure never stops the purchase; Stripe saying an
        // older intent has since succeeded or is processing (a confirm in another tab won the race) refuses it. See
        // cancelSupersededIntents in measurement-paid-gate.ts for what is and is not cancelled.
        const supersede = await cancelSupersededIntents(paidGateDeps, supersedeCandidates, paymentIntentData.id);
        if (supersede.paid) {
          const racePaid: PaidVerdict = await supersededPaidVerdict(paidGateDeps, supersede.paid.id);
          const raceRefusal = refusalFor(racePaid)!;
          await logPaidGateRefusal(supabase, supabaseUrl, supabaseKey, racePaid, metadata.claim_id, "superseded intent paid");
          return new Response(JSON.stringify(raceRefusal.body),
            { status: raceRefusal.status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        // gh-2078c / D-330 (REVIEW: FAIL 5805531419, B1): the router variant is attached AFTER the create, in a separate
        // best-effort update, NOT as a create parameter. The create above carries a per-claim Idempotency-Key, and Stripe
        // refuses (HTTP 400) a reused key whose parameters differ, so a per-request value such as the browser's stored
        // variant must never be part of it. The create form stays byte-identical to main. Awaited: the client confirms the
        // card only after it has client_secret, so the metadata is in place before payment_intent.succeeded and the
        // server-side Meta CAPI Purchase (PR #2107) reads it. Never fails the payment.
        // gh-3350: the same update sets the description "Aerial Roof Report" (server-chosen, so an old cached page is renamed
        // too). If it fails or times out, the charge stands with the pre-rename description. On a replay of an intent that has
        // already succeeded it rewrites only the description (and variant); see variant-metadata.ts.
        await attachVariantMetadata({
          fetchFn: fetch,
          apiBase: STRIPE_API_BASE,
          basicAuth,
          paymentIntentId: paymentIntentData.id,
          status: paymentIntentData.status,
          variant: metadata.variant,
          description: HOVER_MEASUREMENT_DESCRIPTION,
          optOut: gpcSignalPresent,
        });
      }
    }

    // gh-948: 'processing' (ACH in flight) must NOT be reported as `succeeded` —
    // callers (docusign-webhook, process-dunning) previously conflated the two and
    // ran fulfillment logic (fee-charged flag, contractor notification) on a charge
    // that had not actually settled. `pending` lets callers withhold fulfillment and
    // wait for the stripe-webhook payment_intent.succeeded / payment_intent.payment_failed
    // listeners to finalize the outcome.
    const succeeded = paymentIntentData.status === "succeeded";
    const pending = paymentIntentData.status === "processing";
    // ── gh-1759 ROOT CAUSE FIX: return Stripe's charge id ────────────────────
    // claims.platform_fee_stripe_id had no writer, and could not have had one:
    // this function never handed a charge id to any caller. stripe-webhook's
    // charge.dispute.created handler resolves a dispute to a claim by that
    // column (index.ts:422), so the dispute lookup was structurally dead.
    //
    // `latest_charge` is an id string when the PaymentIntent is not expanded,
    // which is how every call site here creates it. It is null until the intent
    // has an actual charge (requires_payment_method / requires_action), so a
    // caller must treat null as "not settled yet" rather than as an error — the
    // ACH path legitimately returns null here and stripe-webhook fills the
    // column in later from payment_intent.succeeded.
    //
    // ADDITIVE ONLY. No existing field is renamed, removed or retyped, so
    // docusign-webhook and process-dunning (the two consumers of this response)
    // are unaffected unless they choose to read the new fields.
    const latestCharge = typeof paymentIntentData.latest_charge === "string"
      ? paymentIntentData.latest_charge
      : (paymentIntentData.latest_charge?.id ?? null);
    return new Response(JSON.stringify({
      client_secret: paymentIntentData.client_secret || null,
      payment_intent_id: paymentIntentData.id,
      status: paymentIntentData.status,
      succeeded,
      pending,
      amount: paymentIntentData.amount,
      currency: paymentIntentData.currency,
      // gh-1759: the two new fields.
      charge_id: latestCharge,
      // The platform fee ITSELF in cents, distinct from `amount` above, which on
      // the card path includes the 2.9% + $0.30 passthrough surcharge. Callers
      // persisting claims.platform_fee_amount want the fee, not the surcharged
      // total: the existing row convention is quotes.fee_amount = 175.00 dollars
      // for the $180.54 charge. Null for non-fee charge types, which have no
      // platform fee to report.
      platform_fee_cents: metadata.type === "platform_fee" && typeof amount === "number"
        ? amount
        : null,
      rate_limit_counts: rateLimitResult?.counts,
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (error: any) {
    console.error("create-payment-intent error:", error);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
