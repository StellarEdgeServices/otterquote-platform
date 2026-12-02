/**
 * measurement-pi-backstop-check.ts (gh-3897, follow-up to gh-3857)
 *
 * Backstop sweep: a SUCCEEDED, LIVE-mode measurement-order PaymentIntent paid in the last 48 hours with NO hover_orders row
 * (hover_orders.homeowner_stripe_payment_intent_id = the PaymentIntent id) means a homeowner paid and no order exists.
 * gh-3857 reconciles that on the webhook path; this sweep catches the case where the webhook path itself never ran.
 *
 * SUCCESS TIME (review 7353940866 defect 1). Grace and the 48h window run on the time the payment SUCCEEDED, not on
 * PaymentIntent.created (a checkout opened, abandoned, and paid hours later would otherwise look "old" the instant it pays).
 * The success time is latest_charge.created, read with expand[]=data.latest_charge on the one list call (no per-PI call). For
 * these card payments the charge is created at the moment it succeeds. If the charge is not expanded/readable the PI is NOT
 * judged (counted in unknownSuccessTime and reported as degraded) rather than judged on created. Because a PI can be created
 * long before it is paid, the list reaches back LIST_CREATED_LOOKBACK_HOURS (9 days) and candidacy filters on success time.
 *
 * INTERNAL ONLY, READ-ONLY on Stripe (GET list) and hover_orders. Existing secret name STRIPE_SECRET_KEY, no new secret, no
 * customer-facing text. Alerts go out through the existing sendMailgunAlert + platform_alerts_log path (see makeBackstopDeps).
 *
 * Silence is loud (defects 2, 3): a missing/test-mode key, a Stripe error, a truncated list (page cap or time budget), an
 * unreadable success time or a per-PI read error calls deps.reportDegraded (an alert row + email, throttled to one per day per
 * reason in index.ts) and is also returned in the JSON.
 *
 * Dedupe (defects 4, 5): once per PaymentIntent, keyed on a DELIVERED alert: a platform_alerts_log row with alert_type
 * MEASUREMENT_PI_ALERT_TYPE and function_name = measurementPiFunctionName(piId) (exact match, no wildcard). A send that fails
 * writes a row of MEASUREMENT_PI_SEND_FAILED_TYPE instead (visible in the admin log) and does NOT dedupe, so the next run retries.
 *
 * Pure logic with injected deps (no Deno.env). index.ts Phase 8 builds the deps with makeBackstopDeps.
 */

/** Mirrors MEASUREMENT_ORDER_PI_TYPES in stripe-webhook/meta-capi.ts; the test asserts equality. */
export const MEASUREMENT_PI_TYPES: ReadonlySet<string> = new Set(["measurement_order", "hover_measurement"]);

export const MEASUREMENT_PI_ALERT_TYPE = "measurement_pi_no_order";
export const MEASUREMENT_PI_SEND_FAILED_TYPE = "measurement_pi_no_order_send_failed";
export const MEASUREMENT_PI_DEGRADED_TYPE = "measurement_pi_backstop_degraded";
export const MEASUREMENT_PI_FUNCTION_PREFIX = "stripe.measurement_payment_intent";
export const MEASUREMENT_PI_LOOKBACK_HOURS = 48;
/** PaymentIntents are listed by created; one can be created well before it is paid, so reach back further and filter on success time. */
export const LIST_CREATED_LOOKBACK_HOURS = 24 * 9;
/** A payment that succeeded less than this long ago may still have its order step in flight; do not alert yet. */
export const MEASUREMENT_PI_GRACE_MINUTES = 30;
export const MEASUREMENT_PI_MAX_PAGES = 30;
export const MEASUREMENT_PI_MAX_ALERTS_PER_RUN = 20;
/** Overall budget for the whole phase (list + per-PI reads + sends). */
export const MEASUREMENT_PI_TIME_BUDGET_MS = 45_000;

export function measurementPiFunctionName(piId: string): string {
  return `${MEASUREMENT_PI_FUNCTION_PREFIX}:${piId}`;
}

export interface StripeCharge { id?: string; created?: number | null }
export interface StripePi {
  id: string;
  status?: string | null;
  livemode?: boolean | null;
  created?: number | null; // unix seconds, PaymentIntent creation (NOT used for grace)
  amount?: number | null;
  metadata?: Record<string, string> | null;
  latest_charge?: string | StripeCharge | null; // object when expand[]=data.latest_charge
}
export interface StripePiPage { data: StripePi[]; has_more: boolean }

export type DegradedReason =
  | "no-stripe-key" | "test-mode-key" | "stripe-list-error" | "truncated-page-cap" | "truncated-time-budget"
  | "unknown-success-time" | "read-error" | "send-failed";

