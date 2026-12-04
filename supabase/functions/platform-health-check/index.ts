/**
 * OtterQuote Edge Function: platform-health-check
 *
 * Dual-purpose platform monitoring function (Thread 2C, ClickUp 86e112rak):
 *
 * 1. Edge Function silent failure detection
 *    Pings each critical Edge Function with { health_check: true }.
 *    All target functions return { status: 'ok' } immediately on this payload.
 *    Records each result in cron_health (ef-{function-name} keys).
 *    Alerts via Mailgun if any function returns non-200 or times out (>5s).
 *
 * 2. Cron job staleness detection
 *    Reads all rows from cron_health and checks last_run_at against
 *    per-job thresholds. Alerts if stale or if last_run_status = 'error'.
 *
 * 3. Alert deduplication
 *    Skips sending a Mailgun alert if an unacknowledged platform_alerts_log
 *    row for the same function_name was inserted in the last 15 minutes.
 *
 * 4. Auto-acknowledge resolved 1st-strike entries (added May 6, 2026 — ClickUp 86e18dv22):
 *    When an Edge Function confirms healthy (status = 200 OK), automatically
 *    acknowledge any open ef_failure_pending entries for that function.
 *    This prevents transient failures from accumulating noise in the alerts table.
 *    Important: ef_failure_alert (2nd-strike) entries are NOT auto-acknowledged.
 *
 * 5. Public-path probe hardening (added Aug 2026 — GitHub #551, per R-097 Bridge
 *    ruling posted on the issue 2026-08-10):
 *    - Phase 3 public-path probes now retry once (~5s delay) in-run before
 *      recording a failure, so a single transient timeout/error from one
 *      vantage point does not get recorded as a failed tick at all.
 *    - Phase 2 (cron staleness / error-status) now applies the same 2-strikes
 *      pending-gate pattern used by Phase 1 EF pings (mirrored, not shared
 *      code — see hasPendingCronFailure/logPendingCronFailure/
 *      autoAckPendingCronFailures): a single stale/error tick is suppressed,
 *      two consecutive ticks (~15 min apart) page. Per the Bridge ruling, the
 *      2-strikes gate is intentionally NOT applied to the Phase 3 probes
 *      themselves (an availability probe should not delay a real outage
 *      signal by a full cron cycle) — Phase 3 uses the in-run retry instead.
 *    - Execution order changed to Phase 1 -> Phase 3 -> Phase 2 so Phase 2's
 *      staleness read sees the freshly-written Phase 3 result for the same
 *      tick, instead of re-alerting on rows Phase 3 is about to flip back to
 *      success seconds later.
 *    - Alert email bodies now include both UTC and US/Eastern timestamps
 *      (a UTC-only timestamp previously caused a human to misread a 9pm ET
 *      event as "~1am ET" — see #527).
 *
 * 6. SMS final-delivery-status check (added Sep 2026 — gh-1825, tier:3a):
 *    `send-sms` reports "sent" on Twilio's initial API acceptance only and
 *    never reads the final carrier delivery status. Phase 4 pulls the most
 *    recent messages from Twilio directly (see sms-delivery-check.ts) and
 *    alarms via the same fireAlert() path as Phases 1-3 when >= 3
 *    consecutive sends to REAL (non-555) recipients come back `undelivered`.
 *    Soft-fails (no alert, no throw) if TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN
 *    are not set in this function's env. Read-only: sends no SMS, changes no
 *    send-sms behaviour.
 *
 * 7. register_partner_global budget alerting (added Sep 2026 — gh-2154/
 *    gh-2223, PR #2237 REVIEW:FAIL 5850688286 defect D2): the rate-limit fix
 *    in supabase/migrations_drafts/gh2154_register_partner_rate_limit_fix.sql
 *    splits register_partner's anon rate-limit gate into a per-client
 *    bucket, an is_test bucket, and a platform-wide `register_partner_global`
 *    abuse backstop. The FIRST draft of that fix wrote an alert row to
 *    `platform_alerts_log` from a standalone pg_cron reconciler with nothing
 *    to actually deliver it — an exhausted ceiling (every real signup
 *    refused) just sat in a table no one watched. That reconciler and its
 *    pg_cron schedule are REMOVED; Phase 5 here does the same check (>=80%/
 *    100% of the daily cap, AND >=100% of the hourly cap — the reconciler
 *    only ever watched the daily count, which is exactly what D2 flagged)
 *    and routes it through this file's EXISTING fireAlert() (Mailgun +
 *    platform_alerts_log write + 15-minute dedup), the same path Phases 1-4
 *    already use. Pure threshold logic lives in
 *    register-partner-budget-check.ts (unit-tested there, mirroring Phase 4's
 *    sms-delivery-check.ts split) — this phase only does the DB read and the
 *    fireAlert() call. Read-only against `rate_limits`/`rate_limit_config`;
 *    writes nothing except (conditionally) `platform_alerts_log` via
 *    fireAlert(), same as every other phase.
 *
 * Scheduled: every 15 minutes via pg_cron (schedule: "* /15 * * * *")
 * Auth: verify_jwt = false (see supabase/config.toml). Gated instead by a
 * caller-identity check at the top of the handler: the request must carry
 * "Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>", matching exactly what
 * cron.job's platform-health-check-cron entry sends (confirmed live against
 * prod, gh-1600 — it posts Bearer <cron_service_role_key> pulled from
 * vault.decrypted_secrets, which is provisioned to equal the function's own
 * SUPABASE_SERVICE_ROLE_KEY). Any other caller, including one holding only
 * the public anon/publishable key, is rejected 401 before Phase 1 starts.
 * (Previously this comment claimed the same gate without the handler
 * actually implementing it — see gh-1600.)
 *
 * Environment variables:
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *   SUPABASE_SECRET_KEYS  (optional JSON, platform-injected; its "default" is also an accepted caller bearer, gh-3586)
 *   MAILGUN_API_KEY
 *   MAILGUN_DOMAIN
 *   TWILIO_ACCOUNT_SID    (Phase 4 only; Phase 4 soft-skips if absent)
 *   TWILIO_AUTH_TOKEN     (Phase 4 only; Phase 4 soft-skips if absent)
 */

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.114.0";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.114.0"; // gh-3586: type-only (client param type so the handler can be imported by tests, as process-bid-expirations)
import { type GetEnv, serviceGate } from "./caller-gate.ts"; // gh-3586: the gh-2309 / gh-2462 shared caller gate (byte-identical local copy)
import { findConsecutiveUndelivered, type TwilioMessageRow } from "./sms-delivery-check.ts";
import { evaluateRegisterPartnerGlobalBudget } from "./register-partner-budget-check.ts";
import {
  evaluateFeeAcceptanceGap,
  FEE_GAP_DEFAULT_GRACE_MINUTES,
  FEE_GAP_DEFAULT_SINCE,
  FEE_GAP_ALERT_TYPE,
  FEE_GAP_FUNCTION_NAME,
  findQuotesMissingAcceptance,
  partitionAcceptanceRows,
  shouldAlertOnGap,
  type QuoteRow,
} from "./fee-acceptance-gap-check.ts"; // gh-3586
import {
  evaluateChargedFeeWithoutChargeId,
  findChargedFeesWithoutChargeId,
  shouldAlertOnChargedFee,
  CHARGED_FEE_ALERT_TYPE,
  CHARGED_FEE_FUNCTION_NAME,
  type ClaimFeeRow,
} from "./charged-fee-no-charge-id-check.ts"; // gh-1759
import { makeBackstopDeps, runMeasurementPiBackstop } from "./measurement-pi-backstop-check.ts"; // gh-3897
import {
  alertEmailText,
  cronErrorAlert,
  cronStalenessAlert,
  efSilentFailureAlert,
  publicPathFailureAlert,
  registerPartnerBudgetMessage,
  smsUndeliveredAlert,
} from "./templates.ts"; // gh-1824 D-237 (bodies pinned by templates.test.ts)

