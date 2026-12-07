/**
 * blog-guides-redirect.ts — Netlify Edge Function (gh-1745, PR #1789 fix round 1)
 *
 * Intercepts the 27 extensionless /blog/ and /guides/ paths listed below and
 * 301s each to its .html twin, running AHEAD of Netlify's built-in Pretty
 * URLs post-processing.
 *
 * Why this exists on top of the `_redirects` rules already added for gh-1745:
 * a fresh-context reviewer curled all 6 intended redirects on the deploy
 * preview and got 200 on every one, never 301 (REVIEW: FAIL on PR #1789,
 * 2026-09-07). Cross-check against a structurally identical *pre-existing*
 * rule in the same file (`/partners /partners.html 301`) reproduced the
 * same failure on both the preview and production — Pretty URLs dual-serves
 * the extensionless path as its own 200 ahead of `_redirects` ever being
 * consulted. This repo has hit exactly this conflict twice before, both
 * resolved the same way, not by disabling Pretty URLs sitewide (rejected
 * both times — see the gh-1540 comment block in netlify.toml — because that
 * removes case/trailing-slash canonicalization for every other page on the
 * site to fix a handful of paths):
 *   - gh-1540: netlify/edge-functions/recruit-redirect.ts
 *   - gh-1598: netlify/edge-functions/admin-auth-gate.ts (pattern widened)
 *
 * The `_redirects` rules added for gh-1745 are left in place unchanged as
 * the documented source of truth (same convention as recruit-redirect.ts);
 * this function exists solely to win the race against Pretty URLs for
 * these 27 literal paths (gh-1745 wave 2, CRO RUN 20, widened from the
 * original 6). Everything else on the site — every other page,
 * every other `_redirects` rule — is untouched: this matches on exact
 * pathname only, no wildcard, so it cannot catch any path outside the 27
 * listed below.
 *
 * 301 (not a 200 rewrite like recruit-redirect.ts) because gh-1745 is a
 * duplicate-content / search-signal-split issue: the point is for the
 * extensionless URL to stop being independently indexable, which requires
 * search engines to see a redirect, not a second 200. Modeled on
 * ref-redirect.ts's Response.redirect() usage rather than recruit-redirect's
 * context.rewrite().
 *
 * Fail-open: if anything here throws (malformed req.url, edge runtime
 * issue), context.next() hands the request to Netlify's normal pipeline —
 * reproducing today's pre-fix behavior (a 200 on the extensionless path)
 * rather than a 500. A page that keeps 200-ing is strictly better than one
 * that errors.
 */

