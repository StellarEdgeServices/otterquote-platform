/**
 * gh-3862 / P23 -- the copy sweep that ships the D-422 charge-step wording dark.
 * Source-level guard (no browser, no network, no database):
 *   T1  terms.html: the Section 8.5 heading carries id="section-8-5" (the anchor the charge step links to)
 *   T2  terms.html: Section 8.5 carries no "3D" and no "non..." word; the 8.4 / 8.5 wording is otherwise untouched (the only
 *       difference from the pre-sweep text is that id plus the two approved additions in T3)
 *   T3  terms.html: Dustin's approved 8.5 sentence ("If we cannot deliver the report, Otter Quotes refunds the Measurement Fee in full.",
 *       'OK', #3862 comment 7355609602) is in 8.5, and 8.4 carries the matching cross-reference
 *   S1  help-measurements.html (static): the paid card path is gated by CONFIG.MEASUREMENT_CHARGE_ENABLED === true; with no flag the
 *       card is removed from the page and selectPath('hover') does nothing (the REAL selectPath, run in a vm)
 *   S2  help-measurements.html: the gate does not set the flag anywhere (js/config.js and every other file stay without it)
 *   R1  react copy.ts: the four decided D-422 strings, byte-for-byte (hand-typed here, not imported)
 * Negative controls: the same assertions run on the pre-sweep text (a Section 8.5 heading without the id; a static page without the
 * gate) and must FAIL on it.
 * Run: node tests/gh3862-copy-sweep.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function ok(cond, label) { if (cond) { console.log('PASS: ' + label); pass++; } else { console.log('FAIL: ' + label); fail++; } }
const read = (p) => fs.readFileSync(path.join(repoRoot, p), 'utf8');

// ── T1 / T2 ──
const hasAnchor = (terms) => /<h3 id="section-8-5">8\.5 Measurement Fee and Rebate<\/h3>/.test(terms);
const section85 = (terms) => {
  const a = terms.indexOf('8.5 Measurement Fee and Rebate</h3>');
  const b = terms.indexOf('<h3', a + 10);
  return terms.slice(a, b > a ? b : a + 6000);
};
const terms = read('terms.html');
ok(hasAnchor(terms), 'T1 terms.html: the Section 8.5 heading has id="section-8-5"');
ok(!hasAnchor(terms.replace(' id="section-8-5"', '')), 'T1 negative control: the pre-sweep heading (no id) fails the anchor check');
const s85 = section85(terms);
ok(s85.length > 500, 'T2 setup: Section 8.5 text found (' + s85.length + ' chars)');
ok(!/3D/.test(s85), 'T2 Section 8.5 carries no "3D"');
ok(!/\bnon-\w+|\bnonrefundable/i.test(s85), 'T2 Section 8.5 carries no "non-..." (non-refundable and the like) word');
ok(/\bnon-refundable\b/i.test(terms.slice(terms.indexOf('8.4 No Refunds'), terms.indexOf('8.5 Measurement Fee and Rebate'))), 'T2 control: the "non..." matcher does see "non-refundable" in 8.4 (the matcher is live)');
ok(/\$22\.63 USD/.test(s85) && /refund the Measurement Fee in full/.test(s85), 'T2 the 8.5 rebate text is still there, untouched');

const SENT85 = 'If we cannot deliver the report, Otter Quotes refunds the Measurement Fee in full.';
const XREF84 = 'This Section 8.4 also does not apply to the refund of the Measurement Fee described in Section 8.5 if we cannot deliver the report.';
const s84 = terms.slice(terms.indexOf('8.4 No Refunds'), terms.indexOf('8.5 Measurement Fee and Rebate'));
ok(s85.includes(SENT85), 'T3 Section 8.5 carries the approved failed-delivery refund sentence');
ok(s84.includes(XREF84), 'T3 Section 8.4 carries the matching cross-reference');
ok(!terms.replace(SENT85, '').includes(SENT85) && !s85.replace(SENT85, '').includes(SENT85), 'T3 the 8.5 sentence appears exactly once');
ok(!section85(terms.replace(SENT85, '')).includes(SENT85), 'T3 negative control: the pre-amendment 8.5 text fails the sentence check');
ok(!/non-\w+/i.test(SENT85 + XREF84.replace('does not apply', '')), 'T3 the new sentences add no "non-..." word');

// ── S1 / S2 ──
const html = read('help-measurements.html');
ok(/id="hoverPathCard" onclick="selectPath\('hover'\)"/.test(html), 'S1 the paid card has an id the gate can remove');
ok(/CONFIG\.MEASUREMENT_CHARGE_ENABLED === true/.test(html), 'S1 the gate reads CONFIG.MEASUREMENT_CHARGE_ENABLED === true');

function runGate(src, config) {
  const removed = [];
  const els = { hoverPathCard: { remove() { removed.push('hoverPathCard'); } } };
  const ctx = {
    document: { getElementById: (id) => els[id] ?? null, querySelectorAll: () => [] },
    window: { scrollTo() {} }, gtag() {}, setTimeout: (f) => f(), event: { currentTarget: { closest: () => ({ classList: { add() {} } }) } },
  };
  if (config !== undefined) ctx.CONFIG = config;
  vm.createContext(ctx);
  const a = src.indexOf('const MEASUREMENT_CHARGE_ON');
  const b = src.indexOf('function goBack()');
  try { vm.runInContext(src.slice(a, b) + '\n;globalThis.__sel = selectPath; globalThis.__on = MEASUREMENT_CHARGE_ON;', ctx); }
  catch (e) { return { removed, shown: [], on: undefined }; }
  const shown = [];
  ctx.document.getElementById = (id) => { if (id === 'pathSelection' || id === 'hoverSection' || id === 'adjusterSection') return { style: {}, classList: { add() { shown.push(id); }, remove() {} } }; return els[id] ?? null; };
  ctx.__sel('hover');
  return { removed, shown, on: ctx.__on };
}
const off = runGate(html, undefined);
ok(off.on === false && off.removed.includes('hoverPathCard'), 'S1 no CONFIG flag: the paid card is removed from the page');
ok(!off.shown.includes('hoverSection'), 'S1 no CONFIG flag: selectPath("hover") does not open the card flow');
const offFalse = runGate(html, { MEASUREMENT_CHARGE_ENABLED: false });
ok(offFalse.on === false && offFalse.removed.length === 1, 'S1 flag false: card removed');
const offTruthy = runGate(html, { MEASUREMENT_CHARGE_ENABLED: 'true' });
ok(offTruthy.on === false && offTruthy.removed.length === 1, 'S1 flag the string "true": still OFF (strict === true)');
const on = runGate(html, { MEASUREMENT_CHARGE_ENABLED: true });
ok(on.on === true && on.removed.length === 0 && on.shown.includes('hoverSection'), 'S1 flag true: the card stays and selectPath("hover") opens it');
// negative control: the pre-sweep page (gate removed) leaves the card live and opens the flow with no flag.
const preSweep = html.replace(/const MEASUREMENT_CHARGE_ON = [^\n]*\n/, 'const MEASUREMENT_CHARGE_ON = true;\n');
const pre = runGate(preSweep, undefined);
ok(pre.removed.length === 0 && pre.shown.includes('hoverSection'), 'S1 negative control: without the gate the card stays and selectPath("hover") opens the paid flow');
ok(!/MEASUREMENT_CHARGE_ENABLED\s*[:=]\s*true/.test(read('js/config.js')), 'S2 js/config.js does not set the flag to true (stays OFF; main now defines it as false)');

// ── R1 ──
const copy = read('react-app/app/(homeowner)/help-measurements/copy.ts');
const D422 = [
  'Last step: pay for your measurement report',
  'You pay $22.63 for an aerial roof measurement report, and it is yours to keep. Your $22.63 is refunded in full if you complete your project with an Otter Quotes contractor, and if we cannot deliver the report you are refunded in full. After you pay, we get your report, generate your scope of work and send it to multiple contractors.',
  'Pay $22.63 for my report',
  'Payment received. We will get your report and send your scope of work to multiple contractors.',
];
for (const s of D422) ok(copy.includes("'" + s + "'"), 'R1 copy.ts has the decided string: ' + s.slice(0, 48) + '...');
ok(!copy.includes('[PENDING #3865'), 'R1 no [PENDING #3865 placeholder is left in copy.ts');
ok(!/24-48/.test(copy) && !/through Stripe|secured by Stripe/.test(copy), 'R1 copy.ts has no "24-48" turnaround and no processor-name sentence');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
