#!/usr/bin/env python3
"""
gh-1617 / D-104: contractor credential-claim guard.

D-104 bars OtterQuote from making screening or credential claims about the
contractors on the marketplace. The site made them anyway: the phrase
"licensed, insured contractors" (and the "licensed and insured" variant)
appeared on 94 lines across 35 files -- homepage, landing page, how-it-works,
llms.txt, the referral and partner surfaces, the one-pagers, and 16 blog and
guide articles.

Our own gate supports neither half of the claim. Of the 8 contractors at
status='active', exactly 1 carries license_verified=true and exactly 1 carries
insurance_verified=true; 7 of the 8 carry license_path='not_provided'. There is
no screening step behind the word "licensed" and no coverage check behind the
word "insured" -- the copy asserted a gate the platform does not run.

gh-1617 removed the claim from 83 lines across 31 files (81 "licensed, insured"
occurrences plus 2 "vetted contractors" claims on partner-dashboard.html, the
same D-104 defect in different words). This script exists so the next
reintroduction fails CI on the introducing PR rather than being re-discovered
by hand.

A special sub-case worth naming, because it is the trap this guard is really
for: otterquote-deploy/blog/roofing-estimate-red-flags.html used to satisfy
D-104's letter by writing "the contractors competing for your project are
licensed and insured -- never described as 'vetted' or 'approved' by us." It
disclaimed the weaker word while asserting the stronger claim, and advertised
the compliance. Pattern 3 below catches that shape ("contractors ... are
licensed"), not just the fixed noun phrase.

gh-1617 pass 2 closed the bare-"licensed" class the first pass did not reach:
"licensed contractors" with no "insured" beside it, on 74 lines. The most
expensive were index.html's <meta name="description"> and og:description -- the
text Google renders under the homepage result -- plus how-it-works.html's three
meta tags and its JSON-LD HowTo description. 23 lines across 12 files were
reworded; the remaining 51 are consumer advice and stayed (see below).

Pass 2 also removed an affirmative verification PROMISE, which is worse than the
marketing copy because it is a first-person statement to a contractor in a
transactional email about what we do:
send-welcome-email/index.ts told every applicant "We verify your contractor
license(s) for each trade and municipality." We do not. D-217 (v77/v78) removed
the license requirement outright: v77 constrains contractors.license_path to
NULL or 'not_provided' -- there is no third value -- and v78 backfilled every
row to 'not_provided', so contractor_has_required_docs()'s license limb
(`EXISTS(contractor_licenses) OR license_path = 'not_provided'`) is satisfied
unconditionally. license_verified/insurance_verified are admin-only columns
(frozen against end-user writes by contractors_freeze_privileged_columns), and 1
of 8 active contractors carries each. What actually happens at that step is that
the contractor supplies license information and attests to it under the IC
24-5-11 attestation in contractor-pre-approval.html. The email now says so.
The two siblings found by the same grep -- the COI half of the same email, and
contractor-how-it-works.html's "We review your profile to confirm licensing and
insurance are in order" -- were reworded the same way.

Patterns (case-insensitive):
  1. "licensed, insured" / "licensed and insured" -- the noun-phrase form.
  2. "vetted / pre-screened / screened / background-checked / verified
     contractors" -- the screening-claim form.
  3. "<contractors|professionals|roofers|bidders> [on <surface>] are|is
     [all|fully] licensed|insured|vetted|screened|verified" -- the predicate
     form, which is how the claim gets reintroduced once the noun phrase is
     gone.
  4. the bare-"licensed" ROSTER forms (pass 2). Scoped to the shape in which
     "licensed <contractor|professional|roofer>" is OUR representation about who
     bids through us, NOT to the bare phrase, because the bare phrase is also
     how legitimate consumer advice is written and ~45 such lines remain in the
     repo on purpose. Deliberately five narrow patterns rather than one broad
     one plus a 45-entry allowlist: an allowlist that long stops being read, and
     the broad form would pressure a future author to weaken good advice ("ask
     to see their license") just to quiet the scanner. The five:
       4a. "<quotes|bids> from [up to 3 words] licensed contractors" -- the
           supply claim ("competing quotes from licensed contractors").
       4b. "licensed contractors ... <bid on|submit|compete|in your area|on your
           job|for your project>" -- the predicate claim.
       4c. "<connects|delivers|matches|puts|priced by> ... licensed contractors"
           -- the intermediation claim.
       4d. a standalone element whose whole text is "Licensed Local Contractors"
           -- the trust-badge form, which carries no sentence to key on.
       4e. "is a licensed contractor" -- the generated-bio form
           (contractor-about.html wrote this for any contractor who left
           about_us blank, making it OtterQuote's assertion, not theirs).
  5. the VERIFICATION PROMISE: "we|Otter Quotes ... <verify|confirm|validate|
     vet|screen|check> ... <licen*|insur*|coverage minimum|credential|
     background>" within one sentence. Negations are excluded from the gap, so
     the honest disclaimer this fix introduced ("We do not independently verify
     it") does not trip the scanner that required it.
  6. gh-2020 / D-104's other three barred words -- "approved" / "endorsed" /
     "certified" in reference to contractors, the same shape as patterns 2 and
     3 above (adjective-before-noun, and the predicate form). Only "vetted"
     was covered before this; these three appeared in no regex in the file.
     Anchored to a contractor-class noun rather than a bare word search, so
     that "pre-approval" (contractor-pre-approval.html, D-210's pre-approval
     gate, payout_approvals) never matches.

Three categories of match are legitimate and are ALLOWLISTed rather than
special-cased inline (same convention as check-10k-floor-phrasing.py and
check-payout-timing-copy-drift.py):
  (a) our DISCLAIMER of the position -- contractor-settings.html and
      react-app/app/contractor/settings/copy.ts say each contractor represents
      *itself* as licensed and insured. Removing that sentence would create the
      opposite defect: it is the text that tells the reader we do not vouch.
  (b) a contractor's own editable self-description or its placeholder --
      contractor-profile.html. That is the contractor's speech, not ours.
  (c) generic consumer advice where the subject is the HOMEOWNER's right or
      duty, not a representation about who is on our platform ("you have the
      right to choose any licensed, insured contractor", "use licensed,
      insured contractors who provide complete documentation"). Those
      statements are true, useful, and make no claim about our roster. Copy
      that tells the homeowner to check credentials THEMSELVES is the reason
      this category exists: deleting it would make the site worse, not more
      honest, so it is allowlisted rather than reworded.
  (d) a verification we genuinely perform or genuinely reserve -- the COI
      confirmation email an admin actually sends to a contractor's broker, and
      the contract clause that reserves the right to verify without promising
      that we routinely do.

Compliance guards, generators and tests are skipped wholesale (see SKIP_DIR_NAMES
and SKIP_FILE_MARKERS) -- a rule or an assertion has to be able to quote the
barred string.

Exit codes:
  0 -- no un-allowlisted violations
  1 -- new/undocumented contractor credential or screening claim found
"""
from __future__ import annotations
import pathlib
import re
import sys

