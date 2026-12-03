-- STATUS (gh-1438, as of 2026-12-03T20:43:06Z): NOT APPLIED
-- FILE ROLE: forward file of set gh3894_cron_explicit_timeouts
-- EVIDENCE: production yeszghaspzwwstvsrioa read-only 2026-12-03 (issue #3894 comment 7390792826 and the PR body): 19 pg_cron jobs, all 19 call net.http_post, only jobid 7 passes timeout_milliseconds (35000), the other 18 take pg_net 0.20.0's default 5000 ms; no literal token in any command (all read the bearer from vault.decrypted_secrets). No ledger row for this set.
-- REPO COPY: none in supabase/migrations/ yet
-- DO NOT RUN FROM THIS DIRECTORY: apply only through the Tier 3B path (migration-author, review, R-097 24-hour notice, a recorded apply).
-- Rollback: supabase/migrations_rollbacks/gh3894_cron_explicit_timeouts_rollback.sql (restores each job's exact current command text)
-- Pre-flight: supabase/migrations_rollbacks/gh3894_cron_explicit_timeouts_pre-flight.md   Proof (PGlite, stubbed cron): supabase/tests/gh3894_cron_explicit_timeouts_proof.mjs
--
-- gh-3894: give every pg_cron job that calls an Edge Function through net.http_post an explicit timeout_milliseconds.
-- 18 jobs take pg_net's 5000 ms default; over 7 days 187 of 25,979 runs ran longer than 5 s and pg_net recorded them as timed out
-- although the functions finished. This file only changes how long pg_net WAITS before it records a timeout. The Edge Functions,
-- the schedules, the active flags, the URLs, the headers and the bodies are untouched.
--
-- Convention (same as gh738 / gh2009): one DO block per job, the job looked up by jobname (never by jobid), cron.alter_job with the
-- command only. Each block RAISES if its jobname does not exist or if the rewritten command does not carry the new timeout, so a
-- misspelled name or a command shape the rewrite cannot handle aborts the whole transaction and nothing changes. A command that
-- already has a timeout_milliseconds is left alone (idempotent: running the file twice changes nothing the second time).
-- The rewrite inserts `, timeout_milliseconds := N` before the final `)` of the net.http_post call; the final DO block checks the result.
--
-- jobid job                                    function                           7d max ms timeout  cadence
--   3   process-bid-expirations                process-bid-expirations            6914      30000   hourly
--   4   process-coi-reminders                  process-coi-reminders              4529      60000   daily 08:00
--   5   process-dunning-cron                   process-dunning                    11566     60000   30 min
--   7   platform-health-check-cron             platform-health-check              31762     60000   15 min
--   8   process-payout-reminders               process-payout-reminders           4061      60000   daily 09:00
--   10  process-hover-rebate-scan              process-hover-rebate               6214      30000   30 min
--   13  send-incomplete-onboarding-reminders   send-incomplete-onboarding-reminders 5667      60000   daily 14:00
--   14  manufacturer-cert-scrape               scrape-manufacturer-certs          4802      120000  weekly Sun 08:00
--   15  warranty-manifest-refresh              refresh-warranty-manifest          n/a       120000  quarterly
--   16  home-profile-prompt-hourly             send-home-profile-prompt           6663      30000   hourly
--   17  process-auto-bids                      process-auto-bids                  7123      30000   5 min
--   18  counter-sig-reminders                  counter-sig-reminders              7077      30000   30 min
--   19  watch-template-mapping                 watch-template-mapping             6478      30000   hourly :20
--   20  send-homeowner-next-steps              send-homeowner-next-steps          9790      30000   30 min
--   21  gh1932-homeowner-signup-sweep          notify-admin-new-homeowner         6890      30000   15 min
--   24  gh2121-lead-next-step-reminder         send-lead-next-step-reminder       5671      30000   hourly
--   25  gh2154-p4-partner-onboarding-sweep     send-partner-onboarding            7178      30000   15 min
--   26  gh2154-p5-invite-reminder-sweep        send-partner-invite-reminder       7329      30000   15 min
--   30  gh3428-owner-alert-sweep               owner-alert-sweep                  20360     25000   30 s
-- (job 15 runs quarterly and did not run inside the 7-day window: its 120000 is not measured, it is the largest value used.)
--
-- Job 7 (platform-health-check-cron) is the OPTIONAL last block: 35000 -> 60000, because its measured maximum is 31762 ms (3.2 s of headroom).
-- Evidence it is safe: no cron command, view, trigger or function in the database references net._http_response (pg_proc/pg_views/cron.job scan
-- 2026-12-03, 0 rows), and platform-health-check writes its own results to cron_health from inside the function; nothing reads the pg_net response.
-- A 60 s wait on a 15-minute schedule cannot overlap the next run. Delete that block to leave job 7 at 35000: the closes-on query passes either way.

BEGIN;

-- job 3 process-bid-expirations -> process-bid-expirations (hourly; 7d max 6914 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'process-bid-expirations';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job process-bid-expirations not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job process-bid-expirations (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 4 process-coi-reminders -> process-coi-reminders (daily 08:00; 7d max 4529 ms): 60000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'process-coi-reminders';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job process-coi-reminders not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 60000)\1');
    IF n !~ 'timeout_milliseconds := 60000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job process-coi-reminders (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 5 process-dunning-cron -> process-dunning (30 min; 7d max 11566 ms): 60000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'process-dunning-cron';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job process-dunning-cron not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 60000)\1');
    IF n !~ 'timeout_milliseconds := 60000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job process-dunning-cron (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 8 process-payout-reminders -> process-payout-reminders (daily 09:00; 7d max 4061 ms): 60000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'process-payout-reminders';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job process-payout-reminders not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 60000)\1');
    IF n !~ 'timeout_milliseconds := 60000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job process-payout-reminders (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 10 process-hover-rebate-scan -> process-hover-rebate (30 min; 7d max 6214 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'process-hover-rebate-scan';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job process-hover-rebate-scan not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job process-hover-rebate-scan (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 13 send-incomplete-onboarding-reminders -> send-incomplete-onboarding-reminders (daily 14:00; 7d max 5667 ms): 60000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'send-incomplete-onboarding-reminders';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job send-incomplete-onboarding-reminders not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 60000)\1');
    IF n !~ 'timeout_milliseconds := 60000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job send-incomplete-onboarding-reminders (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 14 manufacturer-cert-scrape -> scrape-manufacturer-certs (weekly Sun 08:00; 7d max 4802 ms): 120000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'manufacturer-cert-scrape';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job manufacturer-cert-scrape not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 120000)\1');
    IF n !~ 'timeout_milliseconds := 120000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job manufacturer-cert-scrape (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 15 warranty-manifest-refresh -> refresh-warranty-manifest (quarterly; 7d max not measured ms): 120000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'warranty-manifest-refresh';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job warranty-manifest-refresh not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 120000)\1');
    IF n !~ 'timeout_milliseconds := 120000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job warranty-manifest-refresh (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 16 home-profile-prompt-hourly -> send-home-profile-prompt (hourly; 7d max 6663 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'home-profile-prompt-hourly';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job home-profile-prompt-hourly not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job home-profile-prompt-hourly (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 17 process-auto-bids -> process-auto-bids (5 min; 7d max 7123 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'process-auto-bids';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job process-auto-bids not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job process-auto-bids (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 18 counter-sig-reminders -> counter-sig-reminders (30 min; 7d max 7077 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'counter-sig-reminders';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job counter-sig-reminders not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job counter-sig-reminders (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 19 watch-template-mapping -> watch-template-mapping (hourly :20; 7d max 6478 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'watch-template-mapping';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job watch-template-mapping not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job watch-template-mapping (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 20 send-homeowner-next-steps -> send-homeowner-next-steps (30 min; 7d max 9790 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'send-homeowner-next-steps';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job send-homeowner-next-steps not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job send-homeowner-next-steps (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 21 gh1932-homeowner-signup-sweep -> notify-admin-new-homeowner (15 min; 7d max 6890 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'gh1932-homeowner-signup-sweep';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job gh1932-homeowner-signup-sweep not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job gh1932-homeowner-signup-sweep (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 24 gh2121-lead-next-step-reminder -> send-lead-next-step-reminder (hourly; 7d max 5671 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'gh2121-lead-next-step-reminder';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job gh2121-lead-next-step-reminder not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job gh2121-lead-next-step-reminder (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 25 gh2154-p4-partner-onboarding-sweep -> send-partner-onboarding (15 min; 7d max 7178 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'gh2154-p4-partner-onboarding-sweep';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job gh2154-p4-partner-onboarding-sweep not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job gh2154-p4-partner-onboarding-sweep (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 26 gh2154-p5-invite-reminder-sweep -> send-partner-invite-reminder (15 min; 7d max 7329 ms): 30000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'gh2154-p5-invite-reminder-sweep';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job gh2154-p5-invite-reminder-sweep not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 30000)\1');
    IF n !~ 'timeout_milliseconds := 30000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job gh2154-p5-invite-reminder-sweep (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 30 gh3428-owner-alert-sweep -> owner-alert-sweep (30 s; 7d max 20360 ms): 25000 ms
