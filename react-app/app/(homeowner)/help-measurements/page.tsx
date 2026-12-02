'use client';

/**
 * Homeowner Help-Measurements surface — /help-measurements (D-211 Phase 28, PR 2/2).
 * Behaviour-faithful React port of help-measurements.html (repo root).
 *
 * Auth-gated by the existing (homeowner) _shell HomeownerShell (active="dashboard"),
 * exactly like the sibling H5 color-selection / H7 help-estimate sub-pages — no auth or
 * launch-gate handling is re-implemented here.
 *
 * Layers:
 *   • Locked copy + pure builders: ./copy (MEASUREMENTS_COPY) + ./utils (PR 1/2 — IMPORTED).
 *   • Data + EF-backed mutations:  ./use-help-measurements-data (reads + the three
 *     Services.* calls against the UNCHANGED Edge Functions).
 *   • (gh-1873) The Stripe card form ./HoverPaymentForm is no longer mounted by this page.
 *     (gh-3858) ...unless NEXT_PUBLIC_MEASUREMENT_CHARGE_ENABLED is exactly 'true' (OFF by default, set nowhere in the repo):
 *     then ChargeStep below mounts it again, in place of the paused notice. Flag OFF = the paused notice, form unmounted.
 *
 * gh-1873 (Hover retirement): the paid vendor-report path (Path A: create a PaymentIntent, charge the card,
 * then call create-hover-order) was REMOVED with the measurement vendor. This page no longer creates a
 * PaymentIntent for the vendor report, mounts the card form or calls create-hover-order, so no homeowner
 * is charged for a report that cannot be delivered. The select view shows a "temporarily unavailable"
 * notice for the vendor report (HOVER_RETIRED_COPY) and offers the free Ask-Adjuster path (Path B), which
 * is unchanged. A resume pointer left in sessionStorage by an earlier visit (gh-951) is cleared on mount and
 * the homeowner is told to contact support (RESUME_COPY.unresolved) -- no Edge Function is called.
 *
 * Path B (Ask Adjuster, free): sendAdjusterEmail -> write entered adjuster fields back into the claim ONLY
 * where currently empty -> email success state.
 *
 * Intentional, flagged deltas from the static (see PR body):
 *   • Path B advances to the email SUCCESS STATE on send (per the brief WIRING + to surface
 *     PR-1's locked emailSuccess* copy). The static never activated #emailSuccessSection --
 *     it only flipped the button to '✓ Email Sent!' + a toast (dead success markup). The
 *     unrendered locked strings (emailSentButton, statusEmailSent) are kept in copy.ts.
 *   • The email-preview area renders ONLY the locked 'Loading...' placeholder. The static's
 *     updateEmailPreview() is called-but-never-defined and there is NO preview-body template
 *     in the file, so no body is fabricated (PR-1 utils.ts header documents this).
 *   • No-claim edge: the action requires a loaded claim and surfaces an error rather than
 *     fabricate a "sent" success (the static silently showed success with no DB write).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { HomeownerShell } from '../_shell/HomeownerShell';
import { useAuthReady } from '@/hooks/use-auth-ready';
import { MEASUREMENTS_COPY as M, CHARGE_STEP_COPY as CHARGE_COPY, MEASUREMENT_REFUSAL_COPY } from './copy';
import { isAdjusterFormValid, paymentIntentIdFromClientSecret, type MeasurementsUser } from './utils';
import {
  useHelpMeasurementsData,
  sendMeasurementRequest,
  requestMeasurementPaymentIntent,
  recordMeasurementOrder,
  isDefiniteNotCharged,
  type HelpMeasurementsData,
  type HelpMeasurementsClaimRow,
} from './use-help-measurements-data';
import { HoverPaymentForm, isStripeConfigured, ORDER_RETRY_COPY } from './HoverPaymentForm';
import { readHoverChargeRecord, saveHoverChargeRecord, clearHoverChargeRecord, type PendingHoverCharge } from './hover-charge-storage';
import { getVariant } from '@/lib/variant';
import { measurementChargeEnabled } from '@/lib/measurement-charge-flag';
import { track } from '@/lib/track';
import { supabase } from '@/lib/supabase';
import { linkPendingLeadOnce } from '@/lib/lead-capture';

/**
 * Operational copy with no static-port equivalent, so it lives here rather than in the verbatim-locked ./copy.ts.
 *
 * RESUME_COPY.unresolved: shown when an unfinished vendor-report order from an earlier visit (gh-951) is found. The page
 * cannot tell a homeowner who finished paying from one who did not, so it asserts neither: it asks the homeowner to contact
 * support, who verify the payment.
 *
 * HOVER_RETIRED_COPY (gh-1873): shown in place of the retired vendor-report card.
 */
