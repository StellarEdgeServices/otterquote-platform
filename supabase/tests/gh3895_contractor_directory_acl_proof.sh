#!/usr/bin/env bash
# gh-3895 local proof (Postgres 16, no Supabase needed): run the draft forward and rollback as a NON-superuser migration role against a seed that
# reproduces production's ACLs on the ten anon-executable SECURITY DEFINER functions (read 2026-12-02), and check:
#   group (a) get_contractors_public / get_contractor_licenses_public: refused for anon after, still callable by authenticated and service_role;
#   group (b) the other eight: ACL text byte-identical before and after;  rerun-safe;  rollback restores today's exact ACL text;  negative control rolls back.
# Usage: PGBIN=/usr/lib/postgresql/16/bin bash supabase/tests/gh3895_contractor_directory_acl_proof.sh   (run as a non-root OS user)
set -euo pipefail
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}; PORT=${PGPORT:-5545}
T=$(mktemp -d "${TMPDIR:-/tmp}/gh3895.XXXXXX"); PGDATA=${PGDATA:-$T/pg}   # unique scratch dir per run: no fixed /tmp paths, no stale copies
cd "$(dirname "$0")/../.."
F=supabase/migrations_drafts/gh3895_revoke_anon_execute_contractor_directory_rpcs.sql
R=supabase/migrations_rollbacks/gh3895_revoke_anon_execute_contractor_directory_rpcs_rollback.sql
rm -rf "$PGDATA"; "$PGBIN/initdb" -D "$PGDATA" -U postgres >/dev/null; "$PGBIN/pg_ctl" -D "$PGDATA" -o "-p $PORT -k $PGDATA" -l "$PGDATA/log" -w start >/dev/null
trap '"$PGBIN/pg_ctl" -D "$PGDATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
P="psql -h $PGDATA -p $PORT -U postgres -X -q -v ON_ERROR_STOP=1"
$P -c "create database t" >/dev/null; P="$P -d t"
fail=0; ok(){ echo "PASS $1"; }; ko(){ echo "FAIL $1"; fail=1; }
acl(){ $P -At -F' | ' -c "select p.proname, replace(coalesce(p.proacl::text,'NULL'),'mig','postgres') from pg_proc p where p.pronamespace='public'::regnamespace order by 1"; }
asmig(){ (echo "set role mig;"; cat "$1") | $P -f -; }
call(){ $P -At -c "set role $1" -c "select public.$2" 2>&1 || true; }
$P <<'SEED'
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create role mig nologin createrole;  -- migration role: not superuser, owns the functions (production: postgres)
grant usage on schema public to anon, authenticated, service_role, mig; grant create on schema public to mig;
set role mig;
-- the ten functions: stub bodies, production signatures, SECURITY DEFINER, production search_path
create function public.get_contractor_licenses_public(p_contractor_ids uuid[]) returns text language sql security definer set search_path=public as $$select 'licenses'::text$$;
create function public.get_contractors_public() returns text language sql security definer set search_path=public as $$select 'contractors'::text$$;
create function public.get_lead_prefill(p_lead_id uuid) returns text language sql security definer set search_path=public,pg_temp as $$select 'x'::text$$;
create function public.get_referral_agents_public() returns text language sql security definer set search_path=public as $$select 'x'::text$$;
create function public.is_admin_email() returns boolean language sql security definer set search_path='' as $$select false$$;
create function public.register_partner(p_agent_type text) returns text language sql security definer set search_path=public,pg_temp as $$select 'x'::text$$;
create function public.resolve_partner_slug(p text) returns text language sql security definer set search_path=public,pg_temp as $$select 'x'::text$$;
create function public.set_lead_role(p_lead_id uuid,p_role text,p_partner_industry text) returns boolean language sql security definer set search_path=public,pg_temp as $$select true$$;
create function public.track_referral_click(p_code text) returns uuid language sql security definer set search_path=public,pg_temp as $$select null::uuid$$;
create function public.update_lead_contact(p_lead_id uuid,p_name text,p_email text,p_phone text) returns boolean language sql security definer set search_path=public,pg_temp as $$select true$$;
-- reset to production ACLs, entry order as read 2026-12-02
do $$ declare f regprocedure; begin
 for f in select p.oid::regprocedure from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('get_contractor_licenses_public','get_contractors_public','get_lead_prefill','get_referral_agents_public','is_admin_email','register_partner','resolve_partner_slug','set_lead_role','track_referral_click','update_lead_contact') loop
   execute format('revoke all on function %s from public, anon, authenticated, service_role', f); end loop; end $$;
