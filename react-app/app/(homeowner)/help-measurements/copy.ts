/**
 * Homeowner help-measurements copy — D-211 Phase 28, PR 1/2 (ADDITIVE).
 *
 * Source file:  help-measurements.html (repo root)
 * Branched from: main (feat/h6-help-measurements-pr1)
 *
 * VERBATIM-LOCKED. Every user-facing string below is ported BYTE-FOR-BYTE (rendered text
 * content) from help-measurements.html and asserted by ./__tests__/copy.test.ts — any reword
 * trips the lock. These include the D-291 financial terms ($22.63 price line + rebate callout,
 * repricing D-205's now-superseded $150), which must be exact. gh-3862: the payment-processor security line and every turnaround
 * claim were removed from this file (legal read: D-415 allows the processor name only under the pricing CTA and on the homepage; no turnaround, Q7).
 *
 * Faithful-port notes (same idiom as the H5 color-selection copy.ts):
 *   • HTML entities are decoded to their rendered glyph because React renders text nodes,
 *     not HTML. Em-dashes in the static are literal U+2014 (—); all apostrophes are straight
 *     ASCII ('); the "Sending…" label uses a literal U+2026 ellipsis (…).
 *   • Inline <strong> markup is presentation-only and flattened to plain text (the words are
 *     what is locked). e.g. "<strong>How the $22.63 works:</strong> You pay…" →
 *     "How the $22.63 works: You pay…".
 *   • Icon glyphs (📐 📬 ✓ ← 💳 🔒) are kept as the literal emoji/symbol the static renders.
 *   • There are NO interpolated copy strings to lock: the only runtime-text element is the
 *     #emailPreview div, whose updater (updateEmailPreview) is CALLED-BUT-NEVER-DEFINED in the
 *     static (help-measurements.html:822) and has no template text anywhere in the file. We
 *     therefore lock only its real default placeholder ("Loading...") and do NOT fabricate an
 *     email-preview body. See the PR body / utils.ts for the full discrepancy note.
 *
 * Source line ranges (help-measurements.html):
 *   Page header ...................................... 553-556
 *   Path intro ....................................... 565-566
 *   Path A card (Hover) .............................. 572-583
 *   Path B card (Ask Adjuster) ....................... 588-599
 *   Shared card button ............................... 583/599
 *   Hover flow section ............................... 607-658
 *   Hover success state .............................. 666-675
 *   Adjuster flow section ............................ 685-723
 *   Email success state .............................. 733-742
 *   Operational status / button labels .............. 801-1088
 */

/**
 * gh-3858 / gh-3859 / gh-3862 (P23): the charge step and confirmation strings that NEXT_PUBLIC_MEASUREMENT_CHARGE_ENABLED turns on.
 *
 * DECIDED WORDING (D-422, Dustin 2026-11-22: "wording 3 · A 2 · B 1 · C 1 · D 1"), copied byte-for-byte from the body of #3865
 * ("Wording 3: Reassurance-first"). Nothing else on the charge step is written here: no turnaround, no payment-processor name.
 * `body` is the decided body up to the Terms link; page.tsx renders `termsLinkText` as the link straight after it, to `termsHref`
 * (the id on the Section 8.5 heading in terms.html). The link text and the anchor are NOT decided wording; they are the legal reader's
 * proposal ("See the terms" to the Section 8.5 anchor) and are flagged on the PR.
 * These render ONLY with the flag ON; with the flag OFF none of them may reach the page (pinned by __tests__/charge-flag.test.tsx).
 */
export const CHARGE_STEP_COPY = {
  heading: 'Last step: pay for your measurement report',
  body:
    'You pay $22.63 for an aerial roof measurement report, and it is yours to keep. Your $22.63 is refunded in full if you complete your project with an Otter Quotes contractor, and if we cannot deliver the report you are refunded in full. After you pay, we get your report, generate your scope of work and send it to multiple contractors.',
  termsLinkText: 'See the terms',
  termsHref: 'https://otterquote.com/terms.html#section-8-5',
  startButton: 'Pay $22.63 for my report',
  // gh-3859: the confirmation state shown after a successful payment (page.tsx ChargeConfirmation). #3865 decided a confirmation
  // sentence and no confirmation heading, so the state renders the sentence alone.
  confirmationBody:
    'Payment received. We will get your report and send your scope of work to multiple contractors.',
} as const;

