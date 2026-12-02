/**
 * Verbatim copy-lock tests for the homeowner help-measurements scaffolding
 * (D-211 Phase 28 — PR 1/2, ADDITIVE).
 *
 * Every user-facing string in ../copy.ts is asserted BYTE-FOR-BYTE against an independently
 * re-typed snapshot of help-measurements.html (the live homeowner reference). Any reword of
 * copy.ts trips this lock. The D-291 financial terms ($22.63 price line + rebate callout,
 * repricing D-205's now-superseded $150) and the Stripe security line are the highest-value
 * locks.
 *
 * Convention mirrors H5 color-selection.test.ts: the STATIC object below is typed by hand from
 * the static page (entities decoded, <strong> flattened) and is the source of truth for the
 * assertions — it is NOT imported from copy.ts.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { MEASUREMENTS_COPY, MEASUREMENT_REFUSAL_COPY, CHARGE_STEP_COPY } from '../copy';

// ── Verbatim source strings — help-measurements.html (entities decoded; em-dash = U+2014) ──
const STATIC = {
  // header (553-556)
  pageTitle: 'Measurements',
  pageSubtitle: 'Help Me: Get property measurements for your project',
  backLink: '← Back to Dashboard',
  // path intro (565-566)
  pathIntroTitle: 'How would you like to get measurements?',
  pathIntroText:
    'Accurate measurements help contractors provide more precise bids. Choose the option that works best for you.',
  // Hover card (572-583)
  hoverBadge: 'Recommended for Most',
  hoverIcon: '📐',
  hoverCardTitle: 'Aerial Roof Report',
  hoverCardPrice: '$22.63 (rebated if you complete a job on the platform)',
  hoverCardDescription:
    "We order an aerial roof measurement report of your roof — total squares and the area at each pitch. Nothing for you to do: no photos, no ladder, no appointment. It carries no ridge, hip, valley or eave lengths; a contractor who needs those can order a fuller report.",
  hoverCardFeatures: [
    'Precise, professional-grade measurements',
    'Nothing for you to photograph or upload',
    'Cost rebated when you complete a job on the platform',
  ],
  // Adjuster card (588-599)
  adjusterBadge: 'Recommended for Insurance',
  adjusterIcon: '📬',
  adjusterCardTitle: 'Ask Your Adjuster',
  adjusterCardPrice: 'Free',
  adjusterCardDescription:
    'Request measurements from your insurance adjuster. Many adjusters take measurements during their inspection and can share them at no cost.',
  adjusterCardFeatures: [
    'No cost to you',
    'We send your adjuster a written request for a copy of your file',
    'Auto-captured when adjuster replies',
    'May not always be available',
  ],
  cardSelectButton: 'Choose This Option',
  // Hover flow (607-647)
  hoverSectionTitle: 'Aerial Roof Report',
  hoverSectionIntro:
    'An aerial roof measurement report — total squares and the area at each pitch, which contractors use to bid. It carries no ridge, hip, valley or eave lengths; a contractor who needs those can order a fuller report. We order it for you; there is nothing for you to photograph.',
  rebateCallout:
    "How the $22.63 works: You pay $22.63 now for an aerial roof measurement report. When your project is completed with an Otter Quotes contractor, the full $22.63 is rebated to your original payment method. Either way, the report stays with you.",
  hoverStep1Title: 'Purchase Your Report',
  hoverStep1Text:
    'Pay the $22.63 fee securely. This covers your Aerial Roof Report.',
  hoverStep2Title: 'We Order It',
  hoverStep2Text:
    "We place the order with our measurement service using your property address. Nothing is required from you at this step.",
  hoverStep3Title: 'Receive Your Report',
  hoverStep3Text:
    "Our measurement service creates a detailed measurement report. We'll save it in your account — you'll get a notification when it's ready.",
  hoverWhatYouNeed:
    "What you'll need: Nothing. Your property address is already on file — that is all the report is built from.",
  hoverPurchaseButton: 'Purchase Aerial Roof Report — $22.63',
  chooseDifferentButton: '← Choose Different Option',
  // Card form (649-659)
  hoverCardFormLead: '💳 Enter your card details to complete the $22.63 purchase:',
  hoverPayButton: 'Pay $22.63 Securely',
  hoverCancelButton: 'Cancel',
  // Hover success (663-676)
  hoverSuccessIcon: '📐',
  hoverSuccessTitle: 'Measurement Report Ordered',
  hoverSuccessText:
    'Your aerial roof measurement report is on its way. There is nothing else for you to do.',
  hoverSuccessNextSteps:
    'Next steps: None — we take it from here.',
  returnToDashboardButton: 'Return to Dashboard',
  // Adjuster flow (683-725)
  adjusterSectionTitle: 'Request Measurements from Your Adjuster',
  adjusterIntro:
    "If you're working with an insurance claim, we can request property measurements from your adjuster. Many adjusters take measurements during their inspection and can share them at no cost. (If you're paying out of pocket, the Aerial Roof Report is your best option.)",
  alreadySentEstimateNote:
    "Good news: We already sent an email to your adjuster requesting your insurance estimate. Since that email also requested measurements, you don't need to send another one. We'll capture any measurements they include in their response.",
  adjusterInfoTitle: 'Adjuster Information',
  adjusterInfoText:
    "Enter your adjuster's details. If you already provided this on the estimate page, it's pre-filled.",
  adjusterNameLabel: 'Adjuster Name',
  adjusterNamePlaceholder: 'e.g., John Smith',
  adjusterEmailLabel: 'Adjuster Email',
  adjusterEmailPlaceholder: 'e.g., john.smith@insurance.com',
  adjusterPhoneLabel: 'Adjuster Phone',
  adjusterPhonePlaceholder: 'e.g., (317) 555-1234',
  requiredStar: '*',
  emailPreviewHeading: 'Email Preview',
  emailPreviewLoading: 'Loading...',
  adjusterFollowupNote:
    "What happens next: Your adjuster replies straight to you. If you haven't heard back in 48 hours, call them directly to follow up.",
  sendMeasurementEmailButton: 'Send Request to Adjuster',
  // Email success (730-742)
  emailSuccessIcon: '✓',
  emailSuccessTitle: 'Measurement Request Sent',
  emailSuccessText:
    "We've emailed your adjuster requesting property measurements. Their reply goes straight to your own inbox. When the documents arrive, upload them here and we'll attach them to your claim.",
  emailSuccess48HourNote:
    "If you don't hear back: Adjusters often take a few days. If there's no reply after 48 hours, call your adjuster directly and ask them to send the documents by email.",
  // Operational (801-1088)
  statusInitError: 'Failed to load page. Please refresh.',
  statusPaymentInitError: 'Could not initialize payment. Please try again.',
  statusEmailValidation: "Please enter the adjuster's email address.",
  statusEmailSent:
    "Email sent to your adjuster. Their reply goes straight to your own inbox.",
  statusEmailError: 'Failed to send email. Please try again or contact support.',
  loadingButton: 'Loading...',
  payProcessingButton: 'Processing...',
  payOrderingButton: 'Ordering your report...',
  sendingButton: 'Sending…',
  emailSentButton: '✓ Email Sent!',
} as const;

describe('MEASUREMENTS_COPY — header & path intro', () => {
  it('locks the page header copy', () => {
    expect(MEASUREMENTS_COPY.pageTitle).toBe(STATIC.pageTitle);
    expect(MEASUREMENTS_COPY.pageSubtitle).toBe(STATIC.pageSubtitle);
    expect(MEASUREMENTS_COPY.backLink).toBe(STATIC.backLink);
  });

  it('locks the path-selection intro', () => {
    expect(MEASUREMENTS_COPY.pathIntroTitle).toBe(STATIC.pathIntroTitle);
    expect(MEASUREMENTS_COPY.pathIntroText).toBe(STATIC.pathIntroText);
  });
});

describe('MEASUREMENTS_COPY — D-291 financial terms (highest-value locks)', () => {
  it('locks the $22.63 price line exactly', () => {
    expect(MEASUREMENTS_COPY.hoverCardPrice).toBe(STATIC.hoverCardPrice);
    expect(MEASUREMENTS_COPY.hoverCardPrice).toBe(
      '$22.63 (rebated if you complete a job on the platform)',
    );
  });

  it('locks the full rebate callout (every clause, exact)', () => {
    expect(MEASUREMENTS_COPY.rebateCallout).toBe(STATIC.rebateCallout);
    // spot-check the load-bearing clauses survive verbatim
    expect(MEASUREMENTS_COPY.rebateCallout).toContain('You pay $22.63 now');
    expect(MEASUREMENTS_COPY.rebateCallout).toContain(
      'the full $22.63 is rebated to your original payment method',
    );
    expect(MEASUREMENTS_COPY.rebateCallout).toContain('the report stays with you');
  });

  it('gh-3862: the Stripe security line is gone from the card-step copy (D-415 allows the processor name only under the pricing CTA and on the homepage)', () => {
    expect(Object.keys(MEASUREMENTS_COPY)).not.toContain('stripeSecurityLine');
  });

  it('uses a real em-dash (U+2014), not a hyphen, in the price button', () => {
    expect(MEASUREMENTS_COPY.hoverPurchaseButton).toContain('—');
  });
});

describe('MEASUREMENTS_COPY — Path A (Hover) card', () => {
  it('locks the Hover card title/badge/icon/price', () => {
    expect(MEASUREMENTS_COPY.hoverBadge).toBe(STATIC.hoverBadge);
    expect(MEASUREMENTS_COPY.hoverIcon).toBe(STATIC.hoverIcon);
    expect(MEASUREMENTS_COPY.hoverCardTitle).toBe(STATIC.hoverCardTitle);
    expect(MEASUREMENTS_COPY.hoverCardPrice).toBe(STATIC.hoverCardPrice);
  });

  it('locks the Hover card description', () => {
    expect(MEASUREMENTS_COPY.hoverCardDescription).toBe(STATIC.hoverCardDescription);
  });

  it('locks all four Hover feature bullets in order', () => {
    expect(MEASUREMENTS_COPY.hoverCardFeatures).toEqual(STATIC.hoverCardFeatures);
  });
});

describe('MEASUREMENTS_COPY — Path B (Ask Adjuster) card', () => {
  it('locks the Adjuster card title/badge/icon/price', () => {
    expect(MEASUREMENTS_COPY.adjusterBadge).toBe(STATIC.adjusterBadge);
    expect(MEASUREMENTS_COPY.adjusterIcon).toBe(STATIC.adjusterIcon);
    expect(MEASUREMENTS_COPY.adjusterCardTitle).toBe(STATIC.adjusterCardTitle);
    expect(MEASUREMENTS_COPY.adjusterCardPrice).toBe(STATIC.adjusterCardPrice);
  });

  it('locks the Adjuster card description', () => {
    expect(MEASUREMENTS_COPY.adjusterCardDescription).toBe(STATIC.adjusterCardDescription);
  });

  it('locks all four Adjuster feature bullets in order', () => {
    expect(MEASUREMENTS_COPY.adjusterCardFeatures).toEqual(STATIC.adjusterCardFeatures);
  });

  it('locks the shared "Choose This Option" select button', () => {
    expect(MEASUREMENTS_COPY.cardSelectButton).toBe(STATIC.cardSelectButton);
  });
});

describe('MEASUREMENTS_COPY — Hover flow section', () => {
  it('locks the section title + intro', () => {
    expect(MEASUREMENTS_COPY.hoverSectionTitle).toBe(STATIC.hoverSectionTitle);
    expect(MEASUREMENTS_COPY.hoverSectionIntro).toBe(STATIC.hoverSectionIntro);
  });

  it('locks all three hover steps (titles + body)', () => {
    expect(MEASUREMENTS_COPY.hoverStep1Title).toBe(STATIC.hoverStep1Title);
    expect(MEASUREMENTS_COPY.hoverStep1Text).toBe(STATIC.hoverStep1Text);
    expect(MEASUREMENTS_COPY.hoverStep2Title).toBe(STATIC.hoverStep2Title);
    expect(MEASUREMENTS_COPY.hoverStep2Text).toBe(STATIC.hoverStep2Text);
    expect(MEASUREMENTS_COPY.hoverStep3Title).toBe(STATIC.hoverStep3Title);
    expect(MEASUREMENTS_COPY.hoverStep3Text).toBe(STATIC.hoverStep3Text);
  });

  it('locks the "what you\'ll need" info callout', () => {
    expect(MEASUREMENTS_COPY.hoverWhatYouNeed).toBe(STATIC.hoverWhatYouNeed);
  });

  it('locks the purchase + go-back buttons', () => {
    expect(MEASUREMENTS_COPY.hoverPurchaseButton).toBe(STATIC.hoverPurchaseButton);
    expect(MEASUREMENTS_COPY.chooseDifferentButton).toBe(STATIC.chooseDifferentButton);
  });

  it('locks the Stripe card-form lead + pay/cancel buttons', () => {
    expect(MEASUREMENTS_COPY.hoverCardFormLead).toBe(STATIC.hoverCardFormLead);
    expect(MEASUREMENTS_COPY.hoverPayButton).toBe(STATIC.hoverPayButton);
    expect(MEASUREMENTS_COPY.hoverCancelButton).toBe(STATIC.hoverCancelButton);
  });
});

describe('MEASUREMENTS_COPY — Hover success state', () => {
  it('locks the hover-success block', () => {
    expect(MEASUREMENTS_COPY.hoverSuccessIcon).toBe(STATIC.hoverSuccessIcon);
    expect(MEASUREMENTS_COPY.hoverSuccessTitle).toBe(STATIC.hoverSuccessTitle);
    expect(MEASUREMENTS_COPY.hoverSuccessText).toBe(STATIC.hoverSuccessText);
    expect(MEASUREMENTS_COPY.hoverSuccessNextSteps).toBe(STATIC.hoverSuccessNextSteps);
    expect(MEASUREMENTS_COPY.returnToDashboardButton).toBe(STATIC.returnToDashboardButton);
  });
});

describe('MEASUREMENTS_COPY — Adjuster flow section', () => {
  it('locks the section title + intro', () => {
    expect(MEASUREMENTS_COPY.adjusterSectionTitle).toBe(STATIC.adjusterSectionTitle);
    expect(MEASUREMENTS_COPY.adjusterIntro).toBe(STATIC.adjusterIntro);
  });

  it('locks the already-sent-estimate info callout', () => {
    expect(MEASUREMENTS_COPY.alreadySentEstimateNote).toBe(STATIC.alreadySentEstimateNote);
  });

  it('locks the adjuster-info title + helper text', () => {
    expect(MEASUREMENTS_COPY.adjusterInfoTitle).toBe(STATIC.adjusterInfoTitle);
    expect(MEASUREMENTS_COPY.adjusterInfoText).toBe(STATIC.adjusterInfoText);
  });

  it('locks all form labels + placeholders + required star', () => {
    expect(MEASUREMENTS_COPY.adjusterNameLabel).toBe(STATIC.adjusterNameLabel);
    expect(MEASUREMENTS_COPY.adjusterNamePlaceholder).toBe(STATIC.adjusterNamePlaceholder);
    expect(MEASUREMENTS_COPY.adjusterEmailLabel).toBe(STATIC.adjusterEmailLabel);
    expect(MEASUREMENTS_COPY.adjusterEmailPlaceholder).toBe(STATIC.adjusterEmailPlaceholder);
    expect(MEASUREMENTS_COPY.adjusterPhoneLabel).toBe(STATIC.adjusterPhoneLabel);
    expect(MEASUREMENTS_COPY.adjusterPhonePlaceholder).toBe(STATIC.adjusterPhonePlaceholder);
    expect(MEASUREMENTS_COPY.requiredStar).toBe(STATIC.requiredStar);
  });

  it('locks the email-preview heading + its real "Loading..." default', () => {
    expect(MEASUREMENTS_COPY.emailPreviewHeading).toBe(STATIC.emailPreviewHeading);
    expect(MEASUREMENTS_COPY.emailPreviewLoading).toBe(STATIC.emailPreviewLoading);
  });

  it('locks the 48-hour followup note + send button', () => {
    expect(MEASUREMENTS_COPY.adjusterFollowupNote).toBe(STATIC.adjusterFollowupNote);
    expect(MEASUREMENTS_COPY.sendMeasurementEmailButton).toBe(STATIC.sendMeasurementEmailButton);
  });
});

describe('MEASUREMENTS_COPY — email success state', () => {
  it('locks the email-success block', () => {
    expect(MEASUREMENTS_COPY.emailSuccessIcon).toBe(STATIC.emailSuccessIcon);
    expect(MEASUREMENTS_COPY.emailSuccessTitle).toBe(STATIC.emailSuccessTitle);
    expect(MEASUREMENTS_COPY.emailSuccessText).toBe(STATIC.emailSuccessText);
    expect(MEASUREMENTS_COPY.emailSuccess48HourNote).toBe(STATIC.emailSuccess48HourNote);
  });
});

describe('MEASUREMENTS_COPY — operational status & button labels', () => {
  it('locks the status/toast messages', () => {
    expect(MEASUREMENTS_COPY.statusInitError).toBe(STATIC.statusInitError);
    expect(MEASUREMENTS_COPY.statusPaymentInitError).toBe(STATIC.statusPaymentInitError);
    expect(MEASUREMENTS_COPY.statusEmailValidation).toBe(STATIC.statusEmailValidation);
    expect(MEASUREMENTS_COPY.statusEmailSent).toBe(STATIC.statusEmailSent);
    expect(MEASUREMENTS_COPY.statusEmailError).toBe(STATIC.statusEmailError);
  });

  it('locks the transient button labels (incl. the U+2026 ellipsis on "Sending…")', () => {
    expect(MEASUREMENTS_COPY.loadingButton).toBe(STATIC.loadingButton);
    expect(MEASUREMENTS_COPY.payProcessingButton).toBe(STATIC.payProcessingButton);
    expect(MEASUREMENTS_COPY.payOrderingButton).toBe(STATIC.payOrderingButton);
    expect(MEASUREMENTS_COPY.sendingButton).toBe(STATIC.sendingButton);
    expect(MEASUREMENTS_COPY.sendingButton).toContain('…');
    expect(MEASUREMENTS_COPY.emailSentButton).toBe(STATIC.emailSentButton);
  });
});

// ── gh-3858 / gh-3859 / gh-3862: the charge-step + confirmation strings (D-422, decided wording) ──
// Hand-typed here, NOT imported from copy.ts, so an alteration of copy.ts trips this lock. Source: the body of #3865 ("Wording 3:
// Reassurance-first"), Dustin 2026-11-22 "wording 3 · A 2 · B 1 · C 1 · D 1". The link text and href are the legal reader's proposal
// ("See the terms" -> the Section 8.5 anchor), not decided wording.
const CHARGE_STEP_PINNED = {
  heading: 'Last step: pay for your measurement report',
  body:
    'You pay $22.63 for an aerial roof measurement report, and it is yours to keep. Your $22.63 is refunded in full if you complete your project with an Otter Quotes contractor, and if we cannot deliver the report you are refunded in full. After you pay, we get your report, generate your scope of work and send it to multiple contractors.',
  termsLinkText: 'See the terms',
  termsHref: 'https://otterquote.com/terms.html#section-8-5',
  startButton: 'Pay $22.63 for my report',
  confirmationBody: 'Payment received. We will get your report and send your scope of work to multiple contractors.',
} as const;

describe('CHARGE_STEP_COPY — charge step and confirmation state (gh-3858 / gh-3859 / gh-3862, D-422)', () => {
  it('pins every string byte-for-byte; altering any value fails this lock', () => {
    expect({ ...CHARGE_STEP_COPY }).toEqual(CHARGE_STEP_PINNED);
  });

  it('has the confirmation sentence the page renders after a successful payment, and no invented confirmation heading', () => {
    expect(CHARGE_STEP_COPY.confirmationBody).toBe(CHARGE_STEP_PINNED.confirmationBody);
    expect(Object.keys(CHARGE_STEP_COPY)).not.toContain('confirmationHeading');
  });

  it('the charge step and the card-step copy carry no turnaround and no payment-processor name (legal read, D-415, Q7)', () => {
    const text = JSON.stringify([CHARGE_STEP_COPY, MEASUREMENTS_COPY]);
    expect(text).not.toMatch(/24-48/);
    expect(text).not.toMatch(/Stripe/);
  });
});

// ── gh-3858: refusal sentences are copied from the live static page, byte-for-byte ──
describe('MEASUREMENT_REFUSAL_COPY — verbatim from help-measurements.html (gh-3356 sentences)', () => {
  const html = readFileSync(path.resolve(__dirname, '../../../../../help-measurements.html'), 'utf-8');
  it.each(Object.entries(MEASUREMENT_REFUSAL_COPY))('%s appears verbatim in the static page', (_k, text) => {
    expect(html).toContain(text);
  });
  it('pins the three sentences', () => {
    expect(MEASUREMENT_REFUSAL_COPY).toEqual({
      alreadyPaid:
        'Our records show a payment for the Aerial Roof Report on this project, so we did not start another one. This attempt did not charge your card. If you have a question about your report or a charge, contact support.',
      cannotStart:
        'We could not start a payment for the Aerial Roof Report just now. Please try again later. If this keeps happening, contact support.',
      checkUnavailable:
        'We could not check your payment history just now, so we did not start a payment. This attempt did not charge your card. Please try again in a few minutes.',
    });
  });
});
