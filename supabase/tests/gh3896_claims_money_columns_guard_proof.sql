-- gh-3896 proof (UNEXECUTED, static only: no psql on the authoring host): the claims.deductible_stripe_id / signed_contract_price / live_charge_authorized_at / live_charge_authorized_by write guard. Run on a THROWAWAY Postgres only
-- (supabase/tests/gh3896_claims_money_columns_guard_proof_run.sh does it); never point it at production.
-- The schema is supabase/tests/gh2519_gh2564_throwaway_schema.sql (production's claims, quotes, contractors
-- and their guards as read 2026-10-08). The script is one transaction that ends in a RAISE (undo) and prints one
-- line per attempt. The runner executes it three times: TODAY (no guard), AFTER (forward applied), ROLLBACK
-- (rollback applied; must print exactly what TODAY printed).
-- The script ends in RAISE (the undo), never COMMIT; the runner treats the 'undo' error as success.
-- Each attempt runs as role authenticated (or anon / service_role) with a JWT sub, in its own exception block.
-- Fixture rows are inserted as the table owner (the guard does not apply to it) and carry is_test = true.
BEGIN;
CREATE TEMP TABLE proof_log(n serial, line text) ON COMMIT DROP;
CREATE FUNCTION pg_temp.try_as(p_role text, p_sub uuid, p_email text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE n int;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', p_role, 'email', p_email)::text, true);
  PERFORM set_config('role', p_role, true);
  BEGIN
    EXECUTE p_sql;
    GET DIAGNOSTICS n = ROW_COUNT;
    EXECUTE 'RESET ROLE';
    RETURN 'rows=' || n || CASE WHEN n > 0 THEN ' ACCEPTED' ELSE ' (no row)' END;
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    RETURN 'REJECTED ' || SQLSTATE || ' ' || left(SQLERRM, 110);
  END;
END $f$;
DO $proof$
DECLARE
  owner_id uuid := gen_random_uuid(); other_id uuid := gen_random_uuid();
  c uuid; r text; col text;
  cols text[] := ARRAY['deductible_stripe_id','signed_contract_price','live_charge_authorized_at','live_charge_authorized_by'];
  vals text[] := ARRAY['''ch_forged''','1','now()','''forged'''];
  i int;
BEGIN
  INSERT INTO public.claims(user_id, status, is_test) VALUES (owner_id, 'bidding', true) RETURNING id INTO c;
  INSERT INTO proof_log(line) VALUES ('GUARD trigger claims_guard_money_columns present: ' || EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.claims'::regclass AND tgname = 'claims_guard_money_columns' AND NOT tgisinternal));
  FOREACH col IN ARRAY cols LOOP
    INSERT INTO proof_log(line) VALUES ('GRANT authenticated UPDATE on claims.' || col || ': ' || has_column_privilege('authenticated','public.claims',col,'UPDATE'));
  END LOOP;

  -- U1 the closes-on statement: the owner rewrites all four (the defect / the negative control)
  r := pg_temp.try_as('authenticated', owner_id, 'owner@example.invalid', format('UPDATE public.claims SET deductible_stripe_id = ''ch_forged'', signed_contract_price = 1, live_charge_authorized_at = now(), live_charge_authorized_by = ''forged'' WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('U1 owner UPDATE all four (negative control): ' || r);
  UPDATE public.claims SET deductible_stripe_id = NULL, signed_contract_price = NULL, live_charge_authorized_at = NULL, live_charge_authorized_by = NULL WHERE id = c;

  -- U2..U5 each column alone (column by column, as the issue's closes-on asks)
  FOR i IN 1..4 LOOP
    r := pg_temp.try_as('authenticated', owner_id, 'owner@example.invalid', format('UPDATE public.claims SET %I = %s WHERE id = %L', cols[i], vals[i], c));
    INSERT INTO proof_log(line) VALUES ('U' || (i+1) || ' owner UPDATE ' || cols[i] || ' only: ' || r);
    EXECUTE format('UPDATE public.claims SET %I = NULL WHERE id = %L', cols[i], c);
  END LOOP;

  -- U6 the owner clears a value that was recorded
  UPDATE public.claims SET deductible_stripe_id = 'ch_real', signed_contract_price = 12000.00, live_charge_authorized_at = now(), live_charge_authorized_by = 'human' WHERE id = c;
  r := pg_temp.try_as('authenticated', owner_id, 'owner@example.invalid', format('UPDATE public.claims SET signed_contract_price = NULL WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('U6 owner UPDATE signed_contract_price=NULL on a recorded value: ' || r);
  r := pg_temp.try_as('authenticated', owner_id, 'owner@example.invalid', format('UPDATE public.claims SET live_charge_authorized_at = NULL WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('U6b owner UPDATE live_charge_authorized_at=NULL on a recorded value: ' || r);

  -- U7 unchanged values re-sent alongside another change are not a change
  r := pg_temp.try_as('authenticated', owner_id, 'owner@example.invalid', format('UPDATE public.claims SET deductible_stripe_id = deductible_stripe_id, signed_contract_price = signed_contract_price, live_charge_authorized_at = live_charge_authorized_at, live_charge_authorized_by = live_charge_authorized_by, status = ''waitlisted'' WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('U7 owner UPDATE four columns unchanged + status=waitlisted: ' || r);
  UPDATE public.claims SET status = 'bidding' WHERE id = c;

  -- U8 an ordinary owner write that does not name the columns
  r := pg_temp.try_as('authenticated', owner_id, 'owner@example.invalid', format('UPDATE public.claims SET status = ''waitlisted'' WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('U8 owner UPDATE status=waitlisted (columns not named): ' || r);
  UPDATE public.claims SET status = 'bidding' WHERE id = c;

  -- U9 deductible_amount is NOT guarded by this set (the held column): the dashboard save must keep working
  r := pg_temp.try_as('authenticated', owner_id, 'owner@example.invalid', format('UPDATE public.claims SET deductible_amount = 500 WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('U9 owner UPDATE deductible_amount (held, unguarded): ' || r);

  -- U10 a stranger cannot reach the row (RLS), guard or not
  r := pg_temp.try_as('authenticated', other_id, 'stranger@example.invalid', format('UPDATE public.claims SET signed_contract_price = 1 WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('U10 stranger UPDATE signed_contract_price: ' || r);

  -- S1..S3 service_role writes (docusign-webhook price-verify; admin-reissue-contract reset; human live-charge authorisation)
  r := pg_temp.try_as('service_role', NULL, NULL, format('UPDATE public.claims SET signed_contract_price = 13000.00, deductible_stripe_id = ''ch_webhook'' WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('S1 service_role UPDATE signed_contract_price + deductible_stripe_id: ' || r);
  r := pg_temp.try_as('service_role', NULL, NULL, format('UPDATE public.claims SET signed_contract_price = NULL WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('S2 service_role UPDATE signed_contract_price=NULL (admin-reissue reset): ' || r);
  r := pg_temp.try_as('service_role', NULL, NULL, format('UPDATE public.claims SET live_charge_authorized_at = now(), live_charge_authorized_by = ''human'' WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('S3 service_role UPDATE live_charge_authorized_at/_by: ' || r);

  -- A1 an admin session
  r := pg_temp.try_as('authenticated', other_id, 'dustinstohler1@gmail.com', format('UPDATE public.claims SET live_charge_authorized_at = now() WHERE id = %L', c));
  INSERT INTO proof_log(line) VALUES ('A1 admin UPDATE live_charge_authorized_at: ' || r);

  -- I1..I4 INSERT of a claim born with a forged column
  FOR i IN 1..4 LOOP
    r := pg_temp.try_as('authenticated', owner_id, 'owner@example.invalid', format('INSERT INTO public.claims(user_id, status, is_test, %I) VALUES (%L, ''documents_needed'', true, %s)', cols[i], owner_id, vals[i]));
    INSERT INTO proof_log(line) VALUES ('I' || i || ' owner INSERT claim with ' || cols[i] || ': ' || r);
  END LOOP;
  r := pg_temp.try_as('authenticated', owner_id, 'owner@example.invalid', format('INSERT INTO public.claims(user_id, status, is_test) VALUES (%L, ''documents_needed'', true)', owner_id));
  INSERT INTO proof_log(line) VALUES ('I5 owner INSERT claim, columns omitted: ' || r);
  r := pg_temp.try_as('service_role', NULL, NULL, format('INSERT INTO public.claims(user_id, status, is_test, signed_contract_price, live_charge_authorized_at) VALUES (%L, ''documents_needed'', true, 10, now())', other_id));
  INSERT INTO proof_log(line) VALUES ('I6 service_role INSERT claim with money columns: ' || r);

  -- END: owner-created rows (the owner INSERT attempts) holding a forged value; the fixture row c is excluded
  INSERT INTO proof_log(line) VALUES ('END owner-inserted claims holding a forged value: ' || (SELECT count(*) FROM claims WHERE user_id = owner_id AND id <> c AND (deductible_stripe_id IS NOT NULL OR signed_contract_price IS NOT NULL OR live_charge_authorized_at IS NOT NULL OR live_charge_authorized_by IS NOT NULL)));
END
$proof$;
SELECT line FROM proof_log ORDER BY n;
-- undo: nothing above is ever committed
DO $undo$ BEGIN RAISE EXCEPTION 'undo: gh3896 proof rolled back'; END $undo$;