// =============================================================================
// CONSTANTS
// =============================================================================

const ALERT_EMAIL   = "dustinstohler1@gmail.com";
const PING_TIMEOUT_MS = 5000;

// CORS: origin-allowlisted per standard OtterQuote pattern
const ALLOWED_ORIGINS = [
  "https://otterquote.com",
  "https://app.otterquote.com",
  "https://app-staging.otterquote.com",
  "https://jade-alpaca-b82b5e.netlify.app",
  "https://staging--jade-alpaca-b82b5e.netlify.app",
];

// Edge Functions to health-ping (order matters for reporting)
const EDGE_FUNCTIONS_TO_PING: string[] = [
  "notify-contractors",
  "create-payment-intent",
  "process-dunning",
  "send-support-email",
  "admin-contractor-action",
  "send-incomplete-onboarding-reminders",
];

// Cron job staleness thresholds (milliseconds)
// ARCHITECTURE NOTE — "self-reporting" vs "externally-written" cron_health rows:
//   Jobs listed here that are NOT in EDGE_FUNCTIONS_TO_PING and NOT in PUBLIC_PATHS
//   must call supabase.rpc("record_cron_health", ...) themselves at the end of every
//   successful run. If that call is dropped (e.g., in a deploy), this monitor will
//   fire false stale-cron alerts within the threshold window.
//   Self-reporting jobs: process-coi-reminders, process-bid-expirations,
//                        process-payout-reminders
//   (gh-1873: check-siding-design-completion was removed from this list and from the map below. Its function is a
//   disabled stub that no longer writes a cron_health row, so keeping the entry would raise a stale-cron alert within
//   45 minutes of the stub's deploy. Deploy this function BEFORE the stub.)
//   (86e194gtz — 2026-05-07: process-coi-reminders writer was missing; fixed)
const CRON_STALENESS_THRESHOLDS: Record<string, number> = {
  "process-bid-expirations":       2 * 60 * 60 * 1000,   // 2 hours
  "process-coi-reminders":         25 * 60 * 60 * 1000,  // 25 hours
  "process-payout-reminders":      25 * 60 * 60 * 1000,  // 25 hours
  "public-path-home":              30 * 60 * 1000,        // 30 minutes
  "public-path-get-started":       30 * 60 * 1000,        // 30 minutes
};

// Dedup window: don't re-alert for the same function within 15 minutes
const ALERT_DEDUP_MS = 15 * 60 * 1000;

// gh-1825 Phase 4: how many most-recent Twilio messages to pull per tick, and
// how many CONSECUTIVE undelivered sends to REAL (non-555) recipients before
// alarming. 3 is deliberately above 1 so a single carrier blip does not page;
// the production account's entire lifetime history is only 30 messages
// (measured 2026-09-08, #1825 comment 5583955467), so 50 covers it with room.
const SMS_MESSAGES_PAGE_SIZE = 50;
const SMS_CONSECUTIVE_UNDELIVERED_THRESHOLD = 3;

// =============================================================================
// HELPERS
// =============================================================================

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") || "";
  const allowedOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Vary": "Origin",
  };
}

function jsonResponse(body: unknown, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/**
 * Format a timestamp as both UTC and US/Eastern for alert email bodies (#551).
 * A UTC-only timestamp previously caused a human to misread a 9pm ET event
 * ("2026-07-12T01:00:00Z") as "~1am ET" instead of correctly matching it to
 * 9:00 PM ET the prior evening. Always show both so no conversion is required.
 */
function formatDualTimestamp(date: Date): string {
  const utc = date.toISOString();
  let et: string;
  try {
    et = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      timeZoneName: "short",
    }).format(date);
  } catch (err) {
    console.warn("[platform-health-check] ET timestamp formatting failed:", err);
    et = "unavailable";
  }
  return `${utc} UTC (${et})`;
}

/**
 * Send a plain-text Mailgun alert email.
 */