REPO = pathlib.Path(__file__).resolve().parent.parent

SKIP_DIR_NAMES = {
    "node_modules", ".git", "__pycache__", "playwright-report", "test-results",
    ".next", "__tests__", "skills-for-code", "tools",
}
SKIP_FILE_MARKERS = (".test.", ".spec.")
SCAN_SUFFIXES = {".html", ".ts", ".tsx", ".js", ".mjs", ".txt"}

# Credential nouns the roster claims attach to (pass-2 patterns 4a-4c).
_CRED = r"(?:contractors?|professionals?|roofers?)"

# One non-sentence-ending character that is not part of a negation. Used as the
# gap in pattern 5 so "We do not independently verify it" cannot match while
# "We review your profile to confirm licensing ... " still does.
_NO_NEG = r"(?:(?!\bnot\b|n't|\bnever\b|\bcannot\b|\bdon\b)[^.])"

PATTERNS = [
    # gh-2121: "&" and "&amp;" count as "and" -- the homepage trust bar said
    # "Licensed &amp; Insured Contractors" and the old form slipped past.
    re.compile(r"licensed(?:,?\s+(?:and\s+)?|\s*(?:&amp;|&)\s*)insured", re.IGNORECASE),
    re.compile(
        r"\b(?:vetted|pre[- ]?screened|screened|background[- ]checked|"
        r"credential[- ]verified|license[- ]verified)\s+"
        r"(?:local\s+|roofing\s+)?contractors?\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:contractors?|professionals?|roofers?|bidders?)\s+"
        r"(?:on\s+[^.]{0,40}?\s+)?(?:are|is)\s+(?:all\s+|fully\s+)?"
        r"(?:licensed|insured|vetted|screened|verified|background[- ]checked)\b",
        re.IGNORECASE,
    ),
    # gh-2020 / D-104: "approved" / "endorsed" / "certified" are the three
    # barred words D-104 names that no pattern above catches -- only "vetted"
    # was covered. Anchored to a contractor-class noun (never a bare
    # \bapproved\b) because "approved" is load-bearing legitimate vocabulary
    # elsewhere in this repo: contractor-pre-approval.html is a real page,
    # D-210's three-artifact pre-approval gate is a real product flow, and
    # payout_approvals is a real table. "pre-approval"/"pre-approved" must
    # not match this pair -- verified against the repo's actual usage
    # (scripts/check-credential-claims.test.py plants a "pre-approval"
    # negative alongside the positive control).
    # adjective-before-noun, mirroring PATTERNS[1]'s shape.
    #
    # gh-2020 fix round 1 (Kevin, orchestrator verify pass): the leading \b
    # that gh-2020's body specifies is NOT sufficient to exclude
    # "pre-approved". A hyphen is a non-word character, so "pre-approved
    # contractors" carries a word boundary immediately before "approved" and
    # the \b form matches it. Measured, not assumed:
    #
    #   re.search(r"\b(?:approved|...)\s+(?:contractors?|...)",
    #             "our pre-approved contractors")   ->   "approved contractors"
    #
    # That is the exact false positive this issue forbids in its own words --
    # "pre-approval / pre-approved must not match -- verify that explicitly,
    # because \bapproved\b matches inside pre-approved in many naive
    # spellings" -- and it would have fired on D-210's real three-artifact
    # pre-approval flow and on contractor-pre-approval.html. The planted
    # negative in the sibling .test.py did not catch it because its fixture
    # said "pre-approval process" and "pre-approved to bid", neither of which
    # is followed by a contractor-class noun; the fixture now carries the
    # real hazard phrase.
    #
    # (?<![\w-]) forbids a preceding word character OR hyphen, which keeps
    # every genuine D-104 violation and drops the compound forms.
    re.compile(r"(?<![\w-])(?:approved|endorsed|certified)\s+"
               r"(?:local\s+|roofing\s+)?(?:contractors?|professionals?|roofers?|bidders?)\b",
               re.IGNORECASE),
    # predicate form, mirroring PATTERNS[2]'s shape
    re.compile(r"\b(?:contractors?|professionals?|roofers?|bidders?)\s+"
               r"(?:on\s+[^.]{0,40}?\s+)?(?:are|is)\s+(?:all\s+|fully\s+)?"
               r"(?:approved|endorsed|certified)\b", re.IGNORECASE),
    # -- pass 2: the bare-"licensed" roster forms (4a-4e) --
    # 4a: the supply claim -- "competing quotes/bids from licensed contractors".
    re.compile(
        r"(?:quotes?|bids?)\s+from\s+(?:\w+\s+){0,3}"
        r"licensed\s+(?:local\s+)?" + _CRED,
        re.IGNORECASE,
    ),
    # 4b: the predicate claim -- licensed contractors doing something for us.
    re.compile(
        r"\blicensed\s+(?:local\s+|roofing\s+(?:and\s+exterior\s+)?)?" + _CRED +
        r"\b[^.]{0,70}?\b(?:bid on|submit|compet|in your area|on your job|"
        r"on the platform|for your (?:project|job))",
        re.IGNORECASE,
    ),
    # 4c: the intermediation claim -- we connect/deliver/price via them.
    re.compile(
        r"\b(?:connects?|connecting|delivers?|matches?|puts?|priced\s+by|"
        r"sourced\s+from)\b[^.]{0,70}?"
        r"\blicensed\s+(?:local\s+|roofing\s+(?:and\s+exterior\s+)?)?" + _CRED,
        re.IGNORECASE,
    ),
    # 4d: the trust-badge form -- an element whose entire text is the claim.
    re.compile(r">\s*Licensed\s+(?:Local\s+|Roofing\s+)?Contractors?\s*<", re.IGNORECASE),
    # 4e: the generated-bio form -- we assert it on the contractor's behalf.
    re.compile(r"\bis\s+a\s+licensed\s+(?:local\s+)?contractor\b", re.IGNORECASE),
    # 5: the first-person verification promise. _NO_NEG keeps negations out of
    #    the gap so an honest "we do not verify" disclaimer never trips this.
    re.compile(
        r"\b(?:we|otter\s*quotes?)\b" + _NO_NEG + r"{0,45}?"
        r"\b(?:verif(?:y|ies)|confirms?|validates?|vets?|screens?|checks?)\b"
        r"[^.]{0,80}?"
        r"(?:licen[cs]|insur|coverage\s+minimum|credential|background)",
        re.IGNORECASE,
    ),
]

