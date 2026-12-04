// gh-3896 proof: claims.deductible_amount set only through set_claim_deductible(), guarded against direct browser writes.
// PGlite (real Postgres, in-process), never production. Phases: BEFORE (negative control, no migration) -> FORWARD -> FORWARD again -> ROLLBACK
// (must print exactly what BEFORE printed). The schema is a minimal stand-in for production's claims with production's is_admin_email() text,
// auth.uid()/auth.role()/auth.jwt() stubs reading request.jwt.claims (as Supabase does), roles anon/authenticated/service_role, the production
// RLS shape ("Users can update own claims"), Supabase-style default EXECUTE grants, and the REAL merged guard from PR #3939 loaded from this repo.
// Run:  cd <dir with @electric-sql/pglite installed> && node <repo>/supabase/tests/gh3896_deductible_rpc_proof.mjs   (or PGLITE_DIR=<that dir>)
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const req = createRequire(path.join(process.env.PGLITE_DIR || process.cwd(), 'noop.js'));
const { PGlite } = await import(pathToFileURL(req.resolve('@electric-sql/pglite')).href);
const FWD = readFileSync(path.join(root, 'supabase/migrations_drafts/gh3896_claims_deductible_amount_rpc_guard.sql'), 'utf8');
const RB = readFileSync(path.join(root, 'supabase/migrations_rollbacks/gh3896_claims_deductible_amount_rpc_guard_rollback.sql'), 'utf8');
const MONEY = readFileSync(path.join(root, 'supabase/migrations_drafts/gh3896_claims_money_columns_guard.sql'), 'utf8'); // PR #3939, applied in production

const OWNER = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
let fails = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS  ' : 'FAIL  ') + msg); if (!ok) fails++; };

async function fresh() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    -- as on Supabase, PostgREST connects as the non-superuser login role authenticator and switches to the JWT's role with SET ROLE;
    -- authenticator is a member of the three API roles and of nothing else (in particular not of postgres, the owner of the SECURITY DEFINER function)
    CREATE ROLE authenticator NOLOGIN NOINHERIT; GRANT anon, authenticated, service_role TO authenticator;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims', true)::json->>'sub','')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true)::json->>'role',''),'anon') $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true),''),'{}')::jsonb $$;
    GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE TABLE public.admin_emails (email text PRIMARY KEY);
    INSERT INTO public.admin_emails VALUES ('admin@example.invalid');
    -- production text of is_admin_email() (read 2026-12-03)
    CREATE OR REPLACE FUNCTION public.is_admin_email() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
      SELECT EXISTS (SELECT 1 FROM public.admin_emails ae WHERE ae.email = (auth.jwt() ->> 'email')); $f$;
    GRANT EXECUTE ON FUNCTION public.is_admin_email() TO anon, authenticated, service_role;
    CREATE TABLE public.claims (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, status text DEFAULT 'draft', is_test boolean NOT NULL DEFAULT false,
      deductible_amount numeric(10,2), deductible_stripe_id text, signed_contract_price numeric, live_charge_authorized_at timestamptz,
      live_charge_authorized_by text, homeowner_notes text, updated_at timestamptz DEFAULT now());
    ALTER TABLE public.claims ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "Users can update own claims" ON public.claims FOR UPDATE TO public USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
    CREATE POLICY "Users can insert own claims" ON public.claims FOR INSERT TO public WITH CHECK (user_id = (SELECT auth.uid()));
    CREATE POLICY "Users can view own claims" ON public.claims FOR SELECT TO public USING (user_id = (SELECT auth.uid()));
    -- production: anon and authenticated hold table-level UPDATE (and INSERT) on every column; service_role everything
    GRANT SELECT, INSERT, UPDATE ON public.claims TO anon, authenticated; GRANT ALL ON public.claims TO service_role;
  `);
  await db.exec(MONEY); // the merged four-column guard is live in production: load it so coexistence is part of the proof
  return db;
}

// one attempt as a client role with a JWT; no transaction wrapper, each statement is its own; returns a one-line outcome
async function as(db, role, sub, sql, email) {
  const claims = JSON.stringify(Object.assign({ role }, sub ? { sub } : {}, email ? { email } : {}));
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claims', '${claims}', false);`);
  try {
    const r = await db.query(sql);
    const n = r.affectedRows || r.rows.length;
    return { ok: true, rows: r.rows, line: 'ACCEPTED rows=' + n + (r.rows[0] && r.rows[0].set_claim_deductible ? ' ' + JSON.stringify(r.rows[0].set_claim_deductible) : '') };
  } catch (e) {
    return { ok: false, code: e.code, line: 'REFUSED SQLSTATE=' + e.code + ' ' + String(e.message).slice(0, 90) };
  } finally { await db.exec('RESET ROLE; SELECT set_config(\'request.jwt.claims\', \'\', false);'); }
}
const claimWith = async (db, extra = '') => (await db.query(`INSERT INTO public.claims(user_id, is_test${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ('${OWNER}', true${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING id`)).rows[0].id;
const ded = async (db, id) => (await db.query(`SELECT deductible_amount::text d FROM public.claims WHERE id='${id}'`)).rows[0].d;
const RPC = (id, amt) => `SELECT public.set_claim_deductible('${id}', ${amt}) AS set_claim_deductible`;