async function sendMailgunAlert(
  apiKey: string,
  domain: string,
  subject: string,
  body: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const auth = btoa(`api:${apiKey}`);
    const formData = new FormData();
    formData.append("from", `OtterQuote Monitoring <alerts@${domain}>`);
    formData.append("to", ALERT_EMAIL);
    formData.append("subject", subject);
    formData.append("text", alertEmailText(body));

    const res = await fetch(`https://api.mailgun.net/v3/${domain}/messages`, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}` },
      body: formData,
    });

    if (!res.ok) {
      const errText = await res.text();
      return { success: false, error: errText };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: String(err) };
  }
}

/**
 * Check whether an unacknowledged alert for this function was logged
 * in the last ALERT_DEDUP_MS milliseconds. Returns true if we should skip.
 */
async function isDuplicate(
  supabase: SupabaseClient<any, "public", any>,
  functionName: string,
  alertType: string,
): Promise<boolean> {
  const cutoff = new Date(Date.now() - ALERT_DEDUP_MS).toISOString();
  const { data } = await supabase
    .from("platform_alerts_log")
    .select("id")
    .eq("function_name", functionName)
    .eq("alert_type", alertType)
    .is("acknowledged_at", null)
    .gte("sent_at", cutoff)
    .limit(1);
  return (data?.length ?? 0) > 0;
}

/**
 * Send an alert: Mailgun email + log to platform_alerts_log.
 * Skips if duplicate within dedup window.
 */
async function fireAlert(
  supabase: SupabaseClient<any, "public", any>,
  mailgunApiKey: string,
  mailgunDomain: string,
  alertType: string,
  functionName: string,
  subject: string,
  message: string,
): Promise<{ alerted: boolean; deduplicated: boolean }> {
  // Dedup check
  const dup = await isDuplicate(supabase, functionName, alertType);
  if (dup) {
    console.log(`[platform-health-check] Dedup: skipping alert for ${functionName} (${alertType})`);
    return { alerted: false, deduplicated: true };
  }

  // Send email
  const emailResult = await sendMailgunAlert(mailgunApiKey, mailgunDomain, subject, message);
  if (!emailResult.success) {
    console.error(`[platform-health-check] Mailgun failed for ${functionName}:`, emailResult.error);
  }

  // Always log to platform_alerts_log regardless of email success
  // (so admin panel reflects the issue even if Mailgun is down)
  try {
    await supabase.from("platform_alerts_log").insert({
      alert_type:    alertType,
      function_name: functionName,
      message:       message,
      sent_at:       new Date().toISOString(),
    });
  } catch (logErr) {
    console.error("[platform-health-check] Failed to log alert to DB:", logErr);
  }

  return { alerted: true, deduplicated: false };
}

/**
 * 2-strikes gate (added Apr 30, 2026 — ClickUp 86e15mcmw):
 * Before sending a Mailgun alert for an Edge Function failure, check whether
 * a prior 'ef_failure_pending' row exists in platform_alerts_log within
 * TWO_STRIKES_WINDOW_MS. If yes, this is the 2nd consecutive failure across
 * two cron runs ~15 min apart — fire the real alert. If no, this is the 1st
 * failure — INSERT a pending placeholder and suppress the email so a single
 * transient timeout does not page Dustin.
 *
 * Window is 25 min — covers the next 15-min cron tick + jitter, but expires
 * before an unrelated 30-min-later failure can chain. Recovery is implicit:
 * when the function returns ok again, no row is inserted and the window
 * naturally expires. No cleanup needed.
 */
const TWO_STRIKES_WINDOW_MS = 25 * 60 * 1000;

async function hasPendingFailure(
  supabase: SupabaseClient<any, "public", any>,
  functionName: string,
): Promise<boolean> {
  const cutoff = new Date(Date.now() - TWO_STRIKES_WINDOW_MS).toISOString();
  const { data } = await supabase
    .from("platform_alerts_log")
    .select("id")
    .eq("function_name", functionName)
    .eq("alert_type", "ef_failure_pending")
    .gte("sent_at", cutoff)
    .limit(1);
  return (data?.length ?? 0) > 0;
}

async function logPendingFailure(
  supabase: SupabaseClient<any, "public", any>,
  functionName: string,
  errorText: string,
): Promise<void> {
  try {
    await supabase.from("platform_alerts_log").insert({
      alert_type:    "ef_failure_pending",
      function_name: functionName,
      message:       `1st-strike failure suppressed (2-strikes gate): ${errorText}`,
      sent_at:       new Date().toISOString(),
    });
  } catch (err) {
    console.error("[platform-health-check] Failed to log pending failure:", err);
  }
}

/**
 * Auto-acknowledge open ef_failure_pending entries for a function (May 6, 2026 — ClickUp 86e18dv22).
 * Called when a function confirms healthy (200 OK). This prevents transient 1st-strike
 * entries from accumulating noise in the alerts table.
 *
 * IMPORTANT: Only ef_failure_pending (1st-strike) is auto-acknowledged.
 * ef_failure_alert (2nd-strike) entries are NOT touched and must remain visible
 * until manually acknowledged by an operator.
 */
async function autoAckPendingFailures(
  supabase: SupabaseClient<any, "public", any>,
  functionName: string,
): Promise<void> {
  try {
    const { error: ackError } = await supabase
      .from("platform_alerts_log")
      // update-no-select-ok: gh-2105 decision b -- no pending 1st-strike alert rows is the normal, expected state on a healthy check.
      .update({ acknowledged_at: new Date().toISOString() })
      .eq("function_name", functionName)
      .eq("alert_type", "ef_failure_pending")
      .is("acknowledged_at", null);

    if (ackError) {
      console.error(`[auto-ack] error for ${functionName}:`, ackError.message);
    } else {
      console.log(`[auto-ack] acknowledged pending 1st-strike entries for ${functionName}`);
    }
  } catch (err) {
    console.error(`[auto-ack] exception for ${functionName}:`, err);
  }
}

/**
 * 2-strikes gate for cron-staleness / cron-error checks (added Aug 2026 —
 * GitHub #551, per R-097 Bridge ruling posted 2026-08-10 on the issue).
 * Mirrors hasPendingFailure/logPendingFailure/autoAckPendingFailures above
 * (Phase 1's ef_failure_pending pattern), replicated rather than shared so
 * a bug in one phase's gate can't affect the other. Uses its own alert_type
 * ("cron_failure_pending") and the same TWO_STRIKES_WINDOW_MS window.
 *
 * IMPORTANT: this gate applies to Phase 2 (staleness/error-status checks on
 * cron_health rows) ONLY. Per the Bridge ruling, it must NOT be applied to
 * Phase 3's public-path availability probes themselves — an availability
 * probe delaying a real outage signal by a full cron cycle to avoid a false
 * page is the wrong trade; Phase 3 uses an in-run retry instead (see
 * probePublicPath below). The 2-strikes trade is correct for staleness
 * checks on a fixed cron cadence, where a single missed tick is far more
 * likely to be noise than an outage.
 */
async function hasPendingCronFailure(
  supabase: SupabaseClient<any, "public", any>,
  jobName: string,
): Promise<boolean> {
  const cutoff = new Date(Date.now() - TWO_STRIKES_WINDOW_MS).toISOString();
  const { data } = await supabase
    .from("platform_alerts_log")
    .select("id")
    .eq("function_name", jobName)
    .eq("alert_type", "cron_failure_pending")
    .gte("sent_at", cutoff)
    .limit(1);
  return (data?.length ?? 0) > 0;
}

async function logPendingCronFailure(
  supabase: SupabaseClient<any, "public", any>,
  jobName: string,
  errorText: string,
): Promise<void> {
  try {
    await supabase.from("platform_alerts_log").insert({
      alert_type:    "cron_failure_pending",
      function_name: jobName,
      message:       `1st-strike cron failure suppressed (2-strikes gate): ${errorText}`,
      sent_at:       new Date().toISOString(),
    });
  } catch (err) {
    console.error("[platform-health-check] Failed to log pending cron failure:", err);
  }
}

async function autoAckPendingCronFailures(
  supabase: SupabaseClient<any, "public", any>,
  jobName: string,
): Promise<void> {
  try {
    const { error: ackError } = await supabase
      .from("platform_alerts_log")
      // update-no-select-ok: gh-2105 decision b -- no pending 1st-strike cron alert rows is the normal, expected state on a healthy check.
      .update({ acknowledged_at: new Date().toISOString() })
      .eq("function_name", jobName)
      .eq("alert_type", "cron_failure_pending")
      .is("acknowledged_at", null);

    if (ackError) {
      console.error(`[auto-ack-cron] error for ${jobName}:`, ackError.message);
    } else {
      console.log(`[auto-ack-cron] acknowledged pending 1st-strike entries for ${jobName}`);
    }
  } catch (err) {
    console.error(`[auto-ack-cron] exception for ${jobName}:`, err);
  }
}

// =============================================================================
// PHASE 1 — Edge Function health pings
// =============================================================================

interface PingResult {
  functionName: string;
  status:       "ok" | "error" | "timeout";
  httpStatus?:  number;
  error?:       string;
}

async function pingEdgeFunction(
  supabaseUrl: string,
  serviceRoleKey: string,
  functionName: string,
): Promise<PingResult> {
  const url = `${supabaseUrl}/functions/v1/${functionName}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method:  "POST",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${serviceRoleKey}`,
      },
      body:   JSON.stringify({ health_check: true }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.status === 200) {
      return { functionName, status: "ok", httpStatus: res.status };
    }
    return {
      functionName,
      status:     "error",
      httpStatus: res.status,
      error:      `HTTP ${res.status}`,
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isTimeout = err instanceof DOMException && err.name === "AbortError";
    return {
      functionName,
      status: isTimeout ? "timeout" : "error",
      error:  isTimeout ? "Timeout after 5s" : String(err),
    };
  }
}

async function runEdgeFunctionPings(
  supabaseUrl: string,
  serviceRoleKey: string,
  supabase: SupabaseClient<any, "public", any>,
  mailgunApiKey: string,
  mailgunDomain: string,
): Promise<{ pinged: number; alertsFired: number; results: PingResult[] }> {
  const results = await Promise.all(
    EDGE_FUNCTIONS_TO_PING.map((fn) => pingEdgeFunction(supabaseUrl, serviceRoleKey, fn)),
  );

  let alertsFired = 0;

  for (const result of results) {
    const cronKey = `ef-${result.functionName}`;

    // Record result in cron_health (reuses the existing monitoring table)
    try {
      await supabase.rpc("record_cron_health", {
        p_job_name: cronKey,
        p_status:   result.status === "ok" ? "success" : "error",
        p_error:    result.error ?? null,
      });
    } catch (err) {
      console.warn(`[platform-health-check] cron_health write failed for ${cronKey}:`, err);
    }

    // If function is healthy, auto-acknowledge any pending 1st-strike entries
    // (May 6, 2026 — ClickUp 86e18dv22)
    if (result.status === "ok") {
      await autoAckPendingFailures(supabase, result.functionName);
    }

    // Fire alert if not ok — gated by 2-strikes (Apr 30, 2026, ClickUp 86e15mcmw)
    if (result.status !== "ok") {
      const errorText = result.error ?? `HTTP ${result.httpStatus ?? "?"}`;
      const isSecondStrike = await hasPendingFailure(supabase, result.functionName);

      if (!isSecondStrike) {
        // 1st-strike: log pending row, suppress email. The next cron tick
        // (~15 min) will either find this pending row and escalate, or skip
        // because the function recovered.
        await logPendingFailure(supabase, result.functionName, errorText);
        console.log(
          `[platform-health-check] 1st-strike (suppressed) for ${result.functionName}: ${errorText}`,
        );
      } else {
        // 2nd-strike: fire the real alert.
        const { subject, message } = efSilentFailureAlert(result, formatDualTimestamp(new Date()));

        const { alerted } = await fireAlert(
          supabase, mailgunApiKey, mailgunDomain,
          "ef_silent_failure", result.functionName, subject, message,
        );
        if (alerted) alertsFired++;
      }
    }
  }

  return { pinged: results.length, alertsFired, results };
}

// =============================================================================
// PHASE 2 — Cron job staleness detection
// =============================================================================

interface StalenessResult {
  jobName:  string;
  status:   "ok" | "stale" | "error_status" | "missing";
  lastRunAt?: string;
  ageMs?:   number;
}

async function runStalenessCheck(
  supabase: SupabaseClient<any, "public", any>,
  mailgunApiKey: string,
  mailgunDomain: string,
): Promise<{ checked: number; alertsFired: number; results: StalenessResult[] }> {
  // Fetch all cron_health rows (non-EF rows only — EF rows handled above)
  const { data: rows, error } = await supabase
    .from("cron_health")
    .select("job_name, last_run_at, last_run_status, last_error")
    .not("job_name", "like", "ef-%");

  if (error) {
    console.error("[platform-health-check] cron_health fetch error:", error);
    return { checked: 0, alertsFired: 0, results: [] };
  }

  const rowMap = new Map((rows ?? []).map((r: { job_name: string; last_run_at: string; last_run_status: string; last_error: string | null }) => [r.job_name, r]));
  const now    = Date.now();
  const results: StalenessResult[] = [];
  let alertsFired = 0;

  for (const [jobName, thresholdMs] of Object.entries(CRON_STALENESS_THRESHOLDS)) {
    const row = rowMap.get(jobName);

    // Job has never run (no row yet) — only alert if threshold has been long exceeded
    // (i.e., we allow 2× the threshold for brand-new jobs that may not have a first run yet)
    if (!row) {
      results.push({ jobName, status: "missing" });
      continue; // Not yet alarmed — missing row = job hasn't run once yet
    }

    const lastRunAt  = row.last_run_at;
    const lastStatus = row.last_run_status;
    const lastError  = row.last_error;
    const ageMs      = lastRunAt ? now - new Date(lastRunAt).getTime() : Infinity;

    // Immediate alert if last run errored — gated by 2-strikes (#551)
    if (lastStatus === "error") {
      results.push({ jobName, status: "error_status", lastRunAt, ageMs });

      const isSecondStrike = await hasPendingCronFailure(supabase, jobName);
      if (!isSecondStrike) {
        // 1st-strike: log pending row, suppress email. The next cron tick
        // (~15 min) will either find this pending row and escalate, or skip
        // because the job recovered.
        await logPendingCronFailure(supabase, jobName, lastError ?? "last run status = error");
        console.log(
          `[platform-health-check] 1st-strike cron error (suppressed) for ${jobName}: ${lastError ?? "unknown error"}`,
        );
        continue;
      }

      const { subject, message } = cronErrorAlert(jobName, lastRunAt, lastError, formatDualTimestamp(new Date()));

      const { alerted } = await fireAlert(
        supabase, mailgunApiKey, mailgunDomain,
        "cron_error", jobName, subject, message,
      );
      if (alerted) alertsFired++;
      continue;
    }

    // Alert if stale — gated by 2-strikes (#551)
    if (ageMs > thresholdMs) {
      // WRITER-GAP DIAGNOSTIC: if a self-reporting job (one not written by this function's
      // Phase 1 or Phase 3) is stale, the most likely cause is that the job's EF no longer
      // calls record_cron_health(). Check the job's EF for that call before investigating
      // the cron schedule itself. (86e194gtz — 2026-05-07)
      console.warn(
        `[platform-health-check] STALE: ${jobName} — age ${Math.round(ageMs / 60000)}min ` +
        `(threshold ${Math.round(thresholdMs / 60000)}min). ` +
        `If this is a self-reporting job, verify it calls record_cron_health() on success.`
      );
      results.push({ jobName, status: "stale", lastRunAt, ageMs });

      const thresholdHuman = thresholdMs >= 3600000
        ? `${Math.round(thresholdMs / 3600000)} hours`
        : `${Math.round(thresholdMs / 60000)} minutes`;

      const isSecondStrike = await hasPendingCronFailure(supabase, jobName);
      if (!isSecondStrike) {
        await logPendingCronFailure(
          supabase, jobName,
          `stale — age ${Math.round(ageMs / 60000)}min (threshold ${thresholdHuman})`,
        );
        console.log(
          `[platform-health-check] 1st-strike stale (suppressed) for ${jobName}: age ${Math.round(ageMs / 60000)}min`,
        );
        continue;
      }

      const { subject, message } = cronStalenessAlert(jobName, lastRunAt, ageMs, thresholdHuman, formatDualTimestamp(new Date()));

      const { alerted } = await fireAlert(
        supabase, mailgunApiKey, mailgunDomain,
        "cron_staleness", jobName, subject, message,
      );
      if (alerted) alertsFired++;
      continue;
    }

    // Recovered / healthy — auto-acknowledge any pending 1st-strike entries (#551)
    await autoAckPendingCronFailures(supabase, jobName);
    results.push({ jobName, status: "ok", lastRunAt, ageMs });
  }

  return { checked: Object.keys(CRON_STALENESS_THRESHOLDS).length, alertsFired, results };
}


// =============================================================================
// PHASE 3 — Public path availability probe
// =============================================================================

const PUBLIC_PATHS: Array<{ url: string; jobName: string; expectedBody: string }> = [
  {
    url:          "https://otterquote.com/",
    jobName:      "public-path-home",
    expectedBody: "Otter Quotes | Contractors Compete",
  },
  {
    // otterquote.com/get-started.html 301s to the React app shell at
    // app.otterquote.com/get-started (intentional, #955). fetch() follows
    // the redirect and returns 200, but the shell is client-rendered — the
    // old "Get Started" copy is never in the raw HTML, so it never matched
    // and false-paged hourly (#980). The <title> tag IS server-rendered and
    // stable, so assert on that instead.
    url:          "https://otterquote.com/get-started.html",
    jobName:      "public-path-get-started",
    expectedBody: "Otter Quotes App",
  },
];

const PUBLIC_PATH_TIMEOUT_MS = 10000; // 10s — external fetch, more generous than internal EF ping

// In-run retry (added Aug 2026 — GitHub #551, per R-097 Bridge ruling 2026-08-10):
// a lone 10s timeout/error from one vantage point must not page. Rather than a
// cross-tick 2-strikes gate (which the Bridge ruling reserved for Phase 2
// staleness checks — an availability probe should not delay a real-outage
// signal by a full ~15min cron cycle), Phase 3 retries once in-run after a
// short delay before recording a failure at all.
const PUBLIC_PATH_RETRY_DELAY_MS = 5000; // 5s

interface PublicPathResult {
  path:    string;
  jobName: string;
  status:  "ok" | "error" | "timeout";
  error?:  string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function attemptPublicPathFetch(
  url: string,
  jobName: string,
  expectedBody: string,
): Promise<PublicPathResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PUBLIC_PATH_TIMEOUT_MS);

  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (res.status !== 200) {
      return { path: url, jobName, status: "error", error: `HTTP ${res.status}` };
    }

    const body = await res.text();
    if (!body.includes(expectedBody)) {
      return {
        path:    url,
        jobName,
        status:  "error",
        error:   `Body missing expected string: "${expectedBody}"`,
      };
    }

    return { path: url, jobName, status: "ok" };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isTimeout = err instanceof DOMException && err.name === "AbortError";
    return {
      path:    url,
      jobName,
      status:  isTimeout ? "timeout" : "error",
      error:   isTimeout ? "Timeout after 10s" : String(err),
    };
  }
}

/**
 * Probe a public path, retrying once (after a short delay) before recording
 * a failure. This is the in-run alternative to a 2-strikes gate for Phase 3
 * (#551) — a single transient blip from this vantage point (e.g. the
 * 2026-07-12 #527 incident, where BetterStack's independent checks and the
 * probes immediately before/after this one all stayed green) is absorbed
 * here instead of firing an alert or even being recorded as an error tick.
 */
async function probePublicPath(
  url: string,
  jobName: string,
  expectedBody: string,
): Promise<PublicPathResult> {
  const first = await attemptPublicPathFetch(url, jobName, expectedBody);
  if (first.status === "ok") {
    return first;
  }

  console.log(
    `[platform-health-check] ${jobName} failed first attempt (${first.error ?? first.status}); ` +
    `retrying once after ${PUBLIC_PATH_RETRY_DELAY_MS}ms before recording a failure.`,
  );
  await sleep(PUBLIC_PATH_RETRY_DELAY_MS);
  return attemptPublicPathFetch(url, jobName, expectedBody);
}

async function runPublicPathProbes(
  supabase: SupabaseClient<any, "public", any>,
  mailgunApiKey: string,
  mailgunDomain: string,
): Promise<{ probed: number; alertsFired: number; results: PublicPathResult[] }> {
  const results = await Promise.all(
    PUBLIC_PATHS.map(({ url, jobName, expectedBody }) =>
      probePublicPath(url, jobName, expectedBody),
    ),
  );

  let alertsFired = 0;

  for (const result of results) {
    // Write to cron_health — Phase 2 staleness check will also cover these going forward
    try {
      await supabase.rpc("record_cron_health", {
        p_job_name: result.jobName,
        p_status:   result.status === "ok" ? "success" : "error",
        p_error:    result.error ?? null,
      });
    } catch (err) {
      console.warn(`[platform-health-check] cron_health write failed for ${result.jobName}:`, err);
    }

    if (result.status !== "ok") {
      const { subject, message } = publicPathFailureAlert(result, formatDualTimestamp(new Date()));

      const { alerted } = await fireAlert(
        supabase, mailgunApiKey, mailgunDomain,
        "public_path_failure", result.jobName, subject, message,
      );
      if (alerted) alertsFired++;
    }
  }

  return { probed: PUBLIC_PATHS.length, alertsFired, results };
}

/**
 * Phase 4 (gh-1825): SMS final-delivery-status observability.
 *
 * `send-sms` reports `status: "sent"` on Twilio's initial API acceptance
 * only — it never reads the final carrier delivery status, so a carrier
 * rejection (e.g. the account's current toll-free-unverified 30032 errors,
 * #1825) is invisible to us. This phase pulls the most recent Twilio
 * messages directly (no dependency on our own logging — the alarm must
 * work even before any log/migration lands, per #1825's code-half plan)
 * and alarms via the SAME `fireAlert` path Phases 1-3 already use, rather
 * than inventing a new alert surface.
 *
 * Tier 3a (CTO ruling, #1825 comment 5583955467): read-only observability,
 * changes no send behaviour, sends no SMS.
 *
 * Soft-fails (returns zero-effect result, does not throw and does not
 * block Phases 1-3) if TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN are not
 * configured in this function's env, or if the Twilio call itself fails —
 * an observability check must not become a new source of alert noise or
 * cron failure.
 */
async function runSmsDeliveryCheck(
  supabase: SupabaseClient<any, "public", any>,
  mailgunApiKey: string,
  mailgunDomain: string,
): Promise<{ checked: number; alertsFired: number; consecutiveUndelivered: number; skipped?: string }> {
  const accountSid = Deno.env.get("TWILIO_ACCOUNT_SID");
  const authToken = Deno.env.get("TWILIO_AUTH_TOKEN");

  if (!accountSid || !authToken) {
    console.warn("[platform-health-check] Phase 4 (SMS delivery): skipped, TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN not set");
    return { checked: 0, alertsFired: 0, consecutiveUndelivered: 0, skipped: "twilio-creds-not-configured" };
  }

  let messages: TwilioMessageRow[];
  try {
    // Messages.json (NOT Accounts/{sid}.json, which returns the auth token
    // in cleartext) lists this account's messages newest-first by default.
    const basicAuth = btoa(`${accountSid}:${authToken}`);
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json?PageSize=${SMS_MESSAGES_PAGE_SIZE}`,
      { headers: { Authorization: `Basic ${basicAuth}` } },
    );
    if (!res.ok) {
      console.error("[platform-health-check] Phase 4 (SMS delivery): Twilio Messages.json failed:", res.status);
      return { checked: 0, alertsFired: 0, consecutiveUndelivered: 0, skipped: `twilio-http-${res.status}` };
    }
    const data = await res.json();
    messages = (data.messages ?? [])
      .filter((m: TwilioMessageRow) => (m.direction ?? "").startsWith("outbound"));
  } catch (err) {
    console.error("[platform-health-check] Phase 4 (SMS delivery): Twilio fetch threw:", err);
    return { checked: 0, alertsFired: 0, consecutiveUndelivered: 0, skipped: "twilio-fetch-error" };
  }

  const result = findConsecutiveUndelivered(messages, SMS_CONSECUTIVE_UNDELIVERED_THRESHOLD);
  let alertsFired = 0;

  if (result.alarmed) {
    const { subject, message } = smsUndeliveredAlert(result, SMS_CONSECUTIVE_UNDELIVERED_THRESHOLD, formatDualTimestamp(new Date()));

    const { alerted } = await fireAlert(
      supabase, mailgunApiKey, mailgunDomain,
      "sms_consecutive_undelivered", "send-sms", subject, message,
    );
    if (alerted) alertsFired++;
  }

  return {
    checked: messages.length,
    alertsFired,
    consecutiveUndelivered: result.consecutiveCount,
  };
}