# (relative path, exact substring to match, reason)
ALLOWLIST = [
    (
        "contractor-settings.html",
        "Every contractor represents themselves &mdash; directly &mdash; as licensed, insured, and compliant with applicable law",
        "Our DISCLAIMER, not our claim -- it says the contractor represents itself. "
        "Deleting it would create the opposite D-104 defect.",
    ),
    (
        "react-app/app/contractor/settings/copy.ts",
        "Every contractor represents themselves — directly — as licensed, insured, and compliant with applicable law",
        "React twin of the contractor-settings.html disclaimer above -- same reason.",
    ),
    (
        "about.html",
        "check each contractor's license, insurance and reviews yourself",
        "gh-3380 / D-412 wording on the author page: it tells the homeowner to check credentials themselves "
        "and makes no claim that Otter Quotes screened or verified any contractor. Generic consumer advice.",
    ),
    (
        "contractor-profile.html",
        "Licensed, insured, and dedicated to the highest standards in workmanship",
        "The contractor's own editable 'why choose us' self-description and its "
        "placeholder default. Contractor speech, not an OtterQuote representation.",
    ),
    (
        "blog/what-to-do-after-storm-damages-roof.html",
        "You have the right to choose any licensed, insured contractor",
        "Consumer advice about the HOMEOWNER's right against carrier steering. "
        "True, and says nothing about who is on our platform. (Prose + JSON-LD twin.)",
    ),
    (
        "blog/does-homeowners-insurance-cover-roof-damage.html",
        "You can hire any licensed, insured contractor you choose",
        "Consumer advice about the homeowner's right to pick any contractor; the "
        "same paragraph says using OtterQuote is optional.",
    ),
    (
        "blog/what-is-recoverable-depreciation-roofing.html",
        "Use licensed, insured contractors who provide complete documentation",
        "Consumer advice on what the homeowner should require of whoever they hire, "
        "in a list of claim-payout mistakes. No platform subject.",
    ),
    (
        "blog/why-roofers-quote-different-prices.html",
        "A properly licensed, insured contractor carries general liability and workers' comp",
        "Explains an industry cost structure (why an uninsured operator bids lower). "
        "Generic, and makes no claim about our roster.",
    ),
    (
        "guides/how-to-file-property-damage-claim.html",
        "Use licensed, insured, local contractors.",
        "Consumer advice -- the sentence itself tells the homeowner to verify the "
        "license and demand a COI before work begins.",
    ),
    (
        "guides/how-to-file-property-damage-claim.html",
        "Select a licensed, insured local contractor and get the work done",
        "JSON-LD HowTo step name for the consumer-advice section allowlisted above; "
        "kept in sync with the visible copy deliberately.",
    ),
    (
        "guides/how-to-choose-contractor.html",
        "A licensed, insured contractor should also be a registered business entity",
        "Consumer advice on how the homeowner should evaluate any contractor.",
    ),
    (
        "guides/how-to-choose-contractor.html",
        "confirm that the subcontractors are also licensed and insured",
        "Consumer advice on what to ask a GC about its subs.",
    ),
    # ---- gh-1617 pass 2: the four lines the new patterns 4a/4b/4c/5 match
    # ---- that are legitimate. Everything else pass 2 matched was reworded.
    (
        "guides/how-to-file-property-damage-claim.html",
        "Having competing bids from multiple licensed contractors serves two purposes",
        "Consumer advice, not a supply claim: the paragraph directly under "
        "'Use licensed, insured, local contractors' tells the homeowner why to "
        "collect competing bids from whoever they hire. The sibling clause in "
        "the same line ('the bids you're receiving from licensed contractors') "
        "has the same homeowner subject. The OtterQuote CTA 12 lines below it "
        "is the line pass 2 reworded.",
    ),
    (
        "guides/how-to-negotiate-with-insurer.html",
        "If multiple licensed contractors in your area cannot complete the work within the adjuster's pricing",
        "Body prose making a market-pricing argument -- if nobody can do the job "
        "for the adjuster's number, the estimate is low. Says nothing about who "
        "bids through us; the two CTA boxes on the same page that did were "
        "reworded.",
    ),
    (
        "contractor-agreement.html",
        "Otter Quotes reserves the right to verify all licenses, insurance, and credentials at any time",
        "A RESERVED RIGHT, not a promise -- 'reserves the right to' is the "
        "opposite of an assertion that we routinely do it, and the clause is "
        "what lets us suspend a contractor whose credentials lapse. Removing it "
        "would cost us the enforcement hook and buy no honesty.",
    ),
    (
        "supabase/functions/admin-contractor-action/templates.ts",
        "We are writing to verify the Certificate of Insurance on file for",
        "A verification we actually perform: the body of the COI confirmation "
        "email an admin sends to the contractor's broker, which stamps "
        "insurance_verification_sent_at on the row. First person is accurate "
        "here because the action is happening as the sentence is sent. That it "
        "is admin-triggered per contractor -- not automatic at signup -- is "
        "also why the welcome email no longer promises it to everyone. "
        "(Matches on two lines: plain-text and HTML halves of the same email.) "
        "gh-1824 footer batch 3: this email body moved from index.ts to "
        "templates.ts so it could be unit-tested without importing index.ts's "
        "top-level serve() call -- path updated here to match, text unchanged.",
    ),
    # ---- gh-2020: hits from the new "approved/endorsed/certified" patterns
    # ---- (PATTERNS[3]/[4] above). None of these is OtterQuote representing
    # ---- its own contractors as vetted or certified to a homeowner.
    (
        "bids.html",
        "rows for active/approved contractors",
        "Source-code comment describing the contractors_public view's row "
        "filter (#534/D-218) -- an internal account-status predicate, never "
        "rendered to any user. Not a claim about contractor screening.",
    ),
    (
        "contractor-opportunities.html",
        "You must be an approved contractor to purchase this report.",
        "Contractor-facing gate message shown to a signed-out visitor on the "
        "contractor opportunities marketplace -- 'approved' here means "
        "accepted onto the platform (D-210's pre-approval/acceptance gate), "
        "addressed to the contractor about their own account, not a "
        "homeowner-facing claim that our contractors are vetted/certified.",
    ),
    (
        "js/auth.js",
        "Mirrors the CEO-approved contractor predicate (#543, see",
        "Source-code doc comment for an E2E-test-signal predicate (gh-397/#689) "
        "-- internal test-exclusion logic, never rendered to any user.",
    ),
    (
        "react-app/app/lib/test-signal.ts",
        "Mirrors the CEO-approved contractor predicate (#543, see",
        "React twin of the js/auth.js doc comment above -- same internal "
        "test-exclusion predicate, same reason.",
    ),
    (
        "react-app/app/(homeowner)/bids/use-bids-data.ts",
        "returns rows for active/approved contractors",
        "Source-code comment describing the same contractors_public view "
        "filter as the bids.html entry above (#534/D-218) -- internal "
        "account-status predicate, never rendered to any user.",
    ),
    (
        "react-app/app/(homeowner)/dashboard/use-dashboard-data.ts",
        "Predicate mirrors the CEO-approved contractor check (#543",
        "Source-code comment referencing the same internal E2E test-exclusion "
        "predicate (#543/#689) as the js/auth.js entry above.",
    ),
    (
        "react-app/app/(homeowner)/repair-intake/use-repair-intake-data.ts",
        "Predicate mirrors the CEO-approved contractor check (#543",
        "Source-code comment referencing the same internal E2E test-exclusion "
        "predicate (#543/#689) as the js/auth.js entry above.",
    ),
    (
        "blog/roof-shingle-warranty-tiers-explained.html",
        "the better tiers are only available when a certified contractor installs a full system of matched components",
        "Consumer education about MANUFACTURER certification programs (GAF "
        "Master Elite, Owens Corning Platinum Preferred, CertainTeed SELECT "
        "ShingleMaster) that gate warranty tiers -- a third party's "
        "certification, not an OtterQuote claim about our own roster.",
    ),
    (
        "blog/roof-shingle-warranty-tiers-explained.html",
        "When a certified contractor installs a complete system of the manufacturer's matched components",
        "Same manufacturer-certification consumer education as the entry "
        "above, describing how GAF/Owens Corning/CertainTeed system "
        "warranties work -- not a platform claim.",
    ),
    (
        "blog/roof-shingle-warranty-tiers-explained.html",
        "plus one or more upgraded system warranties available only through certified contractors",
        "Same manufacturer-certification consumer education -- explains why "
        "upgraded warranty tiers require a manufacturer-certified installer.",
    ),
    (
        "blog/roof-shingle-warranty-tiers-explained.html",
        "GAF</strong> pairs its shingles with system warranties available through Master Elite and Certified contractors",
        "Same manufacturer-certification consumer education -- names GAF's "
        "own certification tiers, not an OtterQuote representation.",
    ),
    (
        "blog/roof-shingle-warranty-tiers-explained.html",
        "ask each contractor which tier they're actually registering and whether they hold the certification it requires",
        "Consumer advice telling the HOMEOWNER to ask about manufacturer "
        "certification themselves -- the opposite of an OtterQuote claim "
        "that our contractors are certified.",
    ),
    (
        "blog/roof-shingle-warranty-tiers-explained.html",
        "Why do I need a certified contractor for the best warranty?",
        "FAQ heading (prose + JSON-LD twin) explaining the manufacturer-"
        "certification concept to homeowners -- consumer education, not a "
        "platform claim.",
    ),
    (
        "guides/how-to-read-contractor-estimate.html",
        "Certified Roofing Professional required for Advantage tier",
        "Table cell in a manufacturer warranty-tier comparison -- describes "
        "what the MANUFACTURER requires for its own tier, not an OtterQuote "
        "claim about our roster.",
    ),
    (
        "guides/how-to-read-contractor-estimate.html",
        "or one might be a system warranty from a certified contractor",
        "Consumer advice telling the homeowner to compare warranty tiers and "
        "ask each contractor directly -- 'Ask each contractor to describe the "
        "specific warranty document' is the very next sentence.",
    ),
    (
        "guides/how-to-read-contractor-estimate.html",
        "whether it requires a certified contractor, and whether the contractor holds that certification",
        "Consumer advice telling the homeowner to verify manufacturer "
        "certification directly on the manufacturer's own website -- the "
        "sentence's own next clause says exactly that.",
    ),
    (
        "guides/siding-bid-comparison.html",
        "Where contractors are licensed, you can look up the license with the agency that issued it",
        "Consumer advice: tells the homeowner to check the contractor's own licence "
        "with the issuing agency; not a claim about contractors on the platform. "
        "CRO RUN 52, gh-2448/gh-2449.",
    ),
    (
        "guides/multiple-bids-roof-insurance-claim.html",
        "Are you licensed and insured? Can I see proof?",
        "Consumer advice: a question the homeowner asks each contractor, asking to see "
        "the contractor's own licence/insurance proof; not a claim about contractors "
        "on the platform. CRO RUN 52, gh-2448/gh-2449.",
    ),
    (
        "guides/roof-bid-much-lower-than-the-others.html",
        "Ask for copies of the contractor&rsquo;s liability insurance coverage and workers&rsquo; compensation certificates.",
        "Consumer advice, attributed to the NRCA (and the FTC in the next sentence) -- it "
        "tells the homeowner to demand the certificates and to check the license with the "
        "state or county. Generic guidance, no claim about our roster.",
    ),
    (
        "guides/manufacturer-backed-roof-warranties.html",
        "GAF says a contractor enrolled in its program is not a GAF employee or agent, and that contractors in its program must be licensed and insured where required",
        "Attributed statement of what the MANUFACTURER (GAF) says about its own "
        "contractor program, cited to GAF's own page -- not a claim about contractors "
        "on the OtterQuote platform. CRO RUN 65, gh-2904.",
    ),
    (
        "blog/storm-chaser-roofing-scams.html",
        "FTC, 2003</a>, advises dealing with licensed and insured contractors",
        "Generic consumer advice to verify your own contractor's insurance and any "
        "license your area requires, sourced to the FTC (2003); no claim about "
        "marketplace contractors.",
    ),
    (
        "blog/storm-chaser-roofing-scams.html",
        "deal only with licensed and insured contractors; take your time before signing",
        "Sources blurb summarizing the FTC (2003) release; generic consumer advice, "
        "no claim about marketplace contractors.",
    ),
    (
        "guides/metal-roof-vs-asphalt-shingle-bids.html",
        "It advises checking that an installer is licensed, insured and carries workers' compensation coverage",
        "Attributed statement of what the Metal Roofing Alliance's buyer's guide advises the "
        "HOMEOWNER to check about any installer, cited to that guide -- not a claim about "
        "contractors on the OtterQuote platform. gh-3415.",
    ),
]