/**
 * gh-3858: what the homeowner is told when create-payment-intent refuses to start a measurement payment (gh-3356). These three
 * sentences are COPIED VERBATIM from the existing live static page, not written here:
 *   alreadyPaid       help-measurements.html:977 (showMeasurementRefusal, MEASUREMENT_ALREADY_PAID)
 *   cannotStart       help-measurements.html:973 (MEASUREMENT_CANNOT_START_MESSAGE, MEASUREMENT_PAYMENT_CANNOT_START)
 *   checkUnavailable  help-measurements.html:986 (showMeasurementRefusal fall-through, MEASUREMENT_PAYMENT_CHECK_UNAVAILABLE)
 * They render only with the flag ON. They name "Aerial Roof Report", so they follow whatever #3865 decides about the name.
 */
export const MEASUREMENT_REFUSAL_COPY = {
  alreadyPaid:
    'Our records show a payment for the Aerial Roof Report on this project, so we did not start another one. This attempt did not charge your card. If you have a question about your report or a charge, contact support.',
  cannotStart:
    'We could not start a payment for the Aerial Roof Report just now. Please try again later. If this keeps happening, contact support.',
  checkUnavailable:
    'We could not check your payment history just now, so we did not start a payment. This attempt did not charge your card. Please try again in a few minutes.',
} as const;