/**
 * Phase 5 (gh-2154/gh-2223, PR #2237 REVIEW:FAIL 5850688286 defect D2):
 * register_partner_global budget alerting.
 *
 * Reads the ALLOWED (`NOT blocked`) `register_partner_global` call counts
 * for the last hour and the last rolling 24h directly from `rate_limits`
 * (the same table/columns `check_rate_limit()` itself counts against — see
 * the migration this replaces, gh2154_register_partner_rate_limit_fix.sql),
 * and the bucket's current limits from `rate_limit_config`. Pure threshold
 * logic is in register-partner-budget-check.ts (unit-tested there); this
 * function only does the DB read and the fireAlert() call, exactly the
 * shape Phase 4 already established for gh-1825.
 *
 * Soft-fails (returns zero-effect result, does not throw, does not block
 * any other phase) if the config row is missing/disabled or either read
 * errors — an observability check must not become a new source of cron
 * failure.
 */
async function runRegisterPartnerBudgetCheck(
  supabase: SupabaseClient<any, "public", any>,
  mailgunApiKey: string,
  mailgunDomain: string,
): Promise<{ checked: boolean; alertsFired: number; hourCount: number; dayCount: number; skipped?: string }> {
  const { data: config, error: configError } = await supabase
    .from("rate_limit_config")
    .select("max_per_hour, max_per_day, enabled")
    .eq("function_name", "register_partner_global")
    .maybeSingle() as { data: { max_per_hour: number; max_per_day: number; enabled: boolean } | null; error: { message: string } | null };

  if (configError || !config) {
    console.warn("[platform-health-check] Phase 5 (register_partner budget): no config row, skipping:", configError?.message);
    return { checked: false, alertsFired: 0, hourCount: 0, dayCount: 0, skipped: "no-config-row" };
  }
  if (!config.enabled) {
    return { checked: false, alertsFired: 0, hourCount: 0, dayCount: 0, skipped: "bucket-disabled" };
  }

  const hourCutoff = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const dayCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const [{ count: hourCount, error: hourError }, { count: dayCount, error: dayError }] = await Promise.all([
    supabase
      .from("rate_limits")
      .select("id", { count: "exact", head: true })
      .eq("function_name", "register_partner_global")
      .is("caller_id", null)
      .eq("blocked", false)
      .gte("called_at", hourCutoff),
    supabase
      .from("rate_limits")
      .select("id", { count: "exact", head: true })
      .eq("function_name", "register_partner_global")
      .is("caller_id", null)
      .eq("blocked", false)
      .gte("called_at", dayCutoff),
  ]);

  if (hourError || dayError) {
    console.error("[platform-health-check] Phase 5 (register_partner budget): rate_limits read failed:", hourError ?? dayError);
    return { checked: false, alertsFired: 0, hourCount: 0, dayCount: 0, skipped: "rate-limits-read-error" };
  }

  const alert = evaluateRegisterPartnerGlobalBudget(
    { hourCount: hourCount ?? 0, dayCount: dayCount ?? 0 },
    { maxPerHour: config.max_per_hour, maxPerDay: config.max_per_day },
  );

  let alertsFired = 0;
  if (alert) {
    // Nit (REVIEW 5850926064): earlier drafts appended the same
    // "Resolve this alert at: .../admin-contractors.html" link Phases 1-4
    // use, but that admin panel has no view for rate-limit-config buckets
    // -- it doesn't help resolve THIS alert, so it's dropped here rather
    // than copied by habit.
    const message = registerPartnerBudgetMessage(alert.message, formatDualTimestamp(new Date()));

    const { alerted } = await fireAlert(
      supabase, mailgunApiKey, mailgunDomain,
      alert.alertType, alert.functionName, alert.subject, message,
    );
    if (alerted) alertsFired++;
  }

  return { checked: true, alertsFired, hourCount: hourCount ?? 0, dayCount: dayCount ?? 0 };
}

