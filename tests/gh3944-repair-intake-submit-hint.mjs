/**
 * gh-3944 -- repair-intake.html (the page real homeowners get from trade-selector.html):
 *  A. photo inputs carry no capture attribute (phone offers camera OR gallery); a helper line next to the
 *     disabled Submit button says what is still needed (aria-live, tied to the button by aria-describedby).
 *  C. a failed photo upload at Submit does not mark the claim submitted; the user sees the page's upload-failure
 *     sentence inline, keeps their selections, and can retry (only the failed photo is re-sent).
 * Executes the page's real updateSubmitState / setSubmitError / submitForm source in a vm with stubs.
 * Run: node tests/gh3944-repair-intake-submit-hint.mjs      (exit 0 = all pass)
 * GH3944_ROOT points at another tree (negative control: a checkout of main).
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.GH3944_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const page = fs.readFileSync(path.join(ROOT, 'repair-intake.html'), 'utf8');
const dash = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
let passed = 0, failed = 0;
function ok(c, m) { if (c) { passed++; console.log('PASS: ' + m); } else { failed++; console.log('FAIL: ' + m); } }

function extractFn(name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(page);
  if (!m) return null;
  const i = page.indexOf('{', m.index);
  let depth = 0;
  for (let j = i; j < page.length; j++) {
    if (page[j] === '{') depth++;
    else if (page[j] === '}' && --depth === 0) return page.slice(m.index, j + 1);
  }
  return null;
}

// ---- A: markup ----
const inputs = [...page.matchAll(/<input\b[^>]*type="file"[^>]*>/g)].map(m => m[0]);
ok(inputs.length >= 1, 'page has photo file inputs (' + inputs.length + ')');
ok(inputs.every(t => !/\bcapture\b/i.test(t)), 'no file input carries a capture attribute');
const hintTag = (page.match(/<[a-z]+\b[^>]*id="submit-hint"[^>]*>/) || [''])[0];
ok(/aria-live="polite"/.test(hintTag), 'helper line #submit-hint exists and is aria-live="polite"');
const btnTag = (page.match(/<button\b[^>]*id="btn-submit"[^>]*>/) || [''])[0];
ok(/aria-describedby="[^"]*\bsubmit-hint\b[^"]*"/.test(btnTag), 'Submit button is associated with the helper line (aria-describedby)');
ok(/id="submit-error"[^>]*role="alert"|role="alert"[^>]*id="submit-error"/.test(page), 'inline error region #submit-error has role="alert"');

// ---- stub DOM ----
function makeEnv({ uploadFail = () => false, statusError = null } = {}) {
  const els = {};
  const el = (id) => els[id] ||= {
    id, textContent: '', disabled: false, value: '',
    cls: new Set(), classList: {
      add: (c) => el(id).cls.add(c), remove: (c) => el(id).cls.delete(c),
      toggle: (c, f) => { if (f === undefined) f = !el(id).cls.has(c); f ? el(id).cls.add(c) : el(id).cls.delete(c); },
      contains: (c) => el(id).cls.has(c),
    },
    scrollIntoView() {},
  };
  const calls = { uploads: [], claimUpdates: [], alerts: [] };
  const chain = (payload) => {
    const q = { eq: () => q, select: async () => ({ data: [{ id: 'c1' }], error: null }) };
    calls.claimUpdates.push(payload);
    return q;
  };
  const sb = {
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) },
    from: () => ({ update: chain }),
    storage: { from: () => ({ upload: async (p, f) => { calls.uploads.push(f.name); return { error: uploadFail(f) ? { message: 'boom' } : null }; } }) },
  };
  const ctx = {
    document: {
      getElementById: el,
      querySelector: () => null, querySelectorAll: () => [],
    },
    window: { location: { search: '?claim_id=c1', href: '' } },
    sessionStorage: { getItem: () => null },
    URLSearchParams, console: { log() {}, warn() {}, error() {} }, Sentry: undefined,
    alert: (m) => calls.alerts.push(m), gtag: () => {},
    sb, selectedTrade: 'siding', showRepairContractors: async () => {},
    state: { selectedRepairType: 'Leak', uploadedPhotos: { main: [] }, uploadedOk: new Set() },
  };
  ctx.window.location = ctx.window.location;
  vm.createContext(ctx);
  const constM = page.match(/const UPLOAD_FAILED_MESSAGE = [^;]*;/);
  const src = [constM ? constM[0] : '', extractFn('checkMaterialIdentification'), extractFn('updateSubmitState'),
    extractFn('setSubmitError'), extractFn('submitForm'),
    'globalThis.__api = { updateSubmitState, submitForm, setSubmitError: typeof setSubmitError === "function" ? setSubmitError : null };']
    .filter(Boolean).join('\n');
  vm.runInContext(src, ctx);
  return { ctx, el, calls, api: ctx.__api };
}
const file = (n) => ({ name: n, type: 'image/jpeg' });
const hasSubmittedWrite = (calls) => calls.claimUpdates.some(p => p && p.status === 'submitted');

// ---- A: helper line behaviour ----
{
  const e = makeEnv();
  e.ctx.state.selectedRepairType = null;
  e.api.updateSubmitState();
  ok(e.el('btn-submit').disabled === true, 'Submit disabled with no repair type and no photo');
  ok(e.el('submit-hint').textContent === 'Choose a repair type and add at least one photo to continue.', 'helper line names both missing items');
  e.ctx.state.selectedRepairType = 'Leak';
  e.api.updateSubmitState();
  ok(e.el('submit-hint').textContent === 'Add at least one photo to continue.', 'helper line names the photo when only the photo is missing');
  e.ctx.state.selectedRepairType = null; e.ctx.state.uploadedPhotos.main = [file('a.jpg')];
  e.api.updateSubmitState();
  ok(e.el('submit-hint').textContent === 'Choose a repair type to continue.', 'helper line names the repair type when only it is missing');
  e.ctx.state.selectedRepairType = 'Leak';
  e.api.updateSubmitState();
  ok(e.el('submit-hint').textContent === '' && e.el('btn-submit').disabled === false, 'helper line empty and Submit enabled when both are set');
}

// ---- C: upload failure ----
const dashSentence = (dash.match(/showError\('(Upload failed\. Please try again\.)'\)/) || [])[1];
ok(dashSentence === 'Upload failed. Please try again.', 'reference sentence exists in dashboard.html uploadFile catch');
{
  let failB = true;
  const e = makeEnv({ uploadFail: (f) => f.name === 'b.jpg' && failB });
  const a = file('a.jpg'), b = file('b.jpg');
  e.ctx.state.uploadedPhotos.main = [a, b];
  e.el('btn-submit').disabled = false;
  await e.api.submitForm();
  ok(!hasSubmittedWrite(e.calls), 'failed upload: claim is NOT marked submitted');
  ok(e.el('submit-error').cls.has('active') && e.el('submit-error-text').textContent === 'Upload failed. Please try again.', 'failed upload: inline error shows the established sentence');
  ok(e.el('btn-submit').disabled === false && e.el('btn-submit').textContent.includes('Submit for Contractor Review'), 'failed upload: Submit re-enabled with its normal label');
  ok(e.ctx.state.uploadedPhotos.main.length === 2 && e.ctx.state.selectedRepairType === 'Leak', 'failed upload: selections kept');
  // retry succeeds
  failB = false; e.calls.uploads.length = 0;
  await e.api.submitForm();
  ok(e.calls.uploads.join(',') === 'b.jpg', 'retry re-sends only the photo that failed (' + e.calls.uploads.join(',') + ')');
  ok(hasSubmittedWrite(e.calls), 'retry: claim marked submitted once uploads succeed');
  ok(!e.el('submit-error').cls.has('active'), 'retry: inline error cleared');
}
{
  const e = makeEnv();
  e.ctx.state.uploadedPhotos.main = [file('a.jpg')];
  await e.api.submitForm();
  ok(hasSubmittedWrite(e.calls) && e.calls.uploads.length === 1, 'success path unchanged: upload then status=submitted');
  const upd = e.calls.claimUpdates[0] || {};
  ok(upd.job_type === 'repair' && Array.isArray(upd.trades), 'success path unchanged: claim update still writes job_type=repair and trades');
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