-- group A style: service_role, anon, authenticated
do $$ declare n text; begin foreach n in array array['get_contractor_licenses_public','get_contractors_public','get_lead_prefill','get_referral_agents_public','set_lead_role','update_lead_contact'] loop
  execute format('grant execute on function public.%I(%s) to service_role', n, (select pg_get_function_identity_arguments(p.oid) from pg_proc p where p.proname=n and p.pronamespace='public'::regnamespace));
  execute format('grant execute on function public.%I(%s) to anon', n, (select pg_get_function_identity_arguments(p.oid) from pg_proc p where p.proname=n and p.pronamespace='public'::regnamespace));
  execute format('grant execute on function public.%I(%s) to authenticated', n, (select pg_get_function_identity_arguments(p.oid) from pg_proc p where p.proname=n and p.pronamespace='public'::regnamespace));
 end loop;
 foreach n in array array['is_admin_email','resolve_partner_slug','track_referral_click','register_partner'] loop
  execute format('grant execute on function public.%I(%s) to anon', n, (select pg_get_function_identity_arguments(p.oid) from pg_proc p where p.proname=n and p.pronamespace='public'::regnamespace));
  execute format('grant execute on function public.%I(%s) to authenticated', n, (select pg_get_function_identity_arguments(p.oid) from pg_proc p where p.proname=n and p.pronamespace='public'::regnamespace));
  execute format('grant execute on function public.%I(%s) to service_role', n, (select pg_get_function_identity_arguments(p.oid) from pg_proc p where p.proname=n and p.pronamespace='public'::regnamespace));
 end loop;
 end $$;
-- register_partner: PUBLIC entry first, as in production
revoke all on function public.register_partner(text) from anon, authenticated, service_role;
grant execute on function public.register_partner(text) to public;
grant execute on function public.register_partner(text) to anon;
grant execute on function public.register_partner(text) to authenticated;
grant execute on function public.register_partner(text) to service_role;
reset role;
SEED
A=(get_contractors_public get_contractor_licenses_public)
B=(get_lead_prefill get_referral_agents_public is_admin_email register_partner resolve_partner_slug set_lead_role track_referral_click update_lead_contact)
acl > $T/gh3895_acl0.txt
asmig "$F" && ok "forward runs as non-superuser migration role" || ko "forward"
acl > $T/gh3895_acl1.txt
for n in "${B[@]}"; do [ "$(grep "^$n |" $T/gh3895_acl0.txt)" = "$(grep "^$n |" $T/gh3895_acl1.txt)" ] && ok "group b unchanged: $n" || ko "group b changed: $n"; done
for c in "get_contractors_public()" "get_contractor_licenses_public(array[]::uuid[])"; do
  grep -q "permission denied" <<<"$(call anon "$c")" && ok "anon refused: $c" || ko "anon not refused: $c"
  for r in authenticated service_role; do grep -q "permission denied" <<<"$(call $r "$c")" && ko "$r refused: $c" || ok "$r still callable: $c"; done
done
asmig "$F" && acl | diff -q - $T/gh3895_acl1.txt >/dev/null && ok "forward is rerun-safe (same ACL text)" || ko "rerun"
asmig "$R" && acl | diff -q - $T/gh3895_acl0.txt >/dev/null && ok "rollback restores today's exact ACL text" || ko "rollback"
asmig "$R" && acl | diff -q - $T/gh3895_acl0.txt >/dev/null && ok "rollback is rerun-safe" || ko "rollback rerun"
sed '/^REVOKE EXECUTE ON FUNCTION public.get_contractors_public/d' "$F" > $T/gh3895_neg.sql
asmig $T/gh3895_neg.sql >/dev/null 2>&1 && ko "negative control did not fail" || { acl | diff -q - $T/gh3895_acl0.txt >/dev/null && ok "negative control: assertion fires and the transaction rolls back" || ko "negative control left changes"; }
$P -c "create role supabase_admin nologin" >/dev/null
out=$( (echo "set role mig;"; echo "alter default privileges for role supabase_admin in schema public revoke execute on functions from anon;") | $P -f - 2>&1 || true )
grep -q "permission denied to change default privileges" <<<"$out" && ok "ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin is refused for the non-member migration role" || ko "default-privileges refusal not reproduced"
exit $fail