// the cases that must read the same BEFORE and after ROLLBACK (direct-write behaviour): returns lines
async function directWrites(db) {
  const out = [];
  const c = await claimWith(db), c2 = await claimWith(db);
  let r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_amount = 99999999.99 WHERE id='${c}'`);
  out.push('D1 owner UPDATE deductible_amount = 99999999.99 on a NULL claim: ' + r.line.replace(/SQLSTATE=\d+ .*/, m => m.slice(0, 15)));
  r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_amount = 1 WHERE id='${c}'`);
  out.push('D2 owner UPDATE deductible_amount = 1 on a set claim: ' + r.line.replace(/SQLSTATE=\d+ .*/, m => m.slice(0, 15)));
  r = await as(db, 'authenticated', OWNER, `INSERT INTO public.claims(user_id, is_test, deductible_amount) VALUES ('${OWNER}', true, 500)`);
  out.push('D3 owner INSERT with deductible_amount = 500: ' + r.line.replace(/SQLSTATE=\d+ .*/, m => m.slice(0, 15)));
  r = await as(db, 'service_role', null, `UPDATE public.claims SET deductible_amount = 99999999.99 WHERE id='${c2}'`);
  out.push('D4 service_role UPDATE deductible_amount = 99999999.99 (the parse-loss-sheet path, F1): ' + r.line.replace(/SQLSTATE=\d+ .*/, m => m.slice(0, 15)));
  r = await as(db, 'service_role', null, `UPDATE public.claims SET deductible_amount = 0 WHERE id='${c2}'`);
  out.push('D5 service_role UPDATE deductible_amount = 0: ' + r.line.replace(/SQLSTATE=\d+ .*/, m => m.slice(0, 15)));
  return out;
}

const before = [], after = [];
let db = await fresh();