/**
 * Phase 6 (gh-3586): quotes filed without a fee_acceptances row (D-214 evidence gap). READ-ONLY.
 * Pure rule in fee-acceptance-gap-check.ts. Reads quotes (paged) then fee_acceptances.bid_id for those quotes (chunked), runs the rule,
 * and calls fireAlert(). includeTest is true only when the caller's POST body sets fee_gap_include_test (the planted-case proof).
 * Soft-fails (never throws, never blocks another phase) on any read error.
 */
async function runFeeAcceptanceGapCheck(
  supabase: SupabaseClient<any, "public", any>,
  mailgunApiKey: string,
  mailgunDomain: string,
  includeTest: boolean,
): Promise<{ checked: boolean; alertsFired: number; count: number; skipped?: string }> {
  const since = Deno.env.get("FEE_GAP_SINCE") || FEE_GAP_DEFAULT_SINCE;
  const opts = { since, graceMinutes: FEE_GAP_DEFAULT_GRACE_MINUTES, includeTest };
  const graceCutoff = new Date(Date.now() - opts.graceMinutes * 60_000).toISOString();
  const PAGE = 1000;
  const quotes: QuoteRow[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase
      .from("quotes")
      .select("id, claim_id, contractor_id, created_at, status, bid_status, is_test, is_auto_bid, renewed_from_quote_id")
      .gte("created_at", since)
      .is("renewed_from_quote_id", null)
      .lte("created_at", graceCutoff)
      .or("is_auto_bid.is.null,is_auto_bid.eq.false")
      .order("created_at", { ascending: true })
      .range(from, from + PAGE - 1);
    if (!includeTest) q = q.or("is_test.is.null,is_test.eq.false");
    const { data, error } = await q as { data: QuoteRow[] | null; error: { message: string } | null };
    if (error) {
      console.error("[platform-health-check] Phase 6 (fee acceptance gap): quotes read failed:", error.message);
      return { checked: false, alertsFired: 0, count: 0, skipped: "quotes-read-error" };
    }
    quotes.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }

  const accepted = new Set<string>(); // rows with rescinded_at IS NULL (gh-3755)
  const rescinded = new Set<string>(); // rows with rescinded_at set: cover only a bid that is no longer live
  const CHUNK = 150; // keeps the in.(...) URL well under PostgREST/proxy limits
  for (let i = 0; i < quotes.length; i += CHUNK) {
    const ids = quotes.slice(i, i + CHUNK).map((r) => r.id);
    const { data, error } = await supabase
      .from("fee_acceptances")
      .select("bid_id, rescinded_at")
      .in("bid_id", ids) as { data: { bid_id: string; rescinded_at: string | null }[] | null; error: { message: string } | null };
    if (error) {
      console.error("[platform-health-check] Phase 6 (fee acceptance gap): fee_acceptances read failed:", error.message);
      return { checked: false, alertsFired: 0, count: 0, skipped: "fee-acceptances-read-error" };
    }
    const part = partitionAcceptanceRows(data ?? []);
    for (const id of part.accepted) accepted.add(id);
    for (const id of part.rescinded) rescinded.add(id);
  }

  const result = findQuotesMissingAcceptance(quotes, accepted, opts, rescinded);
  const alert = evaluateFeeAcceptanceGap(result, includeTest);
  // Standing-gap throttle (gh-3586 review): newest log row of this type, acknowledged or not. A read error counts as "never alerted".
  const { data: lastRows } = await supabase
    .from("platform_alerts_log")
    .select("sent_at")
    .eq("function_name", FEE_GAP_FUNCTION_NAME)
    .eq("alert_type", FEE_GAP_ALERT_TYPE)
    .order("sent_at", { ascending: false })
    .limit(1) as { data: { sent_at: string }[] | null };
  const throttle = shouldAlertOnGap(result, lastRows?.[0]?.sent_at ?? null, { graceMinutes: opts.graceMinutes, force: includeTest });
  let alertsFired = 0;
  if (alert && throttle.alert) {
    const message = `${alert.message}
Checked at: ${formatDualTimestamp(new Date())}
This is an automated alert from OtterQuote platform monitoring (gh-3586).`;
    const { alerted } = await fireAlert(supabase, mailgunApiKey, mailgunDomain, alert.alertType, alert.functionName, alert.subject, message);
    if (alerted) alertsFired++;
  }
  return { checked: true, alertsFired, count: result.count };
}

