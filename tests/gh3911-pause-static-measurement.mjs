// gh-3911 ("3858 pause", owner answer relayed in #3929 comment 7354904969): the static help-measurements.html page must not show the
// $22.63 card or the Stripe card form, and its JS must not create a PaymentIntent, while CONFIG.MEASUREMENT_CHARGE_ENABLED is not exactly true.
// Static, no network, no browser: evaluates the pause block and purchaseHover() from the page text with stubs.
// Run: node tests/gh3911-pause-static-measurement.mjs [path-to-help-measurements.html]
// NEGATIVE CONTROL: run it against origin/main's page (the PR body pastes both runs); it fails there.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const file = process.argv[2] || 'help-measurements.html';
const src = readFileSync(file, 'utf8');

// 1. the markup the pause targets really exists, and the pause block is present
assert.match(src, /class="path-card"[^>]*onclick="selectPath\('hover'\)"/, 'paid card markup not found');
assert.match(src, /id="[A-Za-z]*PaymentForm"/, 'card form markup not found');
// the real markup: exactly one path card shows a dollar price, and the free card does not
const cardPrices = [...src.matchAll(/<div class="path-card-price">([^<]*)</g)].map((m) => m[1]);
assert.equal(cardPrices.filter((p) => p.includes('$')).length, 1, 'expected exactly one paid card in the markup');
assert.ok(cardPrices.some((p) => p.trim() === 'Free'), 'expected the free card in the markup');
const bi = src.indexOf('// gh-3911-pause-begin'), ei = src.indexOf('// gh-3911-pause-end');
assert.ok(bi > 0 && ei > bi, 'page has no gh-3911 pause block');
const pauseBlock = src.slice(bi, ei);

function runPause(CONFIG) {
  const removed = [];
  const mkNode = (name) => ({ name, parentNode: { removeChild(n) { removed.push(n.name); } } });
  const paid = { ...mkNode('paidCard'), querySelector: () => ({ textContent: '$22.63 (rebated if you complete a job on the platform)' }) };
  const free = { ...mkNode('freeCard'), querySelector: () => ({ textContent: 'Free' }) };
  const form = mkNode('cardForm');
  const document = {
    querySelectorAll: (sel) => (sel === '.path-card' ? [paid, free] : sel === '[id$="PaymentForm"]' ? [form] : []),
  };
  new Function('CONFIG', 'document', pauseBlock)(CONFIG, document);
  return removed;
}
// 2. the card and the card form are removed unless the flag is exactly true
for (const flag of [undefined, false, 'true', 1, 'yes']) {
  assert.deepEqual(runPause({ MEASUREMENT_CHARGE_ENABLED: flag }).sort(), ['cardForm', 'paidCard'].sort(), 'flag ' + String(flag));
}
assert.deepEqual(runPause({}).sort(), ['cardForm', 'paidCard'].sort());
// CONFIG not defined at all: the guard must not throw and the page is paused
new Function('document', pauseBlock)({ querySelectorAll: () => [] });
assert.deepEqual(runPause({ MEASUREMENT_CHARGE_ENABLED: true }), [], 'flag true must lift the pause');

// 3. purchaseHover() creates no PaymentIntent and mounts nothing while paused
const i = src.indexOf('async function purchaseHover(');
assert.ok(i > 0, 'purchaseHover not found');
let d = 0, k = src.indexOf('{', i), end = -1;
for (let j = k; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) { end = j; break; } }
const fnSrc = src.slice(i, end + 1);
async function runPurchase(CONFIG) {
  const calls = [];
  const el = { disabled: false, innerHTML: '', style: {}, textContent: '' };
  const Services = { createHoverPaymentIntent: async () => { calls.push('createHoverPaymentIntent'); return { refused: true, code: 'X' }; } };
  const f = new Function('CONFIG', 'Services', 'document', 'currentClaim', 'initHoverStripe', 'showMeasurementRefusal', 'console',
    fnSrc + '\nreturn purchaseHover;')(
    CONFIG, Services, { getElementById: () => el }, { id: 'c' }, () => calls.push('initHoverStripe'), () => calls.push('showRefusal'), { error() {}, warn() {} });
  await f();
  return calls;
}
assert.deepEqual(await runPurchase({ MEASUREMENT_CHARGE_ENABLED: false }), []);
assert.deepEqual(await runPurchase({}), []);
assert.deepEqual(await runPurchase({ MEASUREMENT_CHARGE_ENABLED: 'true' }), []);
// positive control: with the flag exactly true the function still reaches the PaymentIntent call
assert.deepEqual(await runPurchase({ MEASUREMENT_CHARGE_ENABLED: true }), ['initHoverStripe', 'createHoverPaymentIntent', 'showRefusal']);
// 4. the shipped default is off
assert.match(readFileSync('js/config.js', 'utf8'), /MEASUREMENT_CHARGE_ENABLED:\s*false/);
console.log('gh3911 pause static measurement: all assertions passed');