// ---------- PHASE 1: BEFORE (negative control) ----------
console.log('=== PHASE 1: BEFORE the migration (negative control) ===');
check(!(await db.query(`SELECT to_regprocedure('public.set_claim_deductible(uuid,numeric)') IS NOT NULL p`)).rows[0].p, 'set_claim_deductible does not exist yet');
check(!(await db.query(`SELECT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='claims_guard_deductible_amount') p`)).rows[0].p, 'claims_guard_deductible_amount trigger does not exist yet');
for (const l of await directWrites(db)) { before.push(l); console.log('      ' + l); }
check(before.slice(0, 3).every((l) => l.includes('ACCEPTED')), 'NEGATIVE CONTROL: before the migration the owner can set deductible_amount directly (any value, repeatedly, and at INSERT)');
check(before[3].includes('ACCEPTED') && before[4].includes('ACCEPTED'), 'NEGATIVE CONTROL (REVIEW F1): before the migration service_role can write 99999999.99 and 0 (what parse-loss-sheet does with an uncapped parsed value)');
let r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_stripe_id = 'x' WHERE id = '${await claimWith(db)}'`);
check(!r.ok && r.code === '42501', 'the merged PR #3939 guard is loaded and still refuses deductible_stripe_id (' + r.line + ')');

// ---------- PHASE 2: FORWARD ----------
console.log('=== PHASE 2: forward file applied ===');
db = await fresh();
await db.exec(FWD);
const acl = (await db.query(`SELECT proacl::text a FROM pg_proc WHERE proname='set_claim_deductible'`)).rows[0].a;
check((await db.query(`SELECT has_function_privilege('authenticated','public.set_claim_deductible(uuid,numeric)','EXECUTE') p`)).rows[0].p === true, 'authenticated holds EXECUTE');
check((await db.query(`SELECT has_function_privilege('anon','public.set_claim_deductible(uuid,numeric)','EXECUTE') p`)).rows[0].p === false, 'anon holds no EXECUTE');
check(!/(^|[{,])=X/.test(acl), 'PUBLIC holds no EXECUTE (proacl ' + acl + ')');
check((await db.query(`SELECT prosecdef AND pg_get_userbyid(proowner) = current_user AND proconfig::text LIKE '%search_path=public, pg_temp%' p FROM pg_proc WHERE proname='set_claim_deductible'`)).rows[0].p === true, 'SECURITY DEFINER, owner is the migration role, search_path pinned to public, pg_temp');

const cA = await claimWith(db);
r = await as(db, 'authenticated', OWNER, RPC(cA, 2500.5));
check(r.ok && r.rows[0].set_claim_deductible.ok === true && await ded(db, cA) === '2500.50', 'owner sets a NULL deductible once: ' + r.line + ' -> row ' + await ded(db, cA));
r = await as(db, 'authenticated', OWNER, RPC(cA, 1000));
check(!r.ok && r.code === '55000' && await ded(db, cA) === '2500.50', 'second set refused, value unchanged: ' + r.line);
r = await as(db, 'authenticated', OWNER, RPC(cA, 2500.5));
check(!r.ok && r.code === '55000', 'second set with the SAME value also refused (set-once, not idempotent): ' + r.line);

const cB = await claimWith(db);
r = await as(db, 'authenticated', OWNER, RPC(cB, 25000));
check(r.ok && await ded(db, cB) === '25000.00', 'exactly the cap (25000) accepted: ' + r.line);
for (const [label, amt, code] of [['25000.01 (just over the cap)', '25000.01', '22003'], ['1000000', '1000000', '22003'], ['zero', '0', '22023'], ['negative', '-5', '22023'],
  ['3 decimals', '10.123', '22023'], ['0.001 (rounds to zero)', '0.001', '22023'], ['NULL amount', 'NULL::numeric', '22004'], ['NaN', "'NaN'::numeric", '22003']]) {
  const c = await claimWith(db);
  r = await as(db, 'authenticated', OWNER, RPC(c, amt));
  check(!r.ok && r.code === code && await ded(db, c) === null, `${label} refused ${code} and the row stays NULL: ${r.line}`);
}
const cC = await claimWith(db);
r = await as(db, 'authenticated', OTHER, RPC(cC, 100));
const rNon = r;
check(!r.ok && r.code === '42501' && await ded(db, cC) === null, 'non-owner refused 42501, row unchanged: ' + r.line);
r = await as(db, 'authenticated', OWNER, RPC('99999999-9999-4999-8999-999999999999', 100));
check(!r.ok && r.code === '42501' && r.line.slice(0, 60) === rNon.line.slice(0, 60), 'a claim id that does not exist gives the same 42501 and message as a non-owner: ' + r.line);
r = await as(db, 'anon', null, RPC(cC, 100));
check(!r.ok && r.code === '42501' && /permission denied for function/.test(r.line) && await ded(db, cC) === null, 'anon refused before the function runs: ' + r.line);
r = await as(db, 'authenticated', null, RPC(cC, 100));
check(!r.ok && r.code === '28000', 'authenticated role with no sub (no signed-in user) refused 28000: ' + r.line);
r = await as(db, 'service_role', null, RPC(cC, 100));
check(!r.ok && r.code === '28000' && await ded(db, cC) === null, 'service_role calling the RPC has no auth.uid(): refused 28000 (service_role writes the column directly instead): ' + r.line);
const cD = await claimWith(db, "deductible_stripe_id='pi_deductible_recorded'");
r = await as(db, 'authenticated', OWNER, RPC(cD, 100));
check(!r.ok && r.code === '55006' && await ded(db, cD) === null, 'a recorded deductible PaymentIntent (deductible_stripe_id) refuses the set, 55006: ' + r.line);

console.log('--- direct writes from the browser roles');
const cE = await claimWith(db);
r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_amount = 5 WHERE id='${cE}'`);
check(!r.ok && r.code === '42501' && /set_claim_deductible\(\)/.test(r.line) && await ded(db, cE) === null, 'owner direct UPDATE of a NULL deductible refused 42501: ' + r.line);
r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_amount = 5 WHERE id='${cA}'`);
check(!r.ok && r.code === '42501' && await ded(db, cA) === '2500.50', 'owner direct UPDATE of a set deductible refused 42501, value unchanged: ' + r.line);
r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_amount = NULL WHERE id='${cA}'`);
check(!r.ok && r.code === '42501' && await ded(db, cA) === '2500.50', 'owner clearing a set deductible refused 42501 (so the RPC cannot be re-armed): ' + r.line);
r = await as(db, 'authenticated', OWNER, `INSERT INTO public.claims(user_id, is_test, deductible_amount) VALUES ('${OWNER}', true, 500)`);
check(!r.ok && r.code === '42501', 'owner INSERT carrying a deductible refused 42501: ' + r.line);
r = await as(db, 'authenticated', OWNER, `INSERT INTO public.claims(user_id, is_test) VALUES ('${OWNER}', true)`);
check(r.ok, 'owner INSERT without a deductible still accepted (claim creation is unaffected): ' + r.line);
r = await as(db, 'anon', null, `UPDATE public.claims SET deductible_amount = 5 WHERE id='${cE}'`);
check(!r.ok || /rows=0/.test(r.line), 'anon direct UPDATE cannot write it (' + r.line + ')');
r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_amount = deductible_amount, homeowner_notes = 'ordinary edit' WHERE id='${cA}'`);
check(r.ok && /rows=1/.test(r.line), 'a value re-sent unchanged, with another column, is not a change: ' + r.line);
r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET homeowner_notes = 'ordinary edit 2', status = 'waitlisted' WHERE id='${cE}'`);
check(r.ok && /rows=1/.test(r.line), 'the edit form payload minus deductible_amount (ordinary columns) is accepted: ' + r.line);
r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_stripe_id = 'pi_forged' WHERE id='${cE}'`);
check(!r.ok && r.code === '42501', 'the merged four-column guard (PR #3939) still refuses deductible_stripe_id alongside this one: ' + r.line);

console.log('--- the column CHECK (REVIEW F1): binds every writer, service_role and admins included');
const cF = await claimWith(db);
for (const [label, v] of [['99999999.99', '99999999.99'], ['25000.01', '25000.01'], ['zero', '0'], ['negative', '-1'], ['0.004 (rounds to 0.00)', '0.004']]) {
  r = await as(db, 'service_role', null, `UPDATE public.claims SET deductible_amount = ${v} WHERE id='${cF}'`);
  check(!r.ok && r.code === '23514' && await ded(db, cF) === null, `service_role UPDATE to ${label} refused 23514 (claims_deductible_amount_range), row stays NULL: ${r.line}`);
}
r = await as(db, 'service_role', null, `UPDATE public.claims SET deductible_amount = 25000 WHERE id='${cF}'`);
check(r.ok && await ded(db, cF) === '25000.00', 'service_role UPDATE to exactly 25000 accepted: ' + r.line);
r = await as(db, 'service_role', null, `UPDATE public.claims SET deductible_amount = NULL WHERE id='${cF}'`);
check(r.ok && await ded(db, cF) === null, 'service_role UPDATE to NULL still accepted (NULL is allowed; a re-parse that finds none): ' + r.line);
r = await as(db, 'service_role', null, `INSERT INTO public.claims(user_id, is_test, deductible_amount) VALUES ('${OWNER}', true, 99999999.99)`);
check(!r.ok && r.code === '23514', 'service_role INSERT of 99999999.99 refused 23514: ' + r.line);
r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_amount = 99999999.99 WHERE id='${cF}'`, 'admin@example.invalid');
check(!r.ok && r.code === '23514', 'an admin cannot leave an out-of-range value either (the CHECK is not a client-role rule): ' + r.line);
try { await db.query(`UPDATE public.claims SET deductible_amount = 99999999.99 WHERE id='${cF}'`); check(false, 'owner-level (postgres) UPDATE to 99999999.99 should be refused'); } catch (e) { check(e.code === '23514', 'the table owner session is refused too (' + e.code + ')'); }
check((await db.query(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname='claims_deductible_amount_range' AND conrelid='public.claims'::regclass AND convalidated`)).rows[0]?.d.includes('25000'), 'the constraint exists, is validated and states 25000');
console.log('--- privileged callers');
r = await as(db, 'service_role', null, `UPDATE public.claims SET deductible_amount = 1234.56 WHERE id='${cA}'`);
check(r.ok && /rows=1/.test(r.line) && await ded(db, cA) === '1234.56', 'service_role direct UPDATE accepted (parse-loss-sheet path), even over a set value: ' + r.line + ' -> ' + await ded(db, cA));
r = await as(db, 'service_role', null, `INSERT INTO public.claims(user_id, is_test, deductible_amount) VALUES ('${OWNER}', true, 750)`);
check(r.ok, 'service_role INSERT with a deductible accepted: ' + r.line);
r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_amount = 4321.00 WHERE id='${cA}'`, 'admin@example.invalid');
check(r.ok && await ded(db, cA) === '4321.00', 'admin (JWT email in admin_emails) direct UPDATE accepted, owner-agnostic guard exemption: ' + r.line);

console.log('--- spoof attempts from the owner session');
{
  // SET ROLE is judged against the SESSION user. PGlite's session user is a superuser (could SET ROLE anything), so this one check runs on a second
  // instance that connects the way PostgREST does: SET SESSION AUTHORIZATION authenticator (non-superuser, member of the three API roles only).
  // That statement cannot be undone in PGlite, so it is the last thing this instance does.
  const db2 = await fresh(); await db2.exec(FWD);
  await db2.exec(`SET SESSION AUTHORIZATION authenticator; SET ROLE authenticated; SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"${OWNER}"}', false)`);
  let e = null; try { await db2.query('SET ROLE postgres'); } catch (x) { e = x; }
  check(e && e.code === '42501', 'owner session (authenticator -> authenticated) cannot SET ROLE postgres, the function owner whose current_user the guard exempts: ' + (e ? e.code + ' ' + e.message : 'ACCEPTED'));
}
check((await db.query(`SELECT NOT pg_has_role('authenticated', 'postgres', 'member') AND NOT pg_has_role('anon', 'postgres', 'member') p`)).rows[0].p, 'authenticated and anon are members of no privileged role (SET ROLE has nowhere to go)');
r = await as(db, 'authenticated', OWNER, `SELECT public.claims_guard_deductible_amount()`);
check(!r.ok, 'the trigger function cannot be called directly as a function: ' + r.line);
r = await as(db, 'authenticated', OWNER, `UPDATE public.claims SET deductible_amount = 7 WHERE id='${cE}'`);
check(!r.ok && r.code === '42501' && await ded(db, cE) === null, 'no argument, flag or setting exists that makes the guard skip: the plain direct write is still refused: ' + r.line);
const src = (await db.query(`SELECT prosrc FROM pg_proc WHERE proname IN ('claims_guard_deductible_amount','set_claim_deductible')`)).rows.map(x => x.prosrc).join('\n');
check(!/set_config|current_setting|bypass/i.test(src), 'neither function reads or sets a transaction-local setting (nothing to forge)');
r = await as(db, 'authenticated', OWNER, `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true), public.is_admin_email() AS set_claim_deductible`);
console.log('INFO  a session that can already run arbitrary SQL could forge request.jwt.claims; PostgREST sets that setting itself from the verified JWT and a browser cannot run SQL. This is the same trust every existing claims guard (#2710, #3939, #2491, #2626) places in auth.role(); not new here. (' + r.line + ')');

console.log('--- re-arm path after a re-parse (known, left as a follow-up: who decides is the CEO)');
{
  const c = await claimWith(db);
  const a1 = await as(db, 'authenticated', OWNER, RPC(c, 1000));
  await as(db, 'service_role', null, `UPDATE public.claims SET deductible_amount = NULL WHERE id='${c}'`);
  const a2 = await as(db, 'authenticated', OWNER, RPC(c, 20000));
  console.log(`INFO  owner sets 1000 (${a1.ok}); a service_role re-parse writes NULL; owner sets 20000 again (${a2.ok}, row ${await ded(db, c)}). Still within the cap and still capped by the CHECK; whether a re-parse may replace a typed value is a product rule, not in this PR.`);
}
// ---------- fail closed: a pre-existing violating row stops the migration and nothing is created ----------
console.log('=== fail-closed: forward applied to a database that already holds a violating row ===');
{
  const bad = await fresh();
  await bad.exec(`INSERT INTO public.claims(user_id, is_test, deductible_amount) VALUES ('${OWNER}', true, 99999999.99)`);
  let err = null; try { await bad.exec(FWD); } catch (e) { err = e; }
  try { await bad.exec('ROLLBACK'); } catch { /* no open transaction */ }
  check(err && err.code === 'P0A82' && /not in \(0, 25000\]/.test(err.message), 'the forward file raises P0A82 and names the problem: ' + (err ? err.code + ' ' + err.message.slice(0, 100) : 'NO ERROR'));
  check((await bad.query(`SELECT to_regprocedure('public.set_claim_deductible(uuid,numeric)') IS NULL AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='claims_deductible_amount_range') AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='claims_guard_deductible_amount') p`)).rows[0].p, 'nothing was created: no function, no trigger, no constraint (the whole migration is one transaction)');
}

// ---------- PHASE 3: FORWARD TWICE ----------
console.log('=== PHASE 3: forward file applied a second time (idempotent) ===');
await db.exec(FWD);
check((await db.query(`SELECT count(*)::int n FROM pg_trigger WHERE tgname='claims_guard_deductible_amount' AND NOT tgisinternal`)).rows[0].n === 1, 'exactly one claims_guard_deductible_amount trigger after a second apply');
check((await db.query(`SELECT count(*)::int n FROM pg_constraint WHERE conname='claims_deductible_amount_range' AND conrelid='public.claims'::regclass`)).rows[0].n === 1, 'exactly one claims_deductible_amount_range constraint after a second apply');
r = await as(db, 'authenticated', OWNER, RPC(await claimWith(db), 3000));
check(r.ok, 'the RPC still works after the second apply: ' + r.line);

// ---------- PHASE 4: ROLLBACK ----------
console.log('=== PHASE 4: rollback file applied ===');
await db.exec(RB);
check((await db.query(`SELECT to_regprocedure('public.set_claim_deductible(uuid,numeric)') IS NULL AND to_regprocedure('public.claims_guard_deductible_amount()') IS NULL AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='claims_guard_deductible_amount') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='claims_deductible_amount_range') p`)).rows[0].p, 'function, trigger function, trigger and CHECK constraint are gone');
check((await db.query(`SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='claims_guard_money_columns') p`)).rows[0].p, 'the PR #3939 trigger is untouched by the rollback');
for (const l of await directWrites(db)) { after.push(l); console.log('      ' + l); }
check(JSON.stringify(before) === JSON.stringify(after), 'after rollback the direct-write behaviour equals the BEFORE phase line for line (owner writes accepted again)');

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
