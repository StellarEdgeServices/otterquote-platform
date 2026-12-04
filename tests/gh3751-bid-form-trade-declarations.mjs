/**
 * gh-3751 -- static + logic proof (no browser, no install) that contractor-bid-form.html writes a per-trade
 * declaration for siding and roofing on a roofing + siding claim, using the same { state, rate_cents } shape and the same
 * state values as gutters, and that single-trade claims and insurance bids are unchanged.
 *
 * It slices the real helper / validate / build code out of the page and runs it against a stub DOM, so a regression in the page
 * fails here. The radio labels are compared against the gutters fragments they are composed from (no new wording).
 *
 * Run: node tests/gh3751-bid-form-trade-declarations.mjs      Exit 0 = all green.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.ROOT ? path.resolve(process.env.ROOT) : path.resolve(here, '..');
const html = fs.readFileSync(path.join(ROOT, 'contractor-bid-form.html'), 'utf8');
const bids = fs.readFileSync(path.join(ROOT, 'bids.html'), 'utf8');

let fail = 0;
const ok = (cond, label) => { if (!cond) fail++; console.log((cond ? 'PASS: ' : 'FAIL: ') + label); };

// ---- 1. markup: radios, labels reuse gutters fragments ----
for (const [k, label] of [['roofing', 'Roofing'], ['siding', 'Siding']]) {
  ok(html.includes(`id="${k}DeclRow"`), `${k}: row container present`);
  ok(html.includes(`<h4>${label}</h4>`), `${k}: heading is the bare trade name (as "Gutters")`);
  for (const [v, text] of [
    ['not_offered', 'Not included / N/A'],
    ['included', 'Included (no out-of-pocket for homeowner)'],
  ]) {
    ok(html.includes(`<input type="radio" name="${k}Decl" value="${v}"> ${text}</label>`), `${k}: radio ${v} labelled "${text}"`);
  }
  ok(html.includes(`name="${k}Decl" value="extra"> Available for an additional`), `${k}: radio extra labelled "Available for an additional $"`);
  ok(html.includes(`id="${k}DeclExtraCost"`), `${k}: extra rate input present`);
  ok(!html.includes(`name="${k}Decl" value="other"`), `${k}: no free-text "other" option (Dustin approved Included / Extra / Not offered)`);
}
// the gutters fragments those labels are composed from still exist verbatim
ok(html.includes('<input type="radio" name="gutterOption" value="none"> Not included / N/A</label>'), 'gutters "Not included / N/A" fragment exists');
ok(html.includes('(no out-of-pocket for homeowner)</label>'), 'gutters "(no out-of-pocket for homeowner)" fragment exists');
ok(html.includes('gutters available for an additional'), 'gutters "available for an additional" fragment exists');

// ---- 2. logic: slice real code, run it on a stub DOM ----
function slice(from, to) {
  const a = html.indexOf(from);
  const b = html.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error('slice markers not found: ' + from + ' .. ' + to);
  return html.slice(a, b);
}
const helperSrc = slice('function _tradeDeclApplies()', 'const VALUE_ADD_DECLARATION_ROWS = [');
const rowsToEnd = slice('const VALUE_ADD_DECLARATION_ROWS = [', 'function _valueAddsSectionVisible()');
const logicSrc = slice('function _valueAddsSectionVisible()', "// Clear a row's inline error the moment");

function harness(state) {
  // state: { trades, retail, wizard, queue, sidingActive, sectionVisible, radios:{name:value}, fields:{id:value} }
  const els = {};
  const doc = {
    getElementById(id) {
      if (id === 'valueAddsSection') return { style: { display: state.sectionVisible ? '' : 'none' } };
      if (id in state.fields) return { value: state.fields[id], style: {}, scrollIntoView() {} };
      return els[id] || (els[id] = { style: {}, textContent: '', scrollIntoView() {} });
    },
    querySelector(sel) {
      const m = sel.match(/name="([^"]+)"\]:checked/);
      if (!m) return null;
      const v = state.radios[m[1]];
      return v == null ? null : { value: v };
    },
  };
  const src = `
    const document = __doc;
    const window = { getComputedStyle: (el) => ({ display: el.style.display || '' }) };
    const currentClaim = { trades: __s.trades };
    const sidingTradeActive = __s.sidingActive;
    const wizardMode = __s.wizard;
    const wizardTradeQueue = __s.queue;
    const isRetailJob = __s.retail;
    function wizardGoTo() {}
    ${helperSrc}
    ${rowsToEnd}
    ${logicSrc}
    return { validate: validateValueAddDeclarations, build: buildValueAddDeclarations, applies: _tradeDeclApplies, rows: VALUE_ADD_DECLARATION_ROWS };
  `;
  return new Function('__doc', '__s', src)(doc, state);
}

const FIVE = { gutterOption: 'none', chimneyType: 'na', skylights: 'na', iceWaterShield: 'not_applicable', dripEdgeOption: 'na' };
const base = (over) => ({
  trades: ['roofing', 'siding'], retail: true, wizard: false, queue: [], sidingActive: true, sectionVisible: true,
  radios: { ...FIVE }, fields: {}, ...over,
});

{
  const h = harness(base({}));
  ok(h.applies() === true, 'applies: retail roofing+siding, non-wizard');
  ok(h.validate() === false, 'validate: retail roofing+siding with the per-trade radios blank is refused');
}
{
  const h = harness(base({ radios: { ...FIVE, roofingDecl: 'included', sidingDecl: 'included' } }));
  ok(h.validate() === true, 'validate: both declared included passes');
  const d = h.build();
  ok(JSON.stringify(d.siding) === '{"state":"included","rate_cents":null}', 'build: siding included -> {state:included, rate_cents:null}');
  ok(JSON.stringify(d.roofing) === '{"state":"included","rate_cents":null}', 'build: roofing included');
  ok(d.gutters && d.gutters.state === 'not_offered', 'build: the five existing rows are still written');
}
{
  const h = harness(base({ radios: { ...FIVE, roofingDecl: 'included', sidingDecl: 'not_offered' } }));
  ok(h.validate() === true && h.build().siding.state === 'not_offered', 'build: siding not_offered');
}
{
  const h = harness(base({ radios: { ...FIVE, roofingDecl: 'included', sidingDecl: 'extra' }, fields: { sidingDeclExtraCost: '' } }));
  ok(h.validate() === false, 'validate: siding extra with no rate is refused (same rule as gutters extra)');
}
{
  const h = harness(base({ radios: { ...FIVE, roofingDecl: 'included', sidingDecl: 'extra' }, fields: { sidingDeclExtraCost: '900' } }));
  ok(h.validate() === true, 'validate: siding extra with a rate passes');
  ok(JSON.stringify(h.build().siding) === '{"state":"extra","rate_cents":90000}', 'build: siding extra -> rate_cents 90000');
}
{
  // single-trade and non-matching claims: rows skipped, nothing required, nothing written
  for (const [label, over] of [
    ['roofing-only claim', { trades: ['roofing'], sidingActive: false }],
    ['siding-only claim (section 2 hidden)', { trades: ['siding'], sectionVisible: false }],
    ['roofing+gutters claim', { trades: ['roofing', 'gutters'], sidingActive: false }],
    ['insurance roofing+siding (siding not active)', { retail: false, sidingActive: false }],
  ]) {
    const h = harness(base(over));
    ok(h.applies() === false, `${label}: per-trade rows do not apply`);
    if (over.sectionVisible !== false) {
      ok(h.validate() === true, `${label}: five-row validation unchanged (passes without per-trade radios)`);
      const d = h.build();
      ok(!d || (!('siding' in d) && !('roofing' in d)), `${label}: no siding/roofing declaration written`);
    }
  }
}
{
  // wizard: both queued -> applies; siding unticked -> does not
  const both = harness(base({ wizard: true, queue: ['roofing', 'siding'], radios: { ...FIVE } }));
  ok(both.applies() === true && both.validate() === false, 'wizard: roofing+siding queued -> required');
  const one = harness(base({ wizard: true, queue: ['roofing'], radios: { ...FIVE } }));
  ok(one.applies() === false && one.validate() === true, 'wizard: siding unticked -> not required, not written');
  const gs = harness(base({ trades: ['gutters', 'siding'], wizard: true, queue: ['gutters', 'siding'] }));
  ok(gs.applies() === false, 'wizard: gutters+siding claim -> not applicable');
}

// ---- 3. bids.html renders the per-trade scope labels from the declarations ----
ok(/declarations\.siding/.test(bids) && /declarations\.roofing/.test(bids), 'bids.html reads declarations.siding / declarations.roofing');

process.exit(fail ? 1 : 0);
