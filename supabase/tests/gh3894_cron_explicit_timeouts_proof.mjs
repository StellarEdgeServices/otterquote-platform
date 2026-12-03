// gh-3894 proof: forward / forward twice / rollback / negative control, on PGlite with pg_cron stubbed.
// Never touches production. Run:  cd <dir with @electric-sql/pglite installed> && node <repo>/supabase/tests/gh3894_cron_explicit_timeouts_proof.mjs
// (or set PGLITE_DIR to a directory whose node_modules holds @electric-sql/pglite).
// Seed: supabase/tests/gh3894_cron_seed.json = the 19 live cron.job rows read from production 2026-12-03; each command's md5
// starts with the 16-hex md5 prefix production reported (prod_md5_first16), which this script re-checks, so the seed is the production text.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const req = createRequire(path.join(process.env.PGLITE_DIR || process.cwd(), 'noop.js'));
const { PGlite } = await import(pathToFileURL(req.resolve('@electric-sql/pglite')).href);

const seed = JSON.parse(readFileSync(path.join(here, 'gh3894_cron_seed.json'), 'utf8'));
const fwd = readFileSync(path.join(root, 'supabase/migrations_drafts/gh3894_cron_explicit_timeouts.sql'), 'utf8');
const rb = readFileSync(path.join(root, 'supabase/migrations_rollbacks/gh3894_cron_explicit_timeouts_rollback.sql'), 'utf8');

// Independent statement of the chosen values (checked against the forward file by the run itself).
const WANT = { 'process-bid-expirations': 30000, 'process-coi-reminders': 60000, 'process-dunning-cron': 60000,
  'process-payout-reminders': 60000, 'process-hover-rebate-scan': 30000, 'send-incomplete-onboarding-reminders': 60000,
  'manufacturer-cert-scrape': 120000, 'warranty-manifest-refresh': 120000, 'home-profile-prompt-hourly': 30000,
  'process-auto-bids': 30000, 'counter-sig-reminders': 30000, 'watch-template-mapping': 30000,
  'send-homeowner-next-steps': 30000, 'gh1932-homeowner-signup-sweep': 30000, 'gh2121-lead-next-step-reminder': 30000,
  'gh2154-p4-partner-onboarding-sweep': 30000, 'gh2154-p5-invite-reminder-sweep': 30000, 'gh3428-owner-alert-sweep': 25000,
  'platform-health-check-cron': 60000 };

let fails = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS  ' : 'FAIL  ') + msg); if (!ok) fails++; };
const md5 = (s) => createHash('md5').update(s, 'utf8').digest('hex');