export const MEASUREMENTS_COPY = {
  // ── Page header (help-measurements.html:553-556) ──
  pageTitle: 'Measurements',
  pageSubtitle: 'Help Me: Get property measurements for your project',
  backLink: '← Back to Dashboard',

  // ── Path intro (help-measurements.html:565-566) ──
  pathIntroTitle: 'How would you like to get measurements?',
  pathIntroText:
    'Accurate measurements help contractors provide more precise bids. Choose the option that works best for you.',

  // ── Path A card — Hover, PAID (help-measurements.html:572-583) ──
  hoverBadge: 'Recommended for Most',
  hoverIcon: '📐',
  hoverCardTitle: 'Aerial Roof Report',
  // D-291 price line (repriced from D-205's $150) — LOCKED, exact.
  hoverCardPrice: '$22.63 (rebated if you complete a job on the platform)',
  hoverCardDescription:
    "We order an aerial roof measurement report of your roof — total squares and the area at each pitch. Nothing for you to do: no photos, no ladder, no appointment. It carries no ridge, hip, valley or eave lengths; a contractor who needs those can order a fuller report.",
  hoverCardFeatures: [
    'Precise, professional-grade measurements',
    'Nothing for you to photograph or upload',
    'Cost rebated when you complete a job on the platform',
  ],

  // ── Path B card — Ask Adjuster, FREE (help-measurements.html:588-599) ──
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

  // Shared select button on both path cards (help-measurements.html:583/599).
  cardSelectButton: 'Choose This Option',

  // ── Hover flow section (help-measurements.html:607-647) ──
  hoverSectionTitle: 'Aerial Roof Report',
  hoverSectionIntro:
    'An aerial roof measurement report — total squares and the area at each pitch, which contractors use to bid. It carries no ridge, hip, valley or eave lengths; a contractor who needs those can order a fuller report. We order it for you; there is nothing for you to photograph.',

  // Rebate callout (help-measurements.html:611) — D-291 financial terms (repriced from D-205's $150), LOCKED.
  // "<strong>How the $22.63 works:</strong> …" flattened.
  rebateCallout:
    "How the $22.63 works: You pay $22.63 now for an aerial roof measurement report. When your project is completed with an Otter Quotes contractor, the full $22.63 is rebated to your original payment method. Either way, the report stays with you.",

  // Hover steps (help-measurements.html:614-636).
  hoverStep1Title: 'Purchase Your Report',
  hoverStep1Text:
    'Pay the $22.63 fee securely. This covers your Aerial Roof Report.',
  hoverStep2Title: 'We Order It',
  hoverStep2Text:
    "We place the order with our measurement service using your property address. Nothing is required from you at this step.",
  hoverStep3Title: 'Receive Your Report',
  hoverStep3Text:
    "Our measurement service creates a detailed measurement report. We'll save it in your account — you'll get a notification when it's ready.",

  // Info callout (help-measurements.html:639) — "<strong>What you'll need:</strong> …" flattened.
  hoverWhatYouNeed:
    "What you'll need: Nothing. Your property address is already on file — that is all the report is built from.",

  // Hover purchase button (help-measurements.html:644).
  hoverPurchaseButton: 'Purchase Aerial Roof Report — $22.63',
  // Shared "go back" button (help-measurements.html:646/724).
  chooseDifferentButton: '← Choose Different Option',

  // ── Card form (help-measurements.html:649-659) ──
  hoverCardFormLead: '💳 Enter your card details to complete the $22.63 purchase:',
  hoverPayButton: 'Pay $22.63 Securely',
  hoverCancelButton: 'Cancel',

  // ── Hover payment success (help-measurements.html:663-676) ──
  hoverSuccessIcon: '📐',
  hoverSuccessTitle: 'Measurement Report Ordered',
  hoverSuccessText:
    'Your aerial roof measurement report is on its way. There is nothing else for you to do.',
  // "<strong>Next steps:</strong> …" flattened (help-measurements.html:671).
  hoverSuccessNextSteps:
    'Next steps: None — we take it from here.',
  // Shared return-to-dashboard button (help-measurements.html:675/742).
  returnToDashboardButton: 'Return to Dashboard',

  // ── Adjuster flow section (help-measurements.html:683-725) ──
  adjusterSectionTitle: 'Request Measurements from Your Adjuster',
  adjusterIntro:
    "If you're working with an insurance claim, we can request property measurements from your adjuster. Many adjusters take measurements during their inspection and can share them at no cost. (If you're paying out of pocket, the Aerial Roof Report is your best option.)",
  // "<strong>Good news:</strong> …" flattened (help-measurements.html:691).
  alreadySentEstimateNote:
    "Good news: We already sent an email to your adjuster requesting your insurance estimate. Since that email also requested measurements, you don't need to send another one. We'll capture any measurements they include in their response.",
  adjusterInfoTitle: 'Adjuster Information',
  adjusterInfoText:
    "Enter your adjuster's details. If you already provided this on the estimate page, it's pre-filled.",

  // Adjuster form labels + placeholders (help-measurements.html:699-711).
  adjusterNameLabel: 'Adjuster Name',
  adjusterNamePlaceholder: 'e.g., John Smith',
  adjusterEmailLabel: 'Adjuster Email',
  adjusterEmailPlaceholder: 'e.g., john.smith@insurance.com',
  adjusterPhoneLabel: 'Adjuster Phone',
  adjusterPhonePlaceholder: 'e.g., (317) 555-1234',
  requiredStar: '*',

  // Email preview (help-measurements.html:715-716).
  emailPreviewHeading: 'Email Preview',
  // The #emailPreview default text. Its updater (updateEmailPreview) is called-but-never-defined
  // in the static, and no preview body template exists in the file — so this placeholder is the
  // ONLY email-preview copy that actually ships. See header note + PR body.
  emailPreviewLoading: 'Loading...',

  // Followup note in the adjuster form (help-measurements.html:719) — "<strong>What happens
  // next:</strong> …" flattened.
  adjusterFollowupNote:
    "What happens next: Your adjuster replies straight to you. If you haven't heard back in 48 hours, call them directly to follow up.",
  // Send button (help-measurements.html:723).
  sendMeasurementEmailButton: 'Send Request to Adjuster',

  // ── Email success state (help-measurements.html:730-742) ──
  emailSuccessIcon: '✓',
  emailSuccessTitle: 'Measurement Request Sent',
  emailSuccessText:
    "We've emailed your adjuster requesting property measurements. Their reply goes straight to your own inbox. When the documents arrive, upload them here and we'll attach them to your claim.",
  // "<strong>48-Hour Follow-Up:</strong> …" flattened (help-measurements.html:738).
  emailSuccess48HourNote:
    "If you don't hear back: Adjusters often take a few days. If there's no reply after 48 hours, call your adjuster directly and ask them to send the documents by email.",

  // ── Operational status / transient button labels (help-measurements.html:801-1088) ──
  // User-facing toast + button-state strings the PR-2 page will render.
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
