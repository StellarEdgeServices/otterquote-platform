// gh-3896: dashboard.html sets claims.deductible_amount only through the set_claim_deductible RPC, with client-side validation that matches the server cap.
// Static + vm, no network. Run: node tests/gh3896-dashboard-deductible-rpc.mjs   (DASH=<path> to point it at another copy of the page: the negative control runs it on main's)
// Pairs with supabase/migrations_drafts/gh3896_claims_deductible_amount_rpc_guard.sql (the RPC and the trigger that refuses a direct write).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const page = readFileSync(process.env.DASH || 'dashboard.html', 'utf8');
const sql = readFileSync('supabase/migrations_drafts/gh3896_claims_deductible_amount_rpc_guard.sql', 'utf8');
let n = 0; const ok = (m) => console.log('ok ' + (++n) + ' - ' + m);

function fnBody(src, re, label) {
  const m = re.exec(src);
  assert.ok(m, label + ' not found');
  const open = src.indexOf('{', m.index);
  let d = 0;
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}' && --d === 0) return src.slice(m.index, k + 1);
  }
  throw new Error('unbalanced ' + label);
}

// 1. the cap: one number on the page, equal to the SQL constant
const capPage = /const DEDUCTIBLE_MAX_USD = (\d+);/.exec(page);
assert.ok(capPage, 'DEDUCTIBLE_MAX_USD constant missing from the page');
const capSql = /c_max_deductible CONSTANT numeric := (\d+);/.exec(sql);
assert.ok(capSql, 'c_max_deductible missing from the migration');
assert.equal(capPage[1], capSql[1]);
assert.equal(Number(capPage[1]), 25000); // owner answer, #3959 comment 7391579333: "$25,000 (Recommended)"
ok('page cap equals the SQL cap equals 25000 (#3959 comment 7391579333)');

// 2. no direct write of the column from the page
assert.ok(!/\.update\(\s*\{[^}]*deductible_amount/.test(page), 'a direct claims update of deductible_amount is still on the page');
const saveInfo = fnBody(page, /async function saveClaimInfo\(/, 'saveClaimInfo');
const iDelete = saveInfo.indexOf('delete updates.deductible_amount');
const iUpdate = saveInfo.indexOf('.update(updates)');
assert.ok(iDelete > 0 && iUpdate > iDelete, 'saveClaimInfo must drop deductible_amount from the generic update payload before it runs');
ok('no direct claims update of deductible_amount; the edit form payload drops it before .update(updates)');

// 3. both save paths call the RPC with the two named parameters
const rpc = fnBody(page, /async function rpcSetClaimDeductible\(/, 'rpcSetClaimDeductible');
assert.match(rpc, /sb\.rpc\('set_claim_deductible', \{ p_claim_id: currentClaim\.id, p_amount: amount \}\)/);
assert.match(fnBody(page, /async function saveDeferredDeductible\(/, 'saveDeferredDeductible'), /await rpcSetClaimDeductible\(n\)/);
assert.match(saveInfo, /await rpcSetClaimDeductible\(deductibleToSet\)/);
ok('saveDeferredDeductible and saveClaimInfo both call set_claim_deductible(p_claim_id, p_amount)');

// 4. validation behaviour, executed
const ctx = vm.createContext({});
vm.runInContext(['const DEDUCTIBLE_MAX_USD = ' + capPage[1] + ';',
  fnBody(page, /function claimDeductibleIsSet\(/, 'claimDeductibleIsSet'),
  fnBody(page, /function deductibleInputProblem\(/, 'deductibleInputProblem'),
  fnBody(page, /function deductibleSaveErrorText\(/, 'deductibleSaveErrorText')].join('\n'), ctx);
const NUM = 'Enter your deductible as a dollar amount.';
const OVER = 'Enter a deductible of $25,000 or less.';
const SET = 'Your deductible is already saved and can’t be changed here.';
const GEN = 'Failed to save your deductible. Please try again.';
const prob = (v) => vm.runInContext('deductibleInputProblem(' + JSON.stringify(v) + ')', ctx);
for (const good of ['2500', '2500.5', '2500.50', '0.01', '25000', '25000.00', '.5', ' 1000 ']) assert.equal(prob(good), null, good);
for (const bad of ['', '0', '0.00', '-1', '-0.5', 'abc', '1e3', '1,000', '$100', '1.234', '12.']) assert.equal(prob(bad), NUM, JSON.stringify(bad));
for (const over of ['25000.01', '25001', '1000000']) assert.equal(prob(over), OVER, over);
assert.equal(prob(null), NUM); assert.equal(prob(undefined), NUM);
ok('input validation: accepts 0.01..25000 with up to 2 decimals; refuses empty, zero, negative, non-numeric, 3 decimals, above the cap');
const msg = (code) => vm.runInContext('deductibleSaveErrorText(' + JSON.stringify({ code }) + ')', ctx);
assert.equal(msg('22003'), OVER); assert.equal(msg('22023'), NUM); assert.equal(msg('55000'), SET); assert.equal(msg('55006'), SET);
assert.equal(msg('42501'), GEN); assert.equal(msg(undefined), GEN);
assert.equal(vm.runInContext('deductibleSaveErrorText(null)', ctx), GEN);
ok('server refusal codes map to the three customer strings (22003 over cap, 22023 format, 55000/55006 already saved; anything else keeps the existing failure line)');
assert.equal(vm.runInContext('claimDeductibleIsSet({deductible_amount: null})', ctx), false);
assert.equal(vm.runInContext('claimDeductibleIsSet({deductible_amount: "2500.00"})', ctx), true);
assert.equal(vm.runInContext('claimDeductibleIsSet({})', ctx), false);
ok('claimDeductibleIsSet: null/undefined/empty are unset, "2500.00" is set');

// 5. the edit form locks a recorded deductible
assert.match(page, /field\.key === 'deductible_amount' && claimDeductibleIsSet\(currentClaim\)\) \? ' disabled' : ''/);
assert.match(page, /placeholder="0\.00"\$\{lockedAttr\}>/);
ok('the claim-details edit form disables the Deductible Amount input once a value is recorded');

// 6. the customer-visible strings are exactly the listed ones
for (const s of [NUM, OVER, GEN]) assert.ok(page.includes(s) || page.includes(s.replace('’', '\\u2019')), s);
assert.ok(page.includes('Your deductible is already saved and can\\u2019t be changed here.'));
ok('the new strings are on the page verbatim');
console.log('PASS ' + n);