async function fresh() {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA cron;
    CREATE TABLE cron.job (jobid bigint PRIMARY KEY, schedule text NOT NULL, command text NOT NULL, nodename text DEFAULT 'localhost',
      nodeport int DEFAULT 5432, database text DEFAULT 'postgres', username text DEFAULT 'postgres', active boolean NOT NULL DEFAULT true, jobname text UNIQUE);
    -- stub with the real signature's relevant arguments (pg_cron 1.6: job_id, schedule, command, database, username, active)
    CREATE FUNCTION cron.alter_job(job_id bigint, schedule text DEFAULT NULL, command text DEFAULT NULL, database text DEFAULT NULL,
      username text DEFAULT NULL, active boolean DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $f$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobid = job_id) THEN RAISE EXCEPTION 'could not find valid entry for job %', job_id; END IF;
      UPDATE cron.job SET schedule = COALESCE($2, cron.job.schedule), command = COALESCE($3, cron.job.command), active = COALESCE($6, cron.job.active) WHERE jobid = job_id;
    END $f$;`);
  for (const j of seed) await db.query('INSERT INTO cron.job (jobid, jobname, schedule, command, active) VALUES ($1,$2,$3,$4,$5)', [j.jobid, j.jobname, j.schedule, j.command, j.active]);
  return db;
}
const rows = async (db) => (await db.query('SELECT jobid, jobname, schedule, command, active FROM cron.job ORDER BY jobid')).rows;
const CLOSES = `SELECT count(*)::int AS jobs, (count(*) FILTER (WHERE t IS NULL))::int AS untimed, min(t) AS min_timeout_ms FROM (SELECT (regexp_match(command,'timeout_milliseconds\\s*:=\\s*([0-9]+)'))[1]::int AS t FROM cron.job WHERE command ILIKE '%net.http_post%') x`;
const closes = async (db) => (await db.query(CLOSES)).rows[0];
const sameAsSeed = (rs) => rs.length === seed.length && seed.every((s, i) => rs[i].jobid == s.jobid && rs[i].jobname === s.jobname && rs[i].schedule === s.schedule && rs[i].active === s.active && rs[i].command === s.command);

// 0. seed integrity
check(seed.length === 19, `seed has 19 jobs (got ${seed.length})`);
check(seed.every((s) => md5(s.command).startsWith(s.prod_md5_first16)), 'every seed command md5 starts with the first 16 hex characters production reported (prod_md5_first16)');
check(!seed.some((s) => /\$|eyJ|Bearer [A-Za-z0-9_.-]{20,}/.test(s.command)), 'no seed command holds a dollar sign, a JWT or a literal bearer token');
check(Object.keys(WANT).length === 19 && seed.every((s) => s.jobname in WANT), 'the proof knows a chosen timeout for each of the 19 job names');

// 1. today
let db = await fresh();
let c = await closes(db);
console.log('TODAY    closes-on query ->', JSON.stringify(c));
check(c.jobs === 19 && c.untimed === 18 && c.min_timeout_ms === 35000, 'seed reproduces production: jobs 19, untimed 18, min_timeout_ms 35000');

// 2. forward
await db.exec(fwd);
c = await closes(db);
console.log('FORWARD  closes-on query ->', JSON.stringify(c));
check(c.jobs === 19 && c.untimed === 0, 'forward: untimed = 0 over 19 jobs');
const after1 = await rows(db);
let allOk = true, shapeOk = true, otherOk = true;
for (let i = 0; i < seed.length; i++) {
  const s = seed[i], r = after1[i];
  const m = /timeout_milliseconds\s*:=\s*([0-9]+)/.exec(r.command);
  if (!m || Number(m[1]) !== WANT[s.jobname]) { allOk = false; console.log('   wrong timeout for', s.jobname, m && m[1]); }
  if (s.jobname !== 'platform-health-check-cron') {
    const stripped = r.command.replace(`, timeout_milliseconds := ${WANT[s.jobname]})`, ')');
    if (stripped !== s.command) { shapeOk = false; console.log('   command differs beyond the inserted argument:', s.jobname); }
  } else if (r.command !== s.command.replace('timeout_milliseconds := 35000', 'timeout_milliseconds := 60000')) { shapeOk = false; }
  if (r.schedule !== s.schedule || r.active !== s.active || r.jobname !== s.jobname || r.jobid != s.jobid) otherOk = false;
}
check(allOk, 'forward: every one of the 19 jobs carries its chosen timeout_milliseconds (table values; job 7 = 60000)');
check(shapeOk, 'forward: removing the inserted argument gives back the seed command byte for byte (job 7: only 35000 -> 60000)');
check(otherOk, 'forward: jobid, jobname, schedule and active are unchanged for all 19');
check(after1.filter((r, i) => r.command !== seed[i].command).length === 19, 'forward: exactly 19 commands changed');
// the forward file states the same values
for (const [n, ms] of Object.entries(WANT)) if (n !== 'platform-health-check-cron') check(new RegExp(`WHERE jobname = '${n}'[\\s\\S]*?timeout_milliseconds := ${ms}\\)`).test(fwd), `forward file text names ${n} with ${ms}`);

// 3. forward twice (idempotent)
await db.exec(fwd);
const after2 = await rows(db);
check(JSON.stringify(after2) === JSON.stringify(after1), 'forward twice: second run changes nothing (all 19 rows identical to after the first run)');
c = await closes(db);
check(c.untimed === 0 && c.min_timeout_ms === 25000, `forward twice: untimed 0, min_timeout_ms 25000 (got ${JSON.stringify(c)})`);

// 4. rollback
await db.exec(rb);
const back = await rows(db);
check(sameAsSeed(back), 'rollback: all 19 rows (command, schedule, active) are byte-identical to the seed');
check(back.every((r, i) => md5(r.command).startsWith(seed[i].prod_md5_first16)), 'rollback: md5 of every command starts with the production md5 prefix');
c = await closes(db);
check(c.jobs === 19 && c.untimed === 18 && c.min_timeout_ms === 35000, 'rollback: closes-on query is back to jobs 19, untimed 18, min 35000');
await db.exec(rb);
check(sameAsSeed(await rows(db)), 'rollback twice: still identical to the seed');
// forward again after rollback
await db.exec(fwd);
check((await closes(db)).untimed === 0, 'forward after rollback: untimed 0 again');
await db.close();

// 5. negative control: the LAST job name misspelled, so 17 jobs were already rewritten when the error hits
db = await fresh();
const bad = fwd.replace("WHERE jobname = 'gh3428-owner-alert-sweep'", "WHERE jobname = 'gh3428-owner-alert-swepe'");
check(bad !== fwd, 'negative control: one jobname misspelled in a copy of the forward file');
let err = null;
try { await db.exec(bad); } catch (e) { err = e; }
console.log('NEGATIVE error ->', err && err.message);
check(err && /gh3428-owner-alert-sweep not found/.test(err.message), 'negative control: the transaction fails with the not-found error');
try { await db.exec('ROLLBACK'); } catch (e) { /* already rolled back */ }
check(sameAsSeed(await rows(db)), 'negative control: nothing changed (all 19 rows identical to the seed, the 17 earlier rewrites were undone)');
// and a command shape the rewrite cannot handle (no closing paren) also aborts
await db.exec(`UPDATE cron.job SET command = 'SELECT 1' WHERE jobname = 'process-coi-reminders'`);
err = null; try { await db.exec(fwd); } catch (e) { err = e; }
try { await db.exec('ROLLBACK'); } catch (e) { /* ok */ }
check(err !== null, 'negative control 2: a job whose command cannot take the timeout aborts the transaction' + (err ? ` (${err.message})` : ''));
c = await closes(db);
check(c.untimed === 17, `negative control 2: nothing partially applied (untimed ${c.untimed}; process-coi-reminders now has no net.http_post)`);
await db.close();

console.log(fails === 0 ? '\nALL CHECKS PASSED' : `\n${fails} CHECK(S) FAILED`);
process.exit(fails === 0 ? 0 : 1);