DO $mig$
DECLARE j bigint; c text; n text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'gh3428-owner-alert-sweep';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job gh3428-owner-alert-sweep not found'; END IF;
  IF c !~* 'timeout_milliseconds' THEN
    n := regexp_replace(c, '\)([^)]*)$', ', timeout_milliseconds := 25000)\1');
    IF n !~ 'timeout_milliseconds := 25000\)[^)]*$' THEN
      RAISE EXCEPTION 'gh-3894: could not add the timeout to cron job gh3428-owner-alert-sweep (jobid %)', j;
    END IF;
    PERFORM cron.alter_job(job_id := j, command := n);
  END IF;
END
$mig$;

-- job 7 platform-health-check-cron -> platform-health-check (15 min; 7d max 31762 ms): 35000 -> 60000 ms (OPTIONAL, see header)
DO $mig$
DECLARE j bigint; c text;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'platform-health-check-cron';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894: cron job platform-health-check-cron not found'; END IF;
  IF position('timeout_milliseconds := 35000' IN c) > 0 THEN
    c := replace(c, 'timeout_milliseconds := 35000', 'timeout_milliseconds := 60000');
    IF position('timeout_milliseconds := 60000' IN c) = 0 THEN RAISE EXCEPTION 'gh-3894: job 7 rewrite did not take'; END IF;
    PERFORM cron.alter_job(job_id := j, command := c);
  ELSIF position('timeout_milliseconds := 60000' IN c) = 0 THEN
    RAISE EXCEPTION 'gh-3894: job 7 has an unexpected timeout; not touched';
  END IF;
END
$mig$;

-- Verify (the #3894 closes-on query, as a check): every net.http_post job has an explicit timeout of at least 25000 ms.
DO $mig$
DECLARE jobs int; untimed int; mn int;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE t IS NULL), min(t) INTO jobs, untimed, mn
    FROM (SELECT (regexp_match(command, 'timeout_milliseconds\s*:=\s*([0-9]+)'))[1]::int AS t
            FROM cron.job WHERE command ILIKE '%net.http_post%') x;
  IF untimed <> 0 OR mn < 25000 THEN
    RAISE EXCEPTION 'gh-3894: verify failed: jobs %, untimed %, min_timeout_ms %', jobs, untimed, mn;
  END IF;
END
$mig$;

COMMIT;
