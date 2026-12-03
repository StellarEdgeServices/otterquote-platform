# Pre-flight: gh3894_cron_explicit_timeouts (Tier 3B, NOT APPLIED)

Draft authored 2026-12-03T20:43:06Z (stamp.py) under gh-3894 (CTO RUN 110, worker cto110-pr3894). Nothing here has been applied. The behaviour was run only on PGlite with pg_cron stubbed (`supabase/tests/gh3894_cron_explicit_timeouts_proof.mjs`).

## What the forward file does
One transaction, 19 `DO` blocks, one per cron job, each looked up by `jobname`: inserts `, timeout_milliseconds := N` before the final `)` of the job's `net.http_post(...)` call and writes it with `cron.alter_job(job_id, command)`. 18 jobs go from pg_net's 5000 ms default to 25 to 120 s; job 7 `platform-health-check-cron` goes 35000 to 60000 (optional block). Schedules, active flags, URLs, headers, bodies and the Edge Functions are not touched. A missing jobname or an unrewritable command RAISES and the whole transaction rolls back.

## Read-only checks before apply (SELECT only)
1. Count and untimed (expect jobs 19, untimed 18, min_timeout_ms 35000; any other number means the job list moved since 2026-12-03, re-read before applying):
   `SELECT count(*) AS jobs, count(*) FILTER (WHERE t IS NULL) AS untimed, min(t) AS min_timeout_ms FROM (SELECT (regexp_match(command,'timeout_milliseconds\s*:=\s*([0-9]+)'))[1]::int AS t FROM cron.job WHERE command ILIKE '%net.http_post%') x;`
2. Pre-image for the rollback: `SELECT jobid, jobname, left(md5(command), 16) FROM cron.job ORDER BY jobid;` and compare with the 16-character md5 prefixes at the top of the rollback file (19 rows). A mismatch on any job means that job's command changed after the rollback was written: do not rely on the rollback for that job until its text is re-read.
3. No literal token: `SELECT jobid FROM cron.job WHERE command ~* 'eyJ[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9_.-]{20,}';` expect 0 rows (read 2026-12-03: 0 rows, all 19 use `vault.decrypted_secrets`).
4. Nobody reads the pg_net response (justifies the job 7 raise): `SELECT 1 FROM pg_proc WHERE prosrc ILIKE '%_http_response%' AND pronamespace NOT IN ('net'::regnamespace,'pg_catalog'::regnamespace);` and the same on `pg_views.definition` and `cron.job.command`: expect 0 rows (read 2026-12-03: 0 rows).
5. Edge Function wall-clock limit is not verified here; 120000 is the largest value used, on a weekly and a quarterly job.

## Apply
Tier 3B: review, R-097 24-hour notice (the window starts only when posted), then a recorded apply through Supabase `apply_migration`; file the forward under `supabase/migrations/<recorded version>_gh3894_cron_explicit_timeouts.sql` and keep the rollback and this note here. Merging the PR alone does not change production (gh-2009's lesson). Note for the filing step: a file in `supabase/migrations/` is replayed on fresh Supabase branches, where a cron job that was created outside the migrations may be absent; this file raises on a missing job by design. Decide at filing time (file under `migrations_applied_manually/` as gh-1438 does for out-of-ledger applies, or add a branch guard).

## After apply
- Rerun check 1: expect `untimed = 0` and `min_timeout_ms = 25000`, jobs = 19.
- `SELECT jobname, schedule, active FROM cron.job ORDER BY jobid;` must equal the pre-apply read (the file changes no schedule or flag).
- Over the next 24 h, `net._http_response` rows with `timed_out` for these URLs should fall. Functions that were already finishing in 5 to 12 s will now be recorded with their real status code instead of a timeout. Rows that spent the 5 s in DNS or connect (13 of 18 in the 6 h read) may or may not improve: not measured.

## Overlap (a run starting while the previous one is still waiting)
pg_net only waits; the function keeps running either way. A longer timeout does not start anything new and does not stop anything: each cron tick posts a new request regardless of whether the previous request has finished. The only new effect is that the previous request's row stays open longer. Per schedule: hourly, daily, weekly, quarterly and 15/30-minute jobs: timeout is far below the period, no overlap of waits. process-auto-bids (5 min, 30 s timeout): max measured 7.1 s, no overlap. gh3428-owner-alert-sweep (30 s schedule, 25 s timeout, max measured 20.4 s): a wait can last until 25 s, the next tick fires at 30 s, so waits do not overlap each other; the function itself overlapping is determined by its own runtime, which the timeout does not change.

## Blast radius
No function code, no schedule, no data. pg_net waits longer before recording a timeout, so net._http_response rows reach their real outcome. Money-path jobs touched: process-dunning-cron (jobid 5).

## Rollback
`supabase/migrations_rollbacks/gh3894_cron_explicit_timeouts_rollback.sql`: restores each of the 19 commands byte for byte (proof run: byte-identical to the production text).
