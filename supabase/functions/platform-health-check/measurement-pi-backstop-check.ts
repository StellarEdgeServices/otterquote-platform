/**
 * measurement-pi-backstop-check.ts (gh-3897, follow-up to gh-3857)
 *
 * Backstop sweep: a SUCCEEDED, LIVE-mode measurement-order PaymentIntent from the last 48 hours with NO hover_orders row
 * (hover_orders.homeowner_stripe_payment_intent_id = the PaymentIntent id) means a homeowner paid and no order exists.
 * gh-3857 reconciles that on the webhook path; this sweep catches the case where the webhook path itself never ran.
 *
 * INTERNAL ONLY: the alert goes to the owner through platform-health-check's EXISTING fireAlert() (Mailgun to ALERT_EMAIL +
 * platform_alerts_log). No customer-facing text, no new vendor, no new secret (STRIPE_SECRET_KEY, the name already used by
 * create-measurement-order and the other Stripe functions). READ-ONLY on Stripe (one GET list) and on hover_orders.
 *
 * Dedupe: once per PaymentIntent, ever. A platform_alerts_log row of MEASUREMENT_PI_ALERT_TYPE whose message names the
 * PaymentIntent id (acknowledged or not, any age) suppresses a second alert. fireAlert()'s own dedup is keyed on
 * (function_name, alert_type) for 15 minutes, which would swallow a second orphan in the same run, so each PaymentIntent
 * gets its own function_name (measurementPiFunctionName).
 *
 * Pure logic with injected deps (no Deno.env, no Supabase client): index.ts Phase 8 builds the deps.
 */

/** Mirrors MEASUREMENT_ORDER_PI_TYPES in stripe-webhook/meta-capi.ts; measurement-pi-backstop-check.test.ts asserts equality. */
export const MEASUREMENT_PI_TYPES: ReadonlySet<string> = new Set(["measurement_order", "hover_measurement"]);

export const MEASUREMENT_PI_ALERT_TYPE = "measurement_pi_no_order";
export const MEASUREMENT_PI_FUNCTION_PREFIX = "stripe.measurement_payment_intent";
export const MEASUREMENT_PI_LOOKBACK_HOURS = 48;
/** A PaymentIntent younger than this may still have its order step in flight; do not alert yet. */
export const MEASUREMENT_PI_GRACE_MINUTES = 30;
export const MEASUREMENT_PI_MAX_PAGES = 10;
export const MEASUREMENT_PI_MAX_ALERTS_PER_RUN = 20;

export function measurementPiFunctionName(piId: string): string {
  return `${MEASUREMENT_PI_FUNCTION_PREFIX}:${piId}`;
}

export interface StripePi {
  id: string;
  status?: string | null;
  livemode?: boolean | null;
  created?: number | null; // unix seconds
  amount?: number | null;
  metadata?: Record<string, string> | null;
}

export interface StripePiPage {
  data: StripePi[];
  has_more: boolean;
}

export interface BackstopDeps {
  /** One page of the Stripe PaymentIntent list created at/after createdGte, after startingAfter. Throws on error. */
  listPage(createdGte: number, startingAfter: string | null): Promise<StripePiPage>;
  /** true if a hover_orders row carries this PaymentIntent id. Throws on a database error. */
  orderExists(piId: string): Promise<boolean>;
  /** true if an alert of MEASUREMENT_PI_ALERT_TYPE already names this PaymentIntent id (any age, acknowledged or not). Throws on error. */
  alreadyAlerted(piId: string): Promise<boolean>;
  /** The existing fireAlert(). */
  fire(alertType: string, functionName: string, subject: string, message: string): Promise<{ alerted: boolean }>;
  now?: () => Date;
}

export interface BackstopResult {
  scanned: number;
  measurement: number;
  orphans: number;
  alertsFired: number;
  skipped?: string;
}

/** Measurement-order PaymentIntent that Stripe says succeeded, in live mode, old enough to have had its order written. */
export function isCandidate(pi: StripePi, nowMs: number, graceMinutes = MEASUREMENT_PI_GRACE_MINUTES): boolean {
  if (pi.status !== "succeeded" || pi.livemode !== true) return false;
  const type = pi.metadata?.type;
  if (!type || !MEASUREMENT_PI_TYPES.has(type)) return false;
  if (typeof pi.created !== "number") return false;
  return nowMs - pi.created * 1000 >= graceMinutes * 60_000;
}

export function buildBackstopAlert(pi: StripePi): { alertType: string; functionName: string; subject: string; message: string } {
  const when = typeof pi.created === "number" ? new Date(pi.created * 1000).toISOString() : "unknown time";
  const dollars = typeof pi.amount === "number" ? ` ($${(pi.amount / 100).toFixed(2)})` : "";
  return {
    alertType: MEASUREMENT_PI_ALERT_TYPE,
    functionName: measurementPiFunctionName(pi.id),
    subject: "OtterQuote Health Alert — paid measurement PaymentIntent with no hover_orders row",
    message: [
      `Stripe PaymentIntent ${pi.id}${dollars}, type ${pi.metadata?.type}, succeeded at ${when} (live mode) and NO hover_orders row carries it`,
      "(homeowner_stripe_payment_intent_id).",
      "A homeowner paid and no measurement order was recorded (gh-3897 backstop; the gh-3857 webhook reconcile did not catch it).",
      "Next step: check Stripe for the PaymentIntent and hover_orders for a row under a different id before acting; refund or fulfil by hand. This alert fires once per PaymentIntent.",
    ].join(" "),
  };
}

/** Never throws. Read errors skip the sweep (soft-fail) rather than alerting on a guess. */
export async function runMeasurementPiBackstop(deps: BackstopDeps): Promise<BackstopResult> {
  const result: BackstopResult = { scanned: 0, measurement: 0, orphans: 0, alertsFired: 0 };
  const nowMs = (deps.now ? deps.now() : new Date()).getTime();
  const createdGte = Math.floor(nowMs / 1000) - MEASUREMENT_PI_LOOKBACK_HOURS * 3600;
  const candidates: StripePi[] = [];
  try {
    let after: string | null = null;
    for (let page = 0; page < MEASUREMENT_PI_MAX_PAGES; page++) {
      const res = await deps.listPage(createdGte, after);
      for (const pi of res.data) {
        result.scanned++;
        if (isCandidate(pi, nowMs)) candidates.push(pi);
      }
      if (!res.has_more || res.data.length === 0) break;
      after = res.data[res.data.length - 1].id;
    }
  } catch (_e) {
    return { ...result, skipped: "stripe-list-error" };
  }
  result.measurement = candidates.length;
  for (const pi of candidates) {
    try {
      if (await deps.orderExists(pi.id)) continue;
      result.orphans++;
      if (await deps.alreadyAlerted(pi.id)) continue;
      if (result.alertsFired >= MEASUREMENT_PI_MAX_ALERTS_PER_RUN) continue;
      const a = buildBackstopAlert(pi);
      const { alerted } = await deps.fire(a.alertType, a.functionName, a.subject, a.message);
      if (alerted) result.alertsFired++;
    } catch (_e) {
      result.skipped = "read-error"; // one PaymentIntent's read failed: no alert on a guess, keep going
    }
  }
  return result;
}
