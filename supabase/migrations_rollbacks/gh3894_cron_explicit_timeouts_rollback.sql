-- STATUS (gh-1438, as of 2026-12-03T20:43:06Z): NOT APPLIED
-- FILE ROLE: rollback file of set gh3894_cron_explicit_timeouts (the STATUS is the set's; it describes the forward migration)
-- EVIDENCE: the command text below is the live text of each job read from production cron.job on 2026-12-03 (read-only SELECT, project yeszghaspzwwstvsrioa); md5 of each text is listed and is checked by supabase/tests/gh3894_cron_explicit_timeouts_proof.mjs against supabase/tests/gh3894_cron_seed.json. No bearer token appears in any command: each reads the vault by secret name.
-- REPO COPY: none in supabase/migrations/ (manual reference rollback)
-- DO NOT RUN FROM THIS DIRECTORY -- see supabase/migrations_drafts/README.md
--
-- gh-3894 ROLLBACK for supabase/migrations_drafts/gh3894_cron_explicit_timeouts.sql
--
-- Manual reference only. Never rename this into a 14-digit timestamp or move it into supabase/migrations/ -- the CLI would replay it FORWARD.
-- Restores each of the 19 jobs' command to its exact pre-change text (jobs 3..30 return to the 5000 ms default; job 7 returns to 35000 ms).
-- Looks each job up by jobname, raises if one is missing (nothing is changed then). Schedules and active flags are not touched.
-- Before running, diff against the apply session's pre-image: SELECT jobname, md5(command) FROM cron.job ORDER BY jobid; (expect the md5 values in the forward-changed state to differ and these to match after).
-- Pre-change md5 of the 19 commands:
--   3   process-bid-expirations                802acc3ecdb82c30a1959776837e0e5e
--   4   process-coi-reminders                  a07bd576223ffc3d9626ffab9282b85a
--   5   process-dunning-cron                   8854dbadef97e6542b3f3a327a7f07a1
--   7   platform-health-check-cron             3684bead17b378dd63629ad48a21e10d
--   8   process-payout-reminders               1c2765ca3658d98a631e29bf53342a74
--   10  process-hover-rebate-scan              7ce99dccd8afe412078527312b6fda5a
--   13  send-incomplete-onboarding-reminders   e8846b17fb33b86e3f382fe276c5537c
--   14  manufacturer-cert-scrape               048209633fba1e89447ac57620e25887
--   15  warranty-manifest-refresh              2ac49c57ec67f2ae22a8cf15388abfd1
--   16  home-profile-prompt-hourly             0ee8890df122e6902dc292571253c329
--   17  process-auto-bids                      30a246aa86aad696c845efc2f9312229
--   18  counter-sig-reminders                  978a46c84940eadac6e657870430bf19
--   19  watch-template-mapping                 f84db0af54fcfaa215787e639c371efd
--   20  send-homeowner-next-steps              2e02e3d18107d1d8f2b501ff78681657
--   21  gh1932-homeowner-signup-sweep          49fb46ca1ff4b23f89e94f7405e9e4f8
--   24  gh2121-lead-next-step-reminder         d2871dad570e3ca23b8825954a366b8a
--   25  gh2154-p4-partner-onboarding-sweep     479f50ce81840d7d6b5efbf74926a0f4
--   26  gh2154-p5-invite-reminder-sweep        3949c1bbc27baeaf3e06ba8374bbb768
--   30  gh3428-owner-alert-sweep               ff60a811aceb18eea57e237193c61dde

BEGIN;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'process-bid-expirations';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job process-bid-expirations not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/process-bid-expirations',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'process-coi-reminders';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job process-coi-reminders not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/process-coi-reminders',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'process-dunning-cron';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job process-dunning-cron not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$SELECT net.http_post(url := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/process-dunning', headers := jsonb_build_object('Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || '', 'Content-Type', 'application/json'), body := '{}'::jsonb) AS request_id;$gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'platform-health-check-cron';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job platform-health-check-cron not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/platform-health-check',
    headers := ('{"Content-Type": "application/json", "Authorization": "Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || '"}')::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 35000
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'process-payout-reminders';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job process-payout-reminders not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/process-payout-reminders',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'process-hover-rebate-scan';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job process-hover-rebate-scan not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/process-hover-rebate',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{"scan": true}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'send-incomplete-onboarding-reminders';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job send-incomplete-onboarding-reminders not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/send-incomplete-onboarding-reminders',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'manufacturer-cert-scrape';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job manufacturer-cert-scrape not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/scrape-manufacturer-certs',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{"manufacturer":"all"}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'warranty-manifest-refresh';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job warranty-manifest-refresh not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$SELECT net.http_post(
    url := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/refresh-warranty-manifest',
    headers := ('{"Authorization": "Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || '", "Content-Type": "application/json"}')::jsonb,
    body := '{}'::jsonb
  ) AS request_id$gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'home-profile-prompt-hourly';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job home-profile-prompt-hourly not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url    := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/send-home-profile-prompt',
    body   := '{}',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'X-Cron-Secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')
    )
  );
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'process-auto-bids';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job process-auto-bids not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
    SELECT net.http_post(
      url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/process-auto-bids',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
      ),
      body    := '{}'::jsonb
    ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'counter-sig-reminders';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job counter-sig-reminders not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/counter-sig-reminders',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'watch-template-mapping';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job watch-template-mapping not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/watch-template-mapping',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'send-homeowner-next-steps';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job send-homeowner-next-steps not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/send-homeowner-next-steps',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'gh1932-homeowner-signup-sweep';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job gh1932-homeowner-signup-sweep not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/notify-admin-new-homeowner',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{"event_type":"signup_sweep"}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'gh2121-lead-next-step-reminder';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job gh2121-lead-next-step-reminder not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/send-lead-next-step-reminder',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'gh2154-p4-partner-onboarding-sweep';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job gh2154-p4-partner-onboarding-sweep not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/send-partner-onboarding',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'gh2154-p5-invite-reminder-sweep';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job gh2154-p5-invite-reminder-sweep not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/send-partner-invite-reminder',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

DO $rb$
DECLARE j bigint;
BEGIN
  SELECT jobid INTO j FROM cron.job WHERE jobname = 'gh3428-owner-alert-sweep';
  IF j IS NULL THEN RAISE EXCEPTION 'gh-3894 rollback: cron job gh3428-owner-alert-sweep not found'; END IF;
  PERFORM cron.alter_job(job_id := j, command := $gh3894$
  SELECT net.http_post(
    url     := 'https://yeszghaspzwwstvsrioa.supabase.co/functions/v1/owner-alert-sweep',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_service_role_key') || ''
    ),
    body    := '{}'::jsonb
  ) AS request_id;
  $gh3894$);
END
$rb$;

COMMIT;