/**
 * Phase 7 (gh-1759): a charged platform fee with no stored Stripe charge id. READ-ONLY, INTERNAL ONLY.
 * Forward guard from the issue's closes-on: claims with platform_fee_charged IS TRUE AND platform_fee_stripe_id IS NULL,
 * is_test excluded, must stay 0. Pure rule in charged-fee-no-charge-id-check.ts; alerts the owner via the EXISTING fireAlert()
 * (Mailgun to ALERT_EMAIL + platform_alerts_log + its dedup) behind shouldAlertOnChargedFee (new claim id or daily reminder). Soft-fails (never throws, never blocks another phase).
 */
async function runChargedFeeChargeIdCheck(
  supabase: SupabaseClient<any, "public", any>,
  mailgunApiKey: string,
  mailgunDomain: string,
  includeTest: boolean,
): Promise<{ checked: boolean; alertsFired: number; count: number; skipped?: string }> {
  let q = supabase
    .from("claims")
    .select("id, created_at, platform_fee_charged, platform_fee_stripe_id, is_test")
    .eq("platform_fee_charged", true)
    .or("platform_fee_stripe_id.is.null,platform_fee_stripe_id.eq.") // NULL and '' (blank text is storable, no CHECK); a second .or() is ANDed with the is_test one
    .order("created_at", { ascending: true })
    .limit(1000);
  if (!includeTest) q = q.or("is_test.is.null,is_test.eq.false");
  const { data, error } = await q as { data: ClaimFeeRow[] | null; error: { message: string } | null };
  if (error) {
    console.error("[platform-health-check] Phase 7 (charged fee, no charge id): claims read failed:", error.message);
    return { checked: false, alertsFired: 0, count: 0, skipped: "claims-read-error" };
  }
  const result = findChargedFeesWithoutChargeId(data ?? [], includeTest);
  const alert = evaluateChargedFeeWithoutChargeId(result, includeTest);
  // Standing-condition throttle (review 7087416804): newest log row of this type, acknowledged or not. A read error counts as "never alerted".
  const { data: lastRows } = await supabase
    .from("platform_alerts_log")
    .select("sent_at, message")
    .eq("function_name", CHARGED_FEE_FUNCTION_NAME)
    .eq("alert_type", CHARGED_FEE_ALERT_TYPE)
    .order("sent_at", { ascending: false })
    .limit(1) as { data: { sent_at: string; message: string | null }[] | null };
  const throttle = shouldAlertOnChargedFee(result, lastRows?.[0] ?? null, { force: includeTest });
  let alertsFired = 0;
  if (alert && throttle.alert) {
    const message = `${alert.message}
Checked at: ${formatDualTimestamp(new Date())}
This is an automated internal alert from OtterQuote platform monitoring (gh-1759).`;
    const { alerted } = await fireAlert(supabase, mailgunApiKey, mailgunDomain, alert.alertType, alert.functionName, alert.subject, message);
    if (alerted) alertsFired++;
  }
  return { checked: true, alertsFired, count: result.count };
}