export interface BackstopDeps {
  listPage(createdGte: number, startingAfter: string | null): Promise<StripePiPage>;
  orderExists(piId: string): Promise<boolean>;
  /** true only if a DELIVERED alert for this exact PaymentIntent exists (any age, acknowledged or not). */
  alreadyAlerted(piId: string): Promise<boolean>;
  /** Sends the alert and records it; delivered=false means the email failed (not deduped, retried next run). */
  sendAlert(pi: StripePi, subject: string, message: string): Promise<{ delivered: boolean }>;
  /** Raises (and itself throttles) a "backstop is not doing its job" alert. Must not throw. */
  reportDegraded(reason: DegradedReason, detail: string): Promise<void>;
  now?: () => Date;
}

export interface BackstopResult {
  scanned: number;
  candidates: number;
  orphans: number;
  alertsFired: number;
  unknownSuccessTime: number;
  degraded: DegradedReason[];
  truncated: boolean;
}

/** Success time in unix seconds, or null if the charge was not expanded. */
export function successTimeSec(pi: StripePi): number | null {
  const lc = pi.latest_charge;
  if (lc && typeof lc === "object" && typeof lc.created === "number") return lc.created;
  return null;
}

export type Judgement = "skip" | "unknown" | "candidate";
/** Succeeded + live + measurement type, paid within 48h and at least the grace ago (all on SUCCESS time). */
export function judge(pi: StripePi, nowMs: number): Judgement {
  if (pi.status !== "succeeded" || pi.livemode !== true) return "skip";
  const type = pi.metadata?.type;
  if (!type || !MEASUREMENT_PI_TYPES.has(type)) return "skip";
  const t = successTimeSec(pi);
  if (t === null) return "unknown";
  const ageMs = nowMs - t * 1000;
  if (ageMs < MEASUREMENT_PI_GRACE_MINUTES * 60_000) return "skip";
  if (ageMs > MEASUREMENT_PI_LOOKBACK_HOURS * 3_600_000) return "skip";
  return "candidate";
}

export function buildBackstopAlert(pi: StripePi): { subject: string; message: string } {
  const t = successTimeSec(pi);
  const when = t === null ? "unknown time" : new Date(t * 1000).toISOString();
  const dollars = typeof pi.amount === "number" ? ` ($${(pi.amount / 100).toFixed(2)})` : "";
  return {
    subject: "OtterQuote Health Alert — paid measurement PaymentIntent with no hover_orders row",
    message: [
      `Stripe PaymentIntent ${pi.id}${dollars}, type ${pi.metadata?.type}, succeeded (charge created) at ${when} (live mode) and NO hover_orders row carries it`,
      "(homeowner_stripe_payment_intent_id).",
      "A homeowner paid and no measurement order was recorded (gh-3897 backstop; the gh-3857 webhook reconcile did not catch it).",
      "Next step: check Stripe for the PaymentIntent and hover_orders for a row under a different id before acting; refund or fulfil by hand. This alert fires once per PaymentIntent (re-sent only if its email failed).",
    ].join(" "),
  };
}