const REDIRECT_MAP: Record<string, string> = {
  '/blog/what-to-do-after-storm-damages-roof':
    '/blog/what-to-do-after-storm-damages-roof.html',
  '/blog/how-to-negotiate-better-roof-repair-insurance-claim':
    '/blog/how-to-negotiate-better-roof-repair-insurance-claim.html',
  '/guides/how-to-file-property-damage-claim':
    '/guides/how-to-file-property-damage-claim.html',
  '/guides/how-to-choose-contractor':
    '/guides/how-to-choose-contractor.html',
  '/guides/how-to-negotiate-with-insurer':
    '/guides/how-to-negotiate-with-insurer.html',
  '/guides/how-to-read-contractor-estimate':
    '/guides/how-to-read-contractor-estimate.html',

  // gh-1745 wave 2 (CRO RUN 20): the remaining 12 /blog/ articles that
  // had a .html twin but no entry here -- same mechanism, same reasoning
  // as the six above, extended to the full set per the CLOSE-REVIEW: FAIL
  // finding on the issue (6 of 18 content pages covered; these 12 were
  // still serving byte-identical duplicate content on both URL forms).
  '/blog/aerial-roof-measurement-reports':
    '/blog/aerial-roof-measurement-reports.html',
  '/blog/does-homeowners-insurance-cover-roof-damage':
    '/blog/does-homeowners-insurance-cover-roof-damage.html',
  '/blog/hail-vs-wind-roof-damage':
    '/blog/hail-vs-wind-roof-damage.html',
  '/blog/public-adjuster-vs-diy-roof-claim':
    '/blog/public-adjuster-vs-diy-roof-claim.html',
  '/blog/rcv-vs-acv-roof-insurance':
    '/blog/rcv-vs-acv-roof-insurance.html',
  '/blog/roof-shingle-warranty-tiers-explained':
    '/blog/roof-shingle-warranty-tiers-explained.html',
  '/blog/roofing-estimate-red-flags':
    '/blog/roofing-estimate-red-flags.html',
  '/blog/storm-chaser-roofing-scams':
    '/blog/storm-chaser-roofing-scams.html',
  '/blog/what-is-recoverable-depreciation-roofing':
    '/blog/what-is-recoverable-depreciation-roofing.html',
  '/blog/what-is-scope-of-loss-roofing':
    '/blog/what-is-scope-of-loss-roofing.html',
  '/blog/when-not-to-file-roof-insurance-claim':
    '/blog/when-not-to-file-roof-insurance-claim.html',
  '/blog/why-roofers-quote-different-prices':
    '/blog/why-roofers-quote-different-prices.html',

  // gh-1745 wave 3: posts added after wave 2, plus the index.html twins.
  '/blog/hail-damage-roof-inspection-first-72-hours':
    '/blog/hail-damage-roof-inspection-first-72-hours.html',
  '/blog/how-long-does-roof-insurance-claim-take-indiana':
    '/blog/how-long-does-roof-insurance-claim-take-indiana.html',
  '/blog/index.html': '/blog/',
  '/guides/index.html': '/guides/',

  // CRO RUN 52 / gh-2448 + gh-2449 (#2423): four week-1 guide pages -- same
  // extensionless -> .html 301 as above so each is not dual-served.
  '/guides/multiple-bids-roof-insurance-claim':
    '/guides/multiple-bids-roof-insurance-claim.html',

  // gh-3380: the 7 /guides/topics/ hubs, same mechanism as the content pages above.
  '/guides/topics/claims-first-steps':
    '/guides/topics/claims-first-steps.html',
  '/guides/topics/claims-settlement':
    '/guides/topics/claims-settlement.html',
  '/guides/topics/choosing-contractor':
    '/guides/topics/choosing-contractor.html',
  '/guides/topics/comparing-bids':
    '/guides/topics/comparing-bids.html',
  '/guides/topics/siding-gutters-windows':
    '/guides/topics/siding-gutters-windows.html',
  '/guides/topics/shingles-warranties':
    '/guides/topics/shingles-warranties.html',
  '/guides/topics/timing-after-storm':
    '/guides/topics/timing-after-storm.html',
  '/guides/roof-bid-comparison-worksheet':
    '/guides/roof-bid-comparison-worksheet.html',
  // gh-2905: the roofing bid comparison tool page, same extensionless -> .html 301.
  '/guides/roof-bid-comparison-tool':
    '/guides/roof-bid-comparison-tool.html',
  '/guides/siding-bid-comparison':
    '/guides/siding-bid-comparison.html',
  '/guides/gutter-bid-comparison':
    '/guides/gutter-bid-comparison.html',
  '/guides/roof-replacement-cost-breakdown':
    '/guides/roof-replacement-cost-breakdown.html',
  '/guides/after-adjuster-estimate-next-steps':
    '/guides/after-adjuster-estimate-next-steps.html',
  '/guides/contractor-bid-higher-than-insurance-estimate':
    '/guides/contractor-bid-higher-than-insurance-estimate.html',
  '/guides/prove-date-of-loss-hail':
    '/guides/prove-date-of-loss-hail.html',
  '/guides/show-contractor-insurance-estimate':
    '/guides/show-contractor-insurance-estimate.html',
  '/guides/window-replacement-bid-comparison':
    '/guides/window-replacement-bid-comparison.html',
  '/guides/siding-replacement-cost-factors':
    '/guides/siding-replacement-cost-factors.html',
  '/guides/hail-damage-found-months-later':
    '/guides/hail-damage-found-months-later.html',
  '/guides/roofers-backed-up-after-storm':
    '/guides/roofers-backed-up-after-storm.html',
  '/guides/online-roof-bids-no-salesperson':
    '/guides/online-roof-bids-no-salesperson.html',
  '/guides/competitive-roof-bids-vs-single-referral':
    '/guides/competitive-roof-bids-vs-single-referral.html',
  // gh-3629: the combined page is deleted; this entry goes straight to the Thumbtack guide (one hop, no chain).
  '/guides/otter-quotes-vs-thumbtack-angi':
    '/guides/otter-quotes-vs-thumbtack.html',
  '/guides/exterior-projects-one-contractor-or-separate-bids':
    '/guides/exterior-projects-one-contractor-or-separate-bids.html',
  '/guides/metal-roof-vs-asphalt-shingle-bids':
    '/guides/metal-roof-vs-asphalt-shingle-bids.html',
  '/guides/hail-damaged-windows-gutters-bids':
    '/guides/hail-damaged-windows-gutters-bids.html',
  '/guides/gutter-replacement-cost-factors':
    '/guides/gutter-replacement-cost-factors.html',
  '/guides/window-replacement-cost-factors':
    '/guides/window-replacement-cost-factors.html',
  '/guides/second-storm-open-claim':
    '/guides/second-storm-open-claim.html',
  '/guides/hail-damaged-siding-matching-bids':
    '/guides/hail-damaged-siding-matching-bids.html',
  '/guides/roof-insurance-check-mortgage-contractor-payment':
    '/guides/roof-insurance-check-mortgage-contractor-payment.html',
  '/guides/roof-replacement-in-cold-weather':
    '/guides/roof-replacement-in-cold-weather.html',
  '/guides/how-long-does-roof-replacement-take':
    '/guides/how-long-does-roof-replacement-take.html',
  '/guides/drip-edge-roof-replacement-bid':
    '/guides/drip-edge-roof-replacement-bid.html',
  '/guides/roof-ventilation-in-your-replacement-bid':
    '/guides/roof-ventilation-in-your-replacement-bid.html',
  '/guides/roof-valleys-open-closed-woven-in-your-bid':
    '/guides/roof-valleys-open-closed-woven-in-your-bid.html',
  '/guides/roofing-nails-vs-staples-in-your-bid':
    '/guides/roofing-nails-vs-staples-in-your-bid.html',
  '/guides/window-replacement-in-winter-what-your-bid-should-say':
    '/guides/window-replacement-in-winter-what-your-bid-should-say.html',
  '/guides/siding-installation-in-cold-weather-what-to-ask':
    '/guides/siding-installation-in-cold-weather-what-to-ask.html',
  '/guides/gutter-installation-in-winter-what-to-ask':
    '/guides/gutter-installation-in-winter-what-to-ask.html',
  '/guides/roof-change-orders-hidden-damage':
    '/guides/roof-change-orders-hidden-damage.html',
  '/guides/roofing-contract-checklist-before-you-sign':
    '/guides/roofing-contract-checklist-before-you-sign.html',
  '/guides/roof-bid-much-lower-than-the-others':
    '/guides/roof-bid-much-lower-than-the-others.html',
  '/guides/roof-underlayment-ice-barrier-bid':
    '/guides/roof-underlayment-ice-barrier-bid.html',
  '/guides/roof-permit-in-your-bid':
    '/guides/roof-permit-in-your-bid.html',
  '/guides/starter-strip-ridge-cap-bid':
    '/guides/starter-strip-ridge-cap-bid.html',
  '/guides/roof-tarp-while-you-wait-for-repairs':
    '/guides/roof-tarp-while-you-wait-for-repairs.html',
  '/guides/roof-repair-overlay-or-replacement-bids':
    '/guides/roof-repair-overlay-or-replacement-bids.html',
  '/guides/roof-flashing-replacement-bid':
    '/guides/roof-flashing-replacement-bid.html',
  '/guides/roof-wind-ratings-explained':
    '/guides/roof-wind-ratings-explained.html',
  '/guides/class-4-impact-resistant-shingles':
    '/guides/class-4-impact-resistant-shingles.html',
  '/guides/algae-resistant-shingle-warranties':
    '/guides/algae-resistant-shingle-warranties.html',
  '/guides/contractor-workmanship-warranty':
    '/guides/contractor-workmanship-warranty.html',
  '/guides/limited-lifetime-shingle-warranty':
    '/guides/limited-lifetime-shingle-warranty.html',
  '/guides/manufacturer-backed-roof-warranties':
    '/guides/manufacturer-backed-roof-warranties.html',
  '/guides/contractor-offers-to-waive-deductible':
    '/guides/contractor-offers-to-waive-deductible.html',
  '/guides/hire-roofer-paying-out-of-pocket':
    '/guides/hire-roofer-paying-out-of-pocket.html',

  // CRO RUN 52 / #2423: generated /locations/ pages -- the index.html twin 301s to the
  // trailing-slash URL (same class as /blog/index.html above).
  '/locations/index.html': '/locations/',
  '/locations/allen-county-in/roofing/index.html':
    '/locations/allen-county-in/roofing/',
  '/locations/avon-city-in/roofing/index.html':
    '/locations/avon-city-in/roofing/',
  '/locations/bartholomew-county-in/roofing/index.html':
    '/locations/bartholomew-county-in/roofing/',
  '/locations/blount-county-tn/roofing/index.html':
    '/locations/blount-county-tn/roofing/',
  '/locations/boone-county-in/roofing/index.html':
    '/locations/boone-county-in/roofing/',
  '/locations/brownsburg-city-in/roofing/index.html':
    '/locations/brownsburg-city-in/roofing/',
  '/locations/butler-county-oh/roofing/index.html':
    '/locations/butler-county-oh/roofing/',
  '/locations/carmel-city-in/roofing/index.html':
    '/locations/carmel-city-in/roofing/',
  '/locations/cuyahoga-county-oh/roofing/index.html':
    '/locations/cuyahoga-county-oh/roofing/',
  '/locations/davidson-county-tn/roofing/index.html':
    '/locations/davidson-county-tn/roofing/',
  '/locations/delaware-county-in/roofing/index.html':
    '/locations/delaware-county-in/roofing/',
  '/locations/delaware-county-oh/roofing/index.html':
    '/locations/delaware-county-oh/roofing/',
  '/locations/fishers-city-in/roofing/index.html':
    '/locations/fishers-city-in/roofing/',
  '/locations/franklin-county-oh/roofing/index.html':
    '/locations/franklin-county-oh/roofing/',
  '/locations/greenwood-city-in/roofing/index.html':
    '/locations/greenwood-city-in/roofing/',
  '/locations/hamilton-county-in/roofing/index.html':
    '/locations/hamilton-county-in/roofing/',
  '/locations/hamilton-county-oh/roofing/index.html':
    '/locations/hamilton-county-oh/roofing/',
  '/locations/hamilton-county-tn/roofing/index.html':
    '/locations/hamilton-county-tn/roofing/',
  '/locations/hancock-county-in/roofing/index.html':
    '/locations/hancock-county-in/roofing/',
  '/locations/hendricks-county-in/roofing/index.html':
    '/locations/hendricks-county-in/roofing/',
  '/locations/jackson-county-mo/roofing/index.html':
    '/locations/jackson-county-mo/roofing/',
  '/locations/johnson-county-in/roofing/index.html':
    '/locations/johnson-county-in/roofing/',
  '/locations/knox-county-tn/roofing/index.html':
    '/locations/knox-county-tn/roofing/',
  '/locations/lake-county-in/roofing/index.html':
    '/locations/lake-county-in/roofing/',
  '/locations/lake-county-oh/roofing/index.html':
    '/locations/lake-county-oh/roofing/',
  '/locations/lorain-county-oh/roofing/index.html':
    '/locations/lorain-county-oh/roofing/',
  '/locations/lucas-county-oh/roofing/index.html':
    '/locations/lucas-county-oh/roofing/',
  '/locations/madison-county-in/roofing/index.html':
    '/locations/madison-county-in/roofing/',
  '/locations/marion-county-in/roofing/index.html':
    '/locations/marion-county-in/roofing/',
  '/locations/monroe-county-in/roofing/index.html':
    '/locations/monroe-county-in/roofing/',
  '/locations/montgomery-county-oh/roofing/index.html':
    '/locations/montgomery-county-oh/roofing/',
  '/locations/montgomery-county-tn/roofing/index.html':
    '/locations/montgomery-county-tn/roofing/',
  '/locations/morgan-county-in/roofing/index.html':
    '/locations/morgan-county-in/roofing/',
  '/locations/noblesville-city-in/roofing/index.html':
    '/locations/noblesville-city-in/roofing/',
  '/locations/putnam-county-in/roofing/index.html':
    '/locations/putnam-county-in/roofing/',
  '/locations/rutherford-county-tn/roofing/index.html':
    '/locations/rutherford-county-tn/roofing/',
  '/locations/shelby-county-in/roofing/index.html':
    '/locations/shelby-county-in/roofing/',
  '/locations/shelby-county-tn/roofing/index.html':
    '/locations/shelby-county-tn/roofing/',
  '/locations/st-joseph-county-in/roofing/index.html':
    '/locations/st-joseph-county-in/roofing/',
  '/locations/st-louis-county-mo/roofing/index.html':
    '/locations/st-louis-county-mo/roofing/',
  '/locations/stark-county-oh/roofing/index.html':
    '/locations/stark-county-oh/roofing/',
  '/locations/sullivan-county-tn/roofing/index.html':
    '/locations/sullivan-county-tn/roofing/',
  '/locations/summit-county-oh/roofing/index.html':
    '/locations/summit-county-oh/roofing/',
  '/locations/sumner-county-tn/roofing/index.html':
    '/locations/sumner-county-tn/roofing/',
  '/locations/tippecanoe-county-in/roofing/index.html':
    '/locations/tippecanoe-county-in/roofing/',
  '/locations/warren-county-oh/roofing/index.html':
    '/locations/warren-county-oh/roofing/',
  '/locations/washington-county-tn/roofing/index.html':
    '/locations/washington-county-tn/roofing/',
  '/locations/westfield-city-in/roofing/index.html':
    '/locations/westfield-city-in/roofing/',
  '/locations/williamson-county-tn/roofing/index.html':
    '/locations/williamson-county-tn/roofing/',
  '/locations/wilson-county-tn/roofing/index.html':
    '/locations/wilson-county-tn/roofing/',
  '/locations/zionsville-city-in/roofing/index.html':
    '/locations/zionsville-city-in/roofing/',
};

export default async (req: Request, context: any) => {
  try {
    const url = new URL(req.url);
    const target = REDIRECT_MAP[url.pathname];
    if (!target) return await context.next();

    const dest = new URL(target, url.origin);
    // Forward any incoming query string unchanged (cache-busting params,
    // utm_* tracking, etc.) — none of these pages expect query params
    // today, but there's no reason to drop them on the way to the .html twin.
    url.searchParams.forEach((value, key) => dest.searchParams.set(key, value));

    return Response.redirect(dest.toString(), 301);
  } catch {
    return await context.next();
  }
};

export const config = { path: Object.keys(REDIRECT_MAP) };