def iter_candidate_files():
    for path in REPO.rglob("*"):
        if not path.is_file():
            continue
        if path.suffix not in SCAN_SUFFIXES:
            continue
        if any(part in SKIP_DIR_NAMES for part in path.parts):
            continue
        if any(marker in path.name for marker in SKIP_FILE_MARKERS):
            continue
        yield path


def is_allowlisted(rel_path: str, line: str) -> bool:
    for allow_path, allow_substr, _reason in ALLOWLIST:
        if rel_path == allow_path and allow_substr.lower() in line.lower():
            return True
    return False


def main() -> int:
    hits: list[str] = []
    files_scanned = 0
    for path in iter_candidate_files():
        files_scanned += 1
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        rel_path = str(path.relative_to(REPO)).replace("\\", "/")
        for lineno, line in enumerate(text.splitlines(), start=1):
            if not any(p.search(line) for p in PATTERNS):
                continue
            if is_allowlisted(rel_path, line):
                continue
            hits.append(f"{rel_path}:{lineno}: {line.strip()[:160]}")

    if hits:
        print("FAIL: contractor credential/screening claim found (D-104/gh-1617):")
        for h in hits:
            print(f"  - {h}")
        print(
            "\nD-104 bars screening and credential claims about the contractors on the "
            "marketplace, and the data does not support one: of 8 active contractors, 1 "
            "has license_verified=true, 1 has insurance_verified=true, and 7 have "
            "license_path='not_provided' -- a value D-217/v77 constrains to NULL or "
            "'not_provided', so the license limb of the doc gate is satisfied "
            "unconditionally. Every hit must be either (a) reworded to drop the "
            "credential claim -- say what the platform actually does (contractors "
            "compete for the project; the contractor supplies and attests to their own "
            "license information; the homeowner confirms credentials before hiring) -- "
            "or (b) added to ALLOWLIST in this script with a stated reason if it is a "
            "disclaimer, contractor speech, generic consumer advice, or a verification "
            "we genuinely perform.\n"
            "Do NOT satisfy this scanner by deleting copy that tells the homeowner to "
            "check credentials themselves. That copy is the point; allowlist it."
        )
        return 1

    print(f"PASS: check-credential-claims: {files_scanned} files scanned, "
          f"0 violations ({len(ALLOWLIST)} allowlisted entries, D-104/gh-1617).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