/**
 * Phase 8 (gh-3897): succeeded live measurement PaymentIntent (paid in the last 48h) with no hover_orders row. READ-ONLY, INTERNAL ONLY.
 * Deps (Stripe GET list, hover_orders read, delivered-alert dedupe, degraded alerts) live in measurement-pi-backstop-check.ts.
 * The alert uses the existing sendMailgunAlert + platform_alerts_log directly rather than fireAlert(): fireAlert() logs the row
 * even when the email failed and dedupes only on (function_name, alert_type) for 15 min, so it cannot give per-PaymentIntent,
 * delivery-aware dedupe without changing its behaviour for every other caller. Soft-fails, never throws.
 */
async function runMeasurementPiBackstopPhase(
  supabase: SupabaseClient<any, "public", any>,
  mailgunApiKey: string,
  mailgunDomain: string,
): Promise<{ checked: boolean; alertsFired: number; orphans: number; degraded: string[]; truncated: boolean }> {
  const r = await runMeasurementPiBackstop(makeBackstopDeps({
    sb: supabase,
    stripeKey: Deno.env.get("STRIPE_SECRET_KEY"),
    sendEmail: (subject, body) => sendMailgunAlert(mailgunApiKey, mailgunDomain, subject,
      `${body}\nChecked at: ${formatDualTimestamp(new Date())}\nThis is an automated internal alert from OtterQuote platform monitoring (gh-3897).`),
  }));
  return { checked: r.degraded.every((d) => d === "read-error" || d === "send-failed" || d === "unknown-success-time"), alertsFired: r.alertsFired, orphans: r.orphans, degraded: r.degraded, truncated: r.truncated };
}

// =============================================================================
// MAIN HANDLER
// =============================================================================