export const RESUME_COPY = {
  unresolved:
    "We found an unfinished measurement order from your last visit. If you completed payment and don't see a confirmation, contact support with your claim number — we'll verify your payment and complete the order. If you did not finish paying, you can safely start over below.",
} as const;

export const HOVER_RETIRED_COPY = {
  title: 'Aerial Roof Report: temporarily unavailable',
  text:
    "We have paused ordering the Aerial Roof Report while we change how measurements are provided, so you will not be charged for it right now. You can still get your measurements by asking your insurance adjuster to send them. Choose that option below, and we will take care of the request.",
} as const;

// ── Top-level page ───────────────────────────────────────────────────────────────

export default function HelpMeasurementsPage() {
  return (
    <HomeownerShell active="dashboard">
      <style>{STYLES}</style>
      <Content />
    </HomeownerShell>
  );
}

function Content() {
  const { user } = useAuthReady();
  const userId = user?.id ?? null;
  const data = useHelpMeasurementsData(userId, true);

  // gh-2121 (S16) / PR #2163 REVIEW: FAIL fix (comment 5821864061, M1's
  // third Arm F scenario), 2026-09-24: an Arm F visitor who is ALREADY
  // signed in and lands on this page directly with a live `?lead=` never
  // goes through get-started/page.tsx's signUp() at all, so that call site
  // alone could never link them. This page is reached only once `user` is
  // resolved non-null (HomeownerShell's gate bounces anyone else away
  // before Content ever mounts), so it is exactly the right place to call
  // set_lead_converted for that path. linkPendingLeadOnce() is a no-op with
  // nothing captured (the ordinary case), fires at most once per capture
  // (it clears the capture itself), and never blocks rendering.
  useEffect(() => {
    if (!userId) return;
    void linkPendingLeadOnce(supabase);
  }, [userId]);

  if (data.loading) return <Boot />;

  const measUser: MeasurementsUser | null = user
    ? { id: user.id, email: user.email ?? null }
    : null;

  return <PageBody data={data} user={measUser} />;
}

// ── Page body: path state machine ───────────────────────────────────────────────

type View = 'select' | 'adjuster';
type AdjusterStage = 'form' | 'success';
type Status = { text: string; type: 'success' | 'error' } | null;