/** Never throws. */
export async function runMeasurementPiBackstop(deps: BackstopDeps): Promise<BackstopResult> {
  const clock = () => (deps.now ? deps.now() : new Date()).getTime();
  const startMs = clock();
  const result: BackstopResult = { scanned: 0, candidates: 0, orphans: 0, alertsFired: 0, unknownSuccessTime: 0, degraded: [], truncated: false };
  const degrade = async (reason: DegradedReason, detail: string) => {
    if (!result.degraded.includes(reason)) result.degraded.push(reason);
    try { await deps.reportDegraded(reason, detail); } catch (_e) { /* the report itself must not break the sweep */ }
  };
  const overBudget = () => clock() - startMs >= MEASUREMENT_PI_TIME_BUDGET_MS;
  const createdGte = Math.floor(startMs / 1000) - LIST_CREATED_LOOKBACK_HOURS * 3600;
  const candidates: StripePi[] = [];

  let after: string | null = null;
  let page = 0;
  try {
    for (;;) {
      const res = await deps.listPage(createdGte, after);
      for (const pi of res.data) {
        result.scanned++;
        const j = judge(pi, clock());
        if (j === "candidate") candidates.push(pi);
        else if (j === "unknown") result.unknownSuccessTime++;
      }
      page++;
      if (!res.has_more || res.data.length === 0) break;
      after = res.data[res.data.length - 1].id;
      if (page >= MEASUREMENT_PI_MAX_PAGES) { result.truncated = true; await degrade("truncated-page-cap", `list stopped after ${page} pages`); break; }
      if (overBudget()) { result.truncated = true; await degrade("truncated-time-budget", `list stopped after ${page} pages`); break; }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const reason: DegradedReason = msg.startsWith("no-stripe-key") ? "no-stripe-key" : msg.startsWith("test-mode-key") ? "test-mode-key" : "stripe-list-error";
    await degrade(reason, msg.slice(0, 200));
    return result; // do not judge a partial list
  }
  result.candidates = candidates.length;
  if (result.unknownSuccessTime > 0) await degrade("unknown-success-time", `${result.unknownSuccessTime} succeeded measurement-type or unreadable PaymentIntents had no readable charge time`);

  for (const pi of candidates) {
    if (overBudget()) { result.truncated = true; await degrade("truncated-time-budget", "per-PaymentIntent checks stopped at the time budget"); break; }
    try {
      if (await deps.orderExists(pi.id)) continue;
      result.orphans++;
      if (await deps.alreadyAlerted(pi.id)) continue;
      if (result.alertsFired >= MEASUREMENT_PI_MAX_ALERTS_PER_RUN) continue;
      const a = buildBackstopAlert(pi);
      const { delivered } = await deps.sendAlert(pi, a.subject, a.message);
      if (delivered) result.alertsFired++;
      else await degrade("send-failed", `alert email for ${pi.id} failed; will retry next run`);
    } catch (e) {
      await degrade("read-error", (e instanceof Error ? e.message : String(e)).slice(0, 200)); // no alert on a guess
    }
  }
  return result;
}

// ---- production deps (exercised in the test with a fake fetch and a fake supabase builder) ----

// deno-lint-ignore no-explicit-any
type Sb = { from(t: string): any };

export interface DepsConfig {
  sb: Sb;
  stripeKey: string | undefined;
  /** index.ts sendMailgunAlert bound to its key/domain. */
  sendEmail(subject: string, body: string): Promise<{ success: boolean; error?: string }>;
  fetchImpl?: typeof fetch;
  nowIso?: () => string;
}

export function makeBackstopDeps(cfg: DepsConfig): BackstopDeps {
  const f = cfg.fetchImpl ?? fetch;
  const iso = cfg.nowIso ?? (() => new Date().toISOString());
  const insertRow = async (alert_type: string, function_name: string, message: string) => {
    try { await cfg.sb.from("platform_alerts_log").insert({ alert_type, function_name, message, sent_at: iso() }); } catch (_e) { /* logged by caller path */ }
  };
  return {
    async listPage(createdGte, startingAfter) {
      if (!cfg.stripeKey) throw new Error("no-stripe-key: STRIPE_SECRET_KEY is not set");
      if (/^(sk|rk)_test_/.test(cfg.stripeKey)) throw new Error("test-mode-key: STRIPE_SECRET_KEY is a test-mode key");
      const qs = new URLSearchParams({ limit: "100", "created[gte]": String(createdGte) });
      qs.append("expand[]", "data.latest_charge");
      if (startingAfter) qs.set("starting_after", startingAfter);
      const res = await f(`https://api.stripe.com/v1/payment_intents?${qs.toString()}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${cfg.stripeKey}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`stripe list HTTP ${res.status}`);
      return await res.json() as StripePiPage;
    },
    async orderExists(piId) {
      const { data, error } = await cfg.sb.from("hover_orders").select("id").eq("homeowner_stripe_payment_intent_id", piId).limit(1);
      if (error) throw new Error("hover_orders read failed");
      return Array.isArray(data) && data.length > 0;
    },
    async alreadyAlerted(piId) {
      const { data, error } = await cfg.sb.from("platform_alerts_log").select("id")
        .eq("alert_type", MEASUREMENT_PI_ALERT_TYPE)
        .eq("function_name", measurementPiFunctionName(piId))
        .limit(1);
      if (error) throw new Error("alert lookup failed");
      return Array.isArray(data) && data.length > 0;
    },
    async sendAlert(pi, subject, message) {
      const r = await cfg.sendEmail(subject, message);
      if (r.success) {
        await insertRow(MEASUREMENT_PI_ALERT_TYPE, measurementPiFunctionName(pi.id), message);
        return { delivered: true };
      }
      await insertRow(MEASUREMENT_PI_SEND_FAILED_TYPE, measurementPiFunctionName(pi.id), `${message} [email failed: ${String(r.error ?? "").slice(0, 120)}]`);
      return { delivered: false };
    },
    async reportDegraded(reason, detail) {
      const fn = `${MEASUREMENT_PI_FUNCTION_PREFIX}:degraded:${reason}`;
      const since = new Date(Date.parse(iso()) - 24 * 3_600_000).toISOString();
      const { data } = await cfg.sb.from("platform_alerts_log").select("id")
        .eq("alert_type", MEASUREMENT_PI_DEGRADED_TYPE).eq("function_name", fn).gte("sent_at", since).limit(1);
      if (Array.isArray(data) && data.length > 0) return; // one per reason per day
      const message = `The gh-3897 measurement PaymentIntent backstop is degraded (${reason}): ${detail}. Paid-without-order PaymentIntents may be going unchecked until this is fixed.`;
      const r = await cfg.sendEmail("OtterQuote Health Alert — measurement PaymentIntent backstop degraded", message);
      await insertRow(MEASUREMENT_PI_DEGRADED_TYPE, fn, r.success ? message : `${message} [email failed]`);
    },
  };
}