// gh-3586: exported (with env and client injection) so caller-gate.test.ts can drive the REAL
// handler; serve() is guarded by import.meta.main, which the Edge runtime sets for the entry file
// (gh-2309 / gh-3104 precedent).
export async function handler(
  req: Request,
  getEnv: GetEnv = (n) => Deno.env.get(n),
  makeClient: typeof createClient = createClient,
): Promise<Response> {
  const corsHeaders = buildCorsHeaders(req);

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  // ── Environment ────────────────────────────────────────────────────────────
  const supabaseUrl    = getEnv("SUPABASE_URL")!;
  const serviceKey     = getEnv("SUPABASE_SERVICE_ROLE_KEY")!;
  const mailgunApiKey  = getEnv("MAILGUN_API_KEY")!;
  const mailgunDomain  = getEnv("MAILGUN_DOMAIN")!;

  if (!supabaseUrl || !serviceKey || !mailgunApiKey || !mailgunDomain) {
    console.error("[platform-health-check] Missing required env vars");
    return jsonResponse({ error: "Server configuration error" }, 500, corsHeaders);
  }

  // ── Caller-identity gate (gh-1600) ──────────────────────────────────────────
  // Reject before Phase 1 starts unless the caller presents the service-role
  // bearer — matching exactly what cron.job's platform-health-check-cron entry
  // sends in prod (verified live, see gh-1600 evidence). This function pings
  // other Edge Functions and writes cron_health / platform_alerts_log rows, so
  // an anonymous caller must not be able to trigger those side effects.
  // gh-3586: the comparison is now the shared service-only gate (caller-gate.ts, the same file
  // process-bid-expirations / process-coi-reminders / notify-payout-pending use since gh-3104):
  // `Authorization: Bearer <k>` is accepted only when k equals, in constant time, the runtime
  // SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEYS.default (the project's current sb_secret_
  // key). Anon / publishable keys, user JWTs, the disabled legacy key (unless it is still the
  // runtime key) and anything else get the same 401 as before, before any client or I/O.
  const denied = serviceGate(req, getEnv, corsHeaders);
  if (denied) {
    console.warn("[platform-health-check] 401: called without the service bearer");
    return denied;
  }

  const supabase = makeClient(supabaseUrl, serviceKey);
  const startedAt = Date.now();

  console.log("[platform-health-check] Starting run at", new Date().toISOString());

  // ── Phase 1: Edge Function health pings ────────────────────────────────────
  const phase1 = await runEdgeFunctionPings(
    supabaseUrl, serviceKey, supabase, mailgunApiKey, mailgunDomain,
  );

  // ── Phase 3: Public path probes ─────────────────────────────────────────────
  // Runs BEFORE Phase 2 (#551): Phase 2's staleness/error-status check reads
  // cron_health, which Phase 3 also writes for the public-path-* job names.
  // Running Phase 3 first means Phase 2 sees this tick's fresh result instead
  // of re-alerting on a stale/error row that Phase 3 is about to flip back to
  // success seconds later (the root cause of #527 reading as a "15-minute
  // outage" when it was a single failed probe cycle).
  const phase3 = await runPublicPathProbes(supabase, mailgunApiKey, mailgunDomain);

  // ── Phase 2: Cron job staleness ────────────────────────────────────────────
  const phase2 = await runStalenessCheck(supabase, mailgunApiKey, mailgunDomain);

  // ── Phase 4: SMS final-delivery-status check (gh-1825) ──────────────────────
  // Independent of Phases 1-3 (different data source, own soft-fail path) —
  // ordering relative to them does not matter.
  const phase4 = await runSmsDeliveryCheck(supabase, mailgunApiKey, mailgunDomain);

  // ── Phase 5: register_partner_global budget check (gh-2154/gh-2223 D2) ──────
  // Independent of Phases 1-4 (own data source, own soft-fail path).
  const phase5 = await runRegisterPartnerBudgetCheck(supabase, mailgunApiKey, mailgunDomain);

  // ── Phase 6: quotes without a fee_acceptances row (gh-3586) ────────────────
  // Read-only, own soft-fail path. The service-role gate above already ran; the body flag is honoured only past it.
  let feeGapIncludeTest = false;
  try {
    const body = await req.clone().json();
    feeGapIncludeTest = body?.fee_gap_include_test === true;
  } catch { /* no/invalid body: the cron sends none */ }
  const phase6 = await runFeeAcceptanceGapCheck(supabase, mailgunApiKey, mailgunDomain, feeGapIncludeTest);

  // ── Phase 7: charged platform fee with no stored charge id (gh-1759) ───────
  // Read-only, internal-only, own soft-fail path. Reuses the Phase 6 proof flag so a planted test claim can exercise it.
  const phase7 = await runChargedFeeChargeIdCheck(supabase, mailgunApiKey, mailgunDomain, feeGapIncludeTest);

  // ── Phase 8: succeeded measurement PaymentIntent with no hover_orders row (gh-3897) ──
  // Read-only, internal-only, own soft-fail path.
  const phase8 = await runMeasurementPiBackstopPhase(supabase, mailgunApiKey, mailgunDomain);

  const elapsed = Date.now() - startedAt;

  const result = {
    pingedFunctions:    phase1.pinged,
    efAlertsCount:      phase1.alertsFired,
    efResults:          phase1.results.map((r) => ({ fn: r.functionName, status: r.status, err: r.error })),
    checkedCronJobs:    phase2.checked,
    cronAlertsCount:    phase2.alertsFired,
    cronResults:        phase2.results,
    probedPaths:        phase3.probed,
    pathAlertsCount:    phase3.alertsFired,
    pathResults:        phase3.results,
    smsChecked:         phase4.checked,
    smsAlertsCount:     phase4.alertsFired,
    smsConsecutiveUndelivered: phase4.consecutiveUndelivered,
    smsSkipped:         phase4.skipped ?? null,
    registerPartnerBudgetChecked: phase5.checked,
    registerPartnerBudgetAlertsCount: phase5.alertsFired,
    registerPartnerBudgetHourCount: phase5.hourCount,
    registerPartnerBudgetDayCount: phase5.dayCount,
    registerPartnerBudgetSkipped: phase5.skipped ?? null,
    feeAcceptanceGapChecked: phase6.checked,
    feeAcceptanceGapAlertsCount: phase6.alertsFired,
    feeAcceptanceGapCount: phase6.count,
    feeAcceptanceGapSkipped: phase6.skipped ?? null,
    chargedFeeNoChargeIdChecked: phase7.checked,
    chargedFeeNoChargeIdAlertsCount: phase7.alertsFired,
    chargedFeeNoChargeIdCount: phase7.count,
    chargedFeeNoChargeIdSkipped: phase7.skipped ?? null,
    measurementPiBackstopChecked: phase8.checked,
    measurementPiBackstopAlertsCount: phase8.alertsFired,
    measurementPiBackstopOrphans: phase8.orphans,
    measurementPiBackstopDegraded: phase8.degraded,
    measurementPiBackstopTruncated: phase8.truncated,
    totalAlerts:        phase1.alertsFired + phase2.alertsFired + phase3.alertsFired + phase4.alertsFired + phase5.alertsFired + phase6.alertsFired + phase7.alertsFired + phase8.alertsFired,
    elapsedMs:          elapsed,
    ranAt:              new Date().toISOString(),
  };

  console.log("[platform-health-check] Run complete:", JSON.stringify(result));

  return jsonResponse(result, 200, corsHeaders);
}

if (import.meta.main) serve((req) => handler(req));