function PageBody({
  data,
  user,
}: {
  data: HelpMeasurementsData;
  user: MeasurementsUser | null;
}) {
  const { claim, profile, alreadySentBoth, existingOrder } = data;
  // gh-3858: the measurement charge is dark unless the flag is exactly 'true'. Read at render time.
  const chargeEnabled = measurementChargeEnabled();
  // gh-3858: true while the charge step holds a card form or a resumed order (a PaymentIntent that may be charged). The path cards
  // are hidden meanwhile, as the pre-pause flow did with its own view, so switching paths cannot discard the retry-safe state.
  // gh-3858: the charge stage is held here, above the select/adjuster view switch, so a recorded order (or a charge in progress)
  // cannot be lost by choosing another path and coming back. Initial stage: a paid order exists -> recorded; a saved
  // PaymentIntent for this claim -> resuming; else intro. Flag OFF: unused ('intro'), no storage read.
  const [chargePending] = useState<PendingHoverCharge | null>(() => {
    if (!chargeEnabled) return null;
    const rec = readHoverChargeRecord();
    return rec && claim?.id && rec.claimId === claim.id ? rec : null;
  });
  const [chargeStage, setChargeStage] = useState<ChargeStage>(() =>
    !chargeEnabled ? 'intro' : existingOrder ? 'recorded' : chargePending ? 'resuming' : 'intro',
  );
  // Derived during render (no effect): the lock and the card form appear in the same commit.
  const chargeLocked = chargeEnabled && CHARGE_LOCKED_STAGES.includes(chargeStage);

  const [view, setView] = useState<View>('select');
  const [status, setStatus] = useState<Status>(() => {
    // gh-3858: with the flag ON the charge step itself resumes a saved PaymentIntent (see ChargeStep), so no "contact support" yet.
    if (chargeEnabled) return null;
    const pending = readHoverChargeRecord();
    return pending && claim?.id && pending.claimId === claim.id ? { text: RESUME_COPY.unresolved, type: 'error' } : null;
  });

  // ── Path B (Adjuster) state ──
  const [adjStage, setAdjStage] = useState<AdjusterStage>('form');
  const [adjusterName, setAdjusterName] = useState(claim?.adjuster_name ?? '');
  const [adjusterEmail, setAdjusterEmail] = useState(claim?.adjuster_email ?? '');
  const [adjusterPhone, setAdjusterPhone] = useState(claim?.adjuster_phone ?? '');
  const [sending, setSending] = useState(false);

  // ── gh-951 / gh-1873: an unfinished vendor-report order pointer from an earlier visit ──
  // The vendor-report order step no longer exists, so the pointer can never be completed here. If it belongs to the
  // loaded claim, the homeowner is told once to contact support (who verify any payment); either way it is cleared. No
  // Edge Function is called. The message is the initial status (read once, in the lazy initializer), so no effect sets state.
  useEffect(() => {
    // gh-3858: flag ON: the pointer is kept for ChargeStep to resume from; it clears it itself once resolved.
    if (!chargeEnabled) clearHoverChargeRecord();
  }, [chargeEnabled]);

  const scrollTop = () => window.scrollTo({ top: 0, behavior: 'smooth' });

  const selectAdjuster = useCallback(() => {
    setStatus(null);
    setAdjStage('form');
    setView('adjuster');
    scrollTop();
  }, []);

  const goBack = useCallback(() => {
    setStatus(null);
    setView('select');
    scrollTop();
  }, []);

  // ── Path B — send the measurement request, then advance to success ──
  const handleSend = useCallback(async () => {
    const name = adjusterName.trim();
    const email = adjusterEmail.trim();
    const phone = adjusterPhone.trim();
    if (!isAdjusterFormValid({ adjusterEmail: email })) {
      setStatus({ text: M.statusEmailValidation, type: 'error' });
      return;
    }
    if (!claim?.id) {
      setStatus({ text: M.statusEmailError, type: 'error' });
      return;
    }
    setSending(true);
    setStatus(null);
    try {
      await sendMeasurementRequest({
        claim,
        profile,
        adjusterName: name,
        adjusterEmail: email,
        adjusterPhone: phone,
      });
      track('help_tool_used', { tool: 'help_measurements', method: 'email_request' });
      setAdjStage('success');
    } catch {
      setStatus({ text: M.statusEmailError, type: 'error' });
      setSending(false);
    }
  }, [adjusterName, adjusterEmail, adjusterPhone, claim, profile]);

  const canSend = isAdjusterFormValid({ adjusterEmail: adjusterEmail.trim() }) && !sending;

  return (
    <div className="hm-container">
      {status && (
        <div
          className={'hm-status ' + status.type}
          role={status.type === 'error' ? 'alert' : 'status'}
        >
          {status.text}
        </div>
      )}

      <div className="hm-header">
        <div>
          <h1 className="hm-title">{M.pageTitle}</h1>
          <p className="hm-subtitle">{M.pageSubtitle}</p>
        </div>
        <a className="hm-back" href="/dashboard">
          {M.backLink}
        </a>
      </div>

      {/* ── Path selection ── */}
      {view === 'select' && (
        <div>
          <div className="hm-path-intro">
            <h2>{M.pathIntroTitle}</h2>
            <p>{M.pathIntroText}</p>
          </div>

          {chargeEnabled ? (
            <ChargeStep
              claim={claim}
              stage={chargeStage}
              setStage={setChargeStage}
              pending={chargePending}
              onError={(text) => setStatus({ text, type: 'error' })}
            />
          ) : (
            <div className="hm-info" role="status" data-testid="hover-retired-notice">
              <strong>{HOVER_RETIRED_COPY.title}.</strong> {HOVER_RETIRED_COPY.text}
            </div>
          )}

          {!chargeLocked && (
          <div className="hm-path-cards">
            <PathCard
              badge={M.adjusterBadge}
              icon={M.adjusterIcon}
              title={M.adjusterCardTitle}
              price={M.adjusterCardPrice}
              description={M.adjusterCardDescription}
              features={M.adjusterCardFeatures}
              onSelect={selectAdjuster}
            />
          </div>
          )}
        </div>
      )}

      {/* ── Path B: Ask Adjuster ── */}
      {view === 'adjuster' && adjStage === 'success' && <EmailSuccess />}
      {view === 'adjuster' && adjStage === 'form' && (
        <div>
          <div className="hm-section-card">
            <h3 className="hm-section-title">{M.adjusterSectionTitle}</h3>
            <p className="hm-section-intro">{M.adjusterIntro}</p>
          </div>

          {alreadySentBoth && <div className="hm-info">{M.alreadySentEstimateNote}</div>}

          <div className="hm-section-card">
            <h3 className="hm-section-title">{M.adjusterInfoTitle}</h3>
            <p className="hm-section-intro">{M.adjusterInfoText}</p>

            <div className="hm-form">
              <div className="hm-form-group">
                <label htmlFor="hm-adjuster-name">
                  {M.adjusterNameLabel} <span className="hm-required-star">{M.requiredStar}</span>
                </label>
                <input
                  id="hm-adjuster-name"
                  type="text"
                  placeholder={M.adjusterNamePlaceholder}
                  value={adjusterName}
                  onChange={(e) => setAdjusterName(e.target.value)}
                />
              </div>
              <div className="hm-form-group">
                <label htmlFor="hm-adjuster-email">
                  {M.adjusterEmailLabel} <span className="hm-required-star">{M.requiredStar}</span>
                </label>
                <input
                  id="hm-adjuster-email"
                  type="email"
                  placeholder={M.adjusterEmailPlaceholder}
                  value={adjusterEmail}
                  onChange={(e) => setAdjusterEmail(e.target.value)}
                />
              </div>
              <div className="hm-form-group">
                <label htmlFor="hm-adjuster-phone">{M.adjusterPhoneLabel}</label>
                <input
                  id="hm-adjuster-phone"
                  type="tel"
                  placeholder={M.adjusterPhonePlaceholder}
                  value={adjusterPhone}
                  onChange={(e) => setAdjusterPhone(e.target.value)}
                />
              </div>
            </div>

            <h4 className="hm-preview-heading">{M.emailPreviewHeading}</h4>
            <div className="hm-email-preview">{M.emailPreviewLoading}</div>

            <div className="hm-followup">{M.adjusterFollowupNote}</div>

            <div className="hm-btn-row">
              <button
                type="button"
                className="hm-btn hm-btn-amber"
                disabled={!canSend}
                onClick={() => void handleSend()}
              >
                {sending ? M.sendingButton : M.sendMeasurementEmailButton}
              </button>
              <button type="button" className="hm-btn hm-btn-outline" onClick={goBack}>
                {M.chooseDifferentButton}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Presentational pieces ────────────────────────────────────────────────────────

function PathCard({
  badge,
  icon,
  title,
  price,
  description,
  features,
  onSelect,
}: {
  badge: string;
  icon: string;
  title: string;
  price: string;
  description: string;
  features: readonly string[];
  onSelect: () => void;
}) {
  return (
    <div className="hm-path-card">
      <div className="hm-card-badge">{badge}</div>
      <div className="hm-card-icon">{icon}</div>
      <h3 className="hm-card-title">{title}</h3>
      <div className="hm-card-price">{price}</div>
      <p className="hm-card-desc">{description}</p>
      <ul className="hm-features">
        {features.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      <button type="button" className="hm-select-btn" onClick={onSelect}>
        {M.cardSelectButton}
      </button>
    </div>
  );
}

/**
 * gh-3858: the measurement charge, mounted ONLY when the flag is ON (see PageBody). Every string it adds comes from
 * CHARGE_STEP_COPY (D-422 wording). Order of operations is the money rule the form
 * already enforces: create the PaymentIntent, the form confirms the card, and the order is recorded ONLY after Stripe reports
 * 'succeeded'. A failed order step parks the form in its retry state (it never charges twice).
 */
// 'starting' = the PaymentIntent request is in flight; 'card' = the card form is up (a PaymentIntent exists and may be charged);
// 'resuming' = finishing the order write for a saved PaymentIntent; 'resumeFailed' = that write did not finish and the id is KEPT.
// The stage lives in PageBody (not here) so it survives the select/adjuster view switch and so the path-card lock is derived
// in the same render as the form (no effect, no frame with both visible).
export type ChargeStage = 'intro' | 'starting' | 'resuming' | 'resumeFailed' | 'card' | 'recorded';

/** Stages in which a PaymentIntent is in flight or may be charged: the path cards are hidden, so the state cannot be switched away from. */
export const CHARGE_LOCKED_STAGES: readonly ChargeStage[] = ['starting', 'resuming', 'resumeFailed', 'card'];

function ChargeStep({
  claim,
  stage,
  setStage,
  pending,
  onError,
}: {
  claim: HelpMeasurementsClaimRow | null;
  stage: ChargeStage;
  setStage: (s: ChargeStage) => void;
  /** gh-951: the pointer saved when an earlier PaymentIntent was created for THIS claim (read once by PageBody), or null. */
  pending: PendingHoverCharge | null;
  onError: (text: string) => void;
}) {
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [alreadyPaid, setAlreadyPaid] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const resumeStarted = useRef(false);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });

  // Finish the order write for a saved PaymentIntent. The id is cleared ONLY on a definite "not charged / not valid" answer from
  // create-measurement-order (see isDefiniteNotCharged); a captured payment or a transient failure KEEPS it and offers Retry Order.
  const finishSavedOrder = useCallback(async () => {
    if (!pending || !claim) return;
    try {
      await recordMeasurementOrder({ claim, paymentIntentId: pending.paymentIntentId });
      clearHoverChargeRecord();
      setStage('recorded');
    } catch (err) {
      if (isDefiniteNotCharged(err)) {
        clearHoverChargeRecord();
        onErrorRef.current(RESUME_COPY.unresolved);
        setStage('intro');
      } else {
        setStage('resumeFailed');
      }
    }
  }, [pending, claim, setStage]);

  useEffect(() => {
    if (stage !== 'resuming' || resumeStarted.current) return;
    resumeStarted.current = true;
    void finishSavedOrder();
  }, [stage, finishSavedOrder]);

  // A saved pointer for a claim that already has an order is stale.
  useEffect(() => {
    if (stage === 'recorded') clearHoverChargeRecord();
  }, [stage]);

  const start = useCallback(async () => {
    if (!claim?.id || !isStripeConfigured()) {
      onError(M.statusPaymentInitError);
      return;
    }
    setStage('starting');
    try {
      const res = await requestMeasurementPaymentIntent(claim, getVariant());
      if (res?.refused) {
        // gh-3356: the server declined to start a payment; say why with the existing static-page sentence for that code.
        if (res.code === 'MEASUREMENT_ALREADY_PAID') {
          setAlreadyPaid(true);
          onError(MEASUREMENT_REFUSAL_COPY.alreadyPaid);
        } else if (res.code === 'MEASUREMENT_PAYMENT_CANNOT_START') {
          onError(MEASUREMENT_REFUSAL_COPY.cannotStart);
        } else {
          onError(MEASUREMENT_REFUSAL_COPY.checkUnavailable);
        }
        setStage('intro');
        return;
      }
      if (!res?.client_secret) {
        onError(M.statusPaymentInitError);
        setStage('intro');
        return;
      }
      setClientSecret(res.client_secret);
      setStage('card');
      // gh-951: a reload between the charge and the order leaves this pointer; the next mount resumes from it.
      const piId = paymentIntentIdFromClientSecret(res.client_secret);
      if (piId) saveHoverChargeRecord({ claimId: claim.id, paymentIntentId: piId, ts: Date.now() });
    } catch {
      onError(M.statusPaymentInitError);
      setStage('intro');
    }
  }, [claim, onError, setStage]);

  // Throwing propagates to HoverPaymentForm's order step (retry state, same PaymentIntent id, no second charge).
  const handlePaid = useCallback(
    async (paymentIntentId: string) => {
      if (!claim) throw new Error('Missing claim. Please refresh and try again.');
      await recordMeasurementOrder({ claim, paymentIntentId });
      clearHoverChargeRecord();
      setStage('recorded');
    },
    [claim, setStage],
  );

  const cancel = useCallback(() => {
    // Cancel is only reachable before a charge succeeds (the form retires it afterwards), so the intent was never confirmed.
    clearHoverChargeRecord();
    setClientSecret(null);
    setStage('intro');
  }, [setStage]);

  const retryResume = useCallback(async () => {
    setRetrying(true);
    await finishSavedOrder();
    setRetrying(false);
  }, [finishSavedOrder]);

  return (
    <div className="hm-section-card" data-testid="charge-step">
      {stage === 'recorded' ? (
        <ChargeConfirmation />
      ) : (
        <>
          <h3 className="hm-section-title">{CHARGE_COPY.heading}</h3>
          <p className="hm-section-intro">
            {CHARGE_COPY.body}{' '}
            <a href={CHARGE_COPY.termsHref} target="_blank" rel="noopener noreferrer">
              {CHARGE_COPY.termsLinkText}
            </a>
          </p>
          {stage === 'resuming' && (
            <p className="hm-payform-lead" role="status" data-testid="charge-resuming">
              <span className="hm-spinner" aria-hidden="true" /> {M.payOrderingButton}
            </p>
          )}
          {stage === 'resumeFailed' && (
            <div className="hm-payform" data-testid="charge-resume-failed">
              <div className="hm-status error" role="alert">
                {RESUME_COPY.unresolved}
              </div>
              <div className="hm-btn-row">
                <button type="button" className="hm-btn hm-btn-green" disabled={retrying} onClick={() => void retryResume()}>
                  {ORDER_RETRY_COPY.retryButton}
                </button>
              </div>
              <p className="hm-stripe-note">{ORDER_RETRY_COPY.supportNote}</p>
            </div>
          )}
          {(stage === 'intro' || stage === 'starting') && !alreadyPaid && (
            <div className="hm-btn-row">
              <button type="button" className="hm-btn hm-btn-green" disabled={stage === 'starting'} onClick={() => void start()}>
                {CHARGE_COPY.startButton}
              </button>
            </div>
          )}
          {stage === 'card' && clientSecret && (
            <div data-testid="hover-payment-form">
              <HoverPaymentForm clientSecret={clientSecret} onPaid={handlePaid} onCancel={cancel} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * gh-3859: the confirmation state after a successful payment. Reached only from ChargeStep (flag ON) once the order is recorded.
 * Its strings are CHARGE_STEP_COPY (decided wording, D-422), pinned by __tests__/copy.test.ts; nothing is written here.
 */
function ChargeConfirmation() {
  return (
    <div className="hm-success-state" role="status" data-testid="charge-confirmation">
      <p>{CHARGE_COPY.confirmationBody}</p>
    </div>
  );
}

function EmailSuccess() {
  return (
    <div className="hm-section-card">
      <div className="hm-success-state">
        <div className="hm-success-icon">{M.emailSuccessIcon}</div>
        <h2>{M.emailSuccessTitle}</h2>
        <p>{M.emailSuccessText}</p>
        <div className="hm-followup">{M.emailSuccess48HourNote}</div>
        <div className="hm-btn-row hm-btn-row-center">
          <a className="hm-btn hm-btn-amber" href="/dashboard">
            {M.returnToDashboardButton}
          </a>
        </div>
      </div>
    </div>
  );
}

function Boot() {
  return (
    <div className="hm-boot" role="status" aria-label="Loading">
      <div className="hm-boot-spin" />
      <style>{STYLES}</style>
    </div>
  );
}

// ── Styles (dark homeowner theme, matching the H5/H7 sibling ports) ───────────────

const STYLES = `
  .hm-container { max-width: 900px; margin: 0 auto; padding: 2rem 1.5rem 3rem; color: var(--white,#fff); }
  .hm-boot { display:flex; align-items:center; justify-content:center; min-height:60vh; }
  .hm-boot-spin { width:28px; height:28px; border:3px solid rgba(224,123,0,0.2); border-top-color:var(--amber,#E07B00); border-radius:50%; animation:hm-spin .8s linear infinite; }
  @keyframes hm-spin { to { transform: rotate(360deg); } }

  .hm-status { padding: 1rem 1.25rem; border-radius: 8px; margin-bottom: 1.5rem; font-size: 0.95rem; }
  .hm-status.success { background: rgba(16,185,129,0.12); border: 1px solid rgba(16,185,129,0.35); color: #6ee7b7; }
  .hm-status.error { background: rgba(239,68,68,0.1); border: 1px solid rgba(239,68,68,0.35); color: #fca5a5; }

  .hm-header { display:flex; justify-content:space-between; align-items:center; gap:1rem; margin-bottom:2.5rem; padding-bottom:1.5rem; border-bottom:1px solid rgba(255,255,255,0.08); }
  .hm-title { font-size: clamp(1.5rem,4vw,2rem); margin:0 0 .5rem; }
  .hm-subtitle { color: var(--slate,#94a3b8); margin:0; }
  .hm-back { display:inline-flex; align-items:center; gap:.5rem; color:#b8860b; text-decoration:none; font-weight:600; white-space:nowrap; }
  .hm-back:hover { color: var(--white,#fff); }

  .hm-path-intro { text-align:center; margin-bottom:2rem; }
  .hm-path-intro h2 { font-size:1.5rem; margin:0 0 .75rem; }
  .hm-path-intro p { color: var(--slate,#94a3b8); margin:0; }
  .hm-path-cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:1.5rem; margin-bottom:2rem; }
  .hm-path-card { position:relative; background: rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:16px; padding:2rem; display:flex; flex-direction:column; transition:border-color .2s, box-shadow .2s; }
  .hm-path-card:hover { border-color:#b8860b; box-shadow:0 6px 20px rgba(184,134,11,0.12); }
  .hm-card-badge { position:absolute; top:-10px; right:16px; background:#2d5016; color:#fff; font-size:.7rem; font-weight:700; text-transform:uppercase; letter-spacing:.05em; padding:.35rem .75rem; border-radius:20px; }
  .hm-card-icon { width:56px; height:56px; border-radius:14px; background:rgba(184,134,11,0.12); display:flex; align-items:center; justify-content:center; font-size:1.75rem; margin-bottom:1.25rem; }
  .hm-card-title { font-size:1.2rem; font-weight:700; margin:0 0 .5rem; }
  .hm-card-price { font-size:1rem; font-weight:600; color:#d4a017; margin-bottom:.75rem; }
  .hm-card-desc { color: var(--slate,#94a3b8); font-size:.95rem; line-height:1.6; margin:0 0 1rem; }
  .hm-features { list-style:none; padding:0; margin:0; flex:1; }
  .hm-features li { color: rgba(255,255,255,0.85); font-size:.9rem; padding:.3rem 0 .3rem 1.5rem; position:relative; }
  .hm-features li::before { content:"✓"; position:absolute; left:0; color:#10B981; font-weight:700; }
  .hm-select-btn { display:block; width:100%; margin-top:1.5rem; background:#b8860b; color:#0B1929; border:none; padding:.85rem; border-radius:8px; font-weight:700; font-size:1rem; cursor:pointer; font-family:inherit; transition:filter .2s; }
  .hm-select-btn:hover { filter:brightness(1.05); }

  .hm-section-card { background: rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:12px; padding:2rem; margin-bottom:2rem; }
  .hm-section-title { font-size:1.3rem; margin:0 0 1rem; }
  .hm-section-intro { color: var(--slate,#94a3b8); line-height:1.7; margin:0 0 1rem; }

  .hm-rebate { background: rgba(16,185,129,0.08); border-left:4px solid #10B981; border-radius:6px; padding:1.25rem 1.5rem; margin:1.5rem 0; font-size:.95rem; color: rgba(255,255,255,0.9); line-height:1.6; }
  .hm-info { background: rgba(59,130,246,0.08); border-left:4px solid #3B82F6; border-radius:6px; padding:1.25rem 1.5rem; margin:1.5rem 0; font-size:.95rem; color: rgba(255,255,255,0.88); line-height:1.6; }
  .hm-info-left { text-align:left; }

  .hm-steps { display:flex; flex-direction:column; gap:1.5rem; margin:2rem 0; }
  .hm-step { display:flex; gap:1.25rem; align-items:flex-start; }
  .hm-step-number { width:40px; height:40px; border-radius:50%; background:#b8860b; color:#0B1929; display:flex; align-items:center; justify-content:center; font-weight:700; flex-shrink:0; }
  .hm-step-content h4 { font-size:1rem; font-weight:600; margin:0 0 .3rem; }
  .hm-step-content p { color: var(--slate,#94a3b8); font-size:.9rem; margin:0; }

  .hm-form { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:1rem; margin-bottom:1.5rem; }
  .hm-form-group label { display:block; font-size:.85rem; font-weight:600; color: rgba(255,255,255,0.85); margin-bottom:.4rem; text-transform:uppercase; letter-spacing:.03em; }
  .hm-form-group input { width:100%; box-sizing:border-box; padding:.6rem .8rem; border:1px solid rgba(255,255,255,0.12); border-radius:6px; background: rgba(255,255,255,0.05); color: var(--white,#fff); font-family:inherit; font-size:.95rem; }
  .hm-form-group input:focus { outline:none; border-color:#b8860b; box-shadow:0 0 0 3px rgba(184,134,11,0.12); }
  .hm-required-star { color:#e74c3c; }

  .hm-preview-heading { font-size:1rem; font-weight:600; margin:0 0 .75rem; }
  .hm-email-preview { background: rgba(0,0,0,0.2); border:1px solid rgba(255,255,255,0.08); border-radius:8px; padding:1.25rem; margin:1rem 0; font-size:.9rem; color: var(--slate,#94a3b8); line-height:1.7; white-space:pre-wrap; }

  .hm-followup { background: rgba(184,134,11,0.08); border:1px solid rgba(184,134,11,0.25); border-radius:8px; padding:1.25rem; margin-top:1.5rem; font-size:.9rem; color: rgba(255,255,255,0.85); line-height:1.6; }

  .hm-btn { display:inline-flex; align-items:center; justify-content:center; gap:.5rem; border:none; border-radius:8px; padding:.85rem 1.75rem; font-weight:700; font-size:1rem; cursor:pointer; font-family:inherit; text-decoration:none; transition:filter .2s, background .2s; }
  .hm-btn:disabled { opacity:.5; cursor:not-allowed; }
  .hm-btn-green { background:#10B981; color:#fff; }
  .hm-btn-green:hover:not(:disabled) { background:#059669; }
  .hm-btn-amber { background:#b8860b; color:#0B1929; }
  .hm-btn-amber:hover:not(:disabled) { filter:brightness(1.05); }
  .hm-btn-outline { background:transparent; border:2px solid #b8860b; color:#b8860b; }
  .hm-btn-outline:hover:not(:disabled) { background: rgba(184,134,11,0.08); }
  .hm-btn-row { display:flex; gap:1rem; margin-top:1.5rem; flex-wrap:wrap; }
  .hm-btn-row-center { justify-content:center; }

  .hm-payform { margin-top:1.5rem; padding:1.5rem; background: rgba(255,255,255,0.04); border:1.5px solid rgba(255,255,255,0.12); border-radius:8px; }
  .hm-payform-lead { font-size:.875rem; color: rgba(255,255,255,0.85); margin:0 0 1rem; font-weight:500; }
  .hm-card-element { padding:.75rem; border:1.5px solid rgba(255,255,255,0.18); border-radius:6px; background:#fff; }
  .hm-card-errors { color:#fca5a5; font-size:.8rem; margin-top:.4rem; min-height:1.1rem; }
  .hm-stripe-note { font-size:.75rem; color: var(--slate,#94a3b8); margin:.75rem 0 0; text-align:center; }

  .hm-success-state { text-align:center; padding:2rem 1rem; }
  .hm-success-icon { width:80px; height:80px; border-radius:50%; background:linear-gradient(135deg,#10B981,#059669); color:#fff; display:flex; align-items:center; justify-content:center; font-size:2.5rem; margin:0 auto 1.5rem; }
  .hm-success-state h2 { margin:0 0 .75rem; }
  .hm-success-state p { color: var(--slate,#94a3b8); max-width:550px; margin:0 auto 1.5rem; }

  .hm-spinner { display:inline-block; width:16px; height:16px; border:2px solid rgba(255,255,255,0.4); border-top-color:#fff; border-radius:50%; animation:hm-spin .6s linear infinite; }

  @media (max-width:768px) {
    .hm-header { flex-direction:column; align-items:flex-start; }
    .hm-path-cards { grid-template-columns:1fr; }
    .hm-form { grid-template-columns:1fr; }
    .hm-btn-row { flex-direction:column; }
    .hm-btn-row .hm-btn { width:100%; }
  }
`;
