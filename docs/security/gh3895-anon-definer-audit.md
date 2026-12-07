# gh-3895: audit of the ten anon-executable SECURITY DEFINER functions in `public`

Written 2026-12-02T18:29:46Z for issue #3895 (Refs #3895). This is a read of the repository only. No production query was run and no SQL was applied. "Latest definition" means the newest-versioned file in the repo that defines the function; where the repo cannot prove it equals production, the entry says UNVERIFIED vs prod.

Production facts used (all from the #3895 body and its TRIAGE: ADMIT comment, read-only SELECTs by CTO run 108 on 2026-11-23 and re-run 2026-12-02): ten non-extension SECURITY DEFINER functions in `public` are executable by `anon`, all owned by `postgres` with explicit grants; `register_partner` is also granted to PUBLIC; the `pg_default_acl` row for `supabase_admin` in `public` (objtype `f`) grants `anon` EXECUTE and is the only row matching `anon=X`.

## Summary

| function | latest definition | in-body caller check | anon safe? | anon caller in repo (logged-out page) |
|---|---|---|---|---|
| get_contractor_licenses_public | migrations/20260811135454_v106_..._security_invoker.sql:21 | none (row filter only) | SAFE by design, but no anon caller | none found: callers sit behind `Auth.requireAuth()` |
| get_contractors_public | migrations/20260812131707_v109_..._phase1_functions.sql:37 | none (row filter only) | SAFE by design, but no anon caller | none found: callers sit behind `Auth.requireAuth()` |
| get_lead_prefill | migrations/20261020165939_gh2849_get_lead_prefill_zip.sql:23 | capability: unguessable lead id + 30 min + single use | SAFE (capability design) | yes, 14+ pre-auth pages |
| get_referral_agents_public | migrations/20260812131707_v109_..._phase1_functions.sql:102 | none (row filter only) | SAFE by design | yes, ref*.html, trade-selector, recruit |
| is_admin_email | migrations_applied_manually/20261101192634_gh3009_admin_emails_table.sql:38 | decides from the caller's own JWT email | SAFE | yes: RLS policies evaluate it as anon |
| register_partner | migrations/20260927235229_gh2154_register_partner_rate_limit_fix.sql:318 (plus in-place rewrite, see entry) | rate limit + validation; service_role-only branches | SAFE as the public signup RPC | yes, partner signup pages |
| resolve_partner_slug | migrations_applied_manually/20261030141959_p18_resolve_partner_slug.sql:25 | none needed (read-only, returns one code) | SAFE | yes, netlify edge function with the anon key |
| set_lead_role | migrations/20260916132127_gh1994_router_leads_columns.sql:385 | capability: lead id + 30 min + unused prefill | SAFE (capability design) | yes, router pages |
| track_referral_click | migrations/20260829221649_gh1302_track_referral_click_dedupe_and_is_test.sql:33 | rate limit + active-agent resolve | SAFE, with an availability note | yes, ref*.html |
| update_lead_contact | migrations/20260920161339_gh2042_update_lead_contact_optional_phone.sql:26 | capability: lead id + 30 min + unused prefill | SAFE (capability design) | yes, router pages |

No function is marked UNSAFE for anon. Revision 2026-12-02 (CTO run 109, worker fix3938): the two functions with no logged-out caller (get_contractors_public, get_contractor_licenses_public) ARE revoked from PUBLIC and anon by the companion draft migration, with authenticated and service_role granted explicitly; the other eight keep anon EXECUTE because each has a live logged-out caller. Production reads for this revision (SELECT only, 2026-12-02): both group (a) functions are SECURITY DEFINER, owner postgres, `search_path=public`, one overload, ACL `{postgres=X/postgres,service_role=X/postgres,anon=X/postgres,authenticated=X/postgres}`; no policy, view or function in public/auth/storage/realtime references either; register_partner has exactly one overload in production (the 21-argument one) and its body was read live (see the hardening notes below). The in-file `anon caller` column above is repo-only and unchanged.

A prior caller review already kept eight of these as real anon callers: `supabase/migrations/20260926230502_gh1529_p2_revoke_anon_execute_drift_trigger_fns.sql` (lines 80-105, 139-143) lists get_lead_prefill, set_lead_role, update_lead_contact, get_referral_agents_public, register_partner and track_referral_click as KEPT with grep evidence.

## Per function

### get_contractor_licenses_public(uuid[])
- Latest definition: `supabase/migrations/20260811135454_v106_contractor_licenses_public_security_invoker.sql:21` (filename says "security_invoker", body is SECURITY DEFINER, `search_path = public`, STABLE). Same text at `sql/v106-contractor-licenses-public-security-invoker.sql:25`. The file is a verbatim copy of the ledger statement (its own header says so).
- Reads: `contractor_licenses` (contractor_id, jurisdiction_level, municipality, license_number, expiration_date, verification_url), joined by sub-select to `contractors` with `status IN ('active','approved')`. Writes: none.
- In-body caller check: none. Row gate is the status filter only.
- Anon safe: yes. It replaced the public view `contractor_licenses_public` (dropped in the same file), so the same rows were world-readable before. Output is license facts for approved contractors, not private data.
- Callers: `bids.html:673` and `react-app/app/(homeowner)/bids/use-bids-data.ts:212`. `bids.html:561` calls `Auth.requireAuth()` first; the react path is the `(homeowner)` route group. No logged-out caller found.
- Prod match: filed from the ledger, no later redefinition found by grep. Not independently verified against prod.

### get_contractors_public()
- Latest definition: `supabase/migrations/20260812131707_v109_contractors_referral_agents_public_security_invoker_phase1_functions.sql:37` (SECURITY DEFINER, `search_path = public`, STABLE). Copy at `sql/v109-contractors-referral-agents-public-security-invoker.sql:57`.
- Reads: `public.contractors` (company, contact_name, city/state, trades, rating, photos, `license_number`, review URLs, status, `public_directory_optin`, a derived `license_doc_state`). Writes: none.
- In-body caller check: none. `WHERE status = ANY (ARRAY['active','approved'])` is the sole gate (the function comment says so: same posture as the old `contractors_public` view).
- Anon safe: yes by the stated design (previously a public view), but it does expose `contact_name` and `license_number` for every active or approved contractor to the open internet.
- Callers: `bids.html:627`, `contractor-about.html:519,549`, `repair-intake.html:1376`, `react-app/app/(homeowner)/bids/use-bids-data.ts:105`, `react-app/app/(homeowner)/repair-intake/use-repair-intake-data.ts:81`. `bids.html:561`, `contractor-about.html:478` and `repair-intake.html:892` all call `Auth.requireAuth()` first. No logged-out caller found.
- Prod match: no later redefinition found by grep. Not independently verified against prod.

### get_lead_prefill(uuid)
- Latest definition: `supabase/migrations/20261020165939_gh2849_get_lead_prefill_zip.sql:23` (DROP + CREATE, plpgsql, SECURITY DEFINER, VOLATILE, `search_path = public, pg_temp`). Superseded definition: `20260916132127_gh1994_router_leads_columns.sql:318`. The gh2849 file header still reads NOT APPLIED (a drafting header kept by the gh-3324 filing rule); `supabase/migrations_drafts/README.md` line 41 lists `gh2849_get_lead_prefill_zip` among the versions confirmed APPLIED and filed as a byte copy of the ledger statement.
- Reads and writes: `UPDATE public.leads SET prefill_used_at = now() ... RETURNING name, email, phone, zip`. So it both reads PII and writes the single-use stamp.
- In-body caller check: no identity check. The guard is a capability: the caller must know the lead's uuid (`gen_random_uuid()`, baseline schema line 645), the row must be under 30 minutes old, and `prefill_used_at` must be NULL; the first successful call burns it.
- Anon safe: yes, as designed. A pre-auth router has no session, so there is nothing else to check. Residual risk (not new): anyone who learns a lead uuid inside the 30-minute window can read that lead's contact data once, or burn the prefill. Whether a lead uuid is exposed anywhere to a third party depends on `leads` RLS and was not audited here.
- Callers (logged-out): `contractor-join.html:517`, `hi-1/4/5.html`, `ins-1/3/5.html`, `partner-adjusters/influencers/inspectors/insurance/other/re.html`, `react-app/app/get-started/page.tsx:842`.
- Prod match: ledger byte copy per README; the pre-gh2849 production body was read on 2026-10-19 and matched the gh1994 text. Treated as matching.

### get_referral_agents_public()
- Latest definition: `supabase/migrations/20260812131707_v109_..._phase1_functions.sql:102` (SECURITY DEFINER, `search_path = public`, STABLE). Copy at `sql/v109-...sql:122`.
- Reads: `public.referral_agents` columns id, first_name, last_name, company, photo_url, bio, website, service_area, agent_type, status, `unique_code`, `recruit_code`, `WHERE status = 'active'`. Writes: none.
- In-body caller check: none. Row gate is `status = 'active'`.
- Anon safe: yes, by design: `unique_code` and `recruit_code` are the public referral and recruiting links, and the old `referral_agents_public` view exposed the same columns. No email or phone is returned.
- Callers (logged-out): `ref.html:169`, `ref-re.html:773`, `ref-insurance.html:829`, `ref-inspector.html:872`, `trade-selector.html:1301,1313`, `recruit.html:270`, `partner-profile.html:353`, `js/config.js:270`, `js/partner-registration.js:195`, `react-app/app/trade-selector/page.tsx:152,164`.
- Prod match: no later redefinition found by grep. Not independently verified.

### is_admin_email()
- Latest definition: `supabase/migrations_applied_manually/20261101192634_gh3009_admin_emails_table.sql:38` (SQL, STABLE, SECURITY DEFINER, `search_path = ''`, grants to anon, authenticated, service_role at lines 54-55). Its header still says "DRAFT ONLY. NOT APPLIED"; the version `20261101192634` is listed in `supabase/migrations-reconciliation-baseline.json` (lines 293, 384), which is the ledger snapshot, so it is applied. Earlier definitions: `migrations/20260621213735_p18_admin_identity_allowlist.sql:7`, baseline `:2912`. The many `supabase/tests/*.sql` definitions are test stubs, not production.
- Reads: `public.admin_emails` (no client grants, RLS on, no policies) matched against `auth.jwt() ->> 'email'`. Writes: none.
- In-body caller check: it IS the check. It answers only "is the caller's own signed JWT email on the allowlist"; an anon call has no email claim and returns false. It does not take an argument, so it cannot be used to probe other people's addresses.
- Anon safe: yes, and required. The file comment says RLS policies evaluated for `anon` call it by name; revoking anon EXECUTE would make those policies error for anon requests. Callers also include `netlify/edge-functions/admin-auth-gate.ts:68` and the admin pages.
- Prod match: UNVERIFIED vs prod for the body text only in the sense that the filed copy's header is stale; the ledger row exists. `supabase/tests/gh3470_is_admin_email_gh3009.sql` holds a proof copy.

### register_partner(...) (21-argument overload)
- Latest definition: `supabase/migrations/20260927235229_gh2154_register_partner_rate_limit_fix.sql:318` (plpgsql, SECURITY DEFINER, `search_path TO 'public', 'pg_temp'`). It has been redefined at least ten times (baseline `:2419`, v95 `:102`, gh846 `:31`, gh973 `:22`, gh1059 `:62`, gh1075 `:27`, gh2154_p2 `:91`, gh2154_p5 `:179`, gh2155 `:44`, gh2154 rate-limit-fix `:318`), and `migrations_applied_manually/20261030165458_gh3239_partner_agreement_v4.sql` then rewrites the live body in place (a text replace of the `v3-2026-09` initializer with v4), so no single repo file is the live text.
- UNVERIFIED vs prod: the live body is the gh2154 file plus a runtime rewrite that exists only as a script, and the repo's proof scripts (`supabase/tests/gh3239_*_proof_run.sh` and the gh3245, gh3321, gh3330 runners) fetch a `register_partner_live.sql` from production rather than from the repo. Several older overloads were dropped by `DROP FUNCTION IF EXISTS` in gh846, gh2154_p2 and gh2154_p5; whether any stale overload still exists in production was not checked. The issue's list names the function once, so one callable signature is the expectation, but a per-overload ACL read is owed (see "Still owed").
- Reads: `referral_agents` (email-exists check, recruiter lookup by `recruit_code` with `status = 'active'`), `rate_limit_config` through `check_rate_limit`, request headers. Writes: `INSERT INTO referral_agents` (the signup), plus rate-limit counter rows.
- In-body caller check: no identity check, because it is the public partner signup. It does have: a three-way rate limit (per-client key from a salted IP hash, a global ceiling, a separate service_role bucket); input validation (agent type list, name and email presence, email regex, 320-char cap); and `auth.role() = 'service_role'` branches so only the Meta webhook can set `p_is_test`, `p_meta_lead_id` and the `pending` no-agreement path. An anon caller's `p_is_test` and `p_meta_lead_id` are discarded.
- Anon safe: yes, as the signup RPC. Two observations, not new: it raises `partner_exists` for a registered email, which is an email-existence oracle for anon (rate limited); and it inserts an `active` partner with the agreement stamped, which is the intended anon path.
- Callers (logged-out): `ins-1/3/5.html`, `hi-1/4/5.html`, `re-1/3/5.html`, `partner-adjusters/influencers/inspectors/insurance/other/re.html`, `js/partner-registration.js`; also `supabase/functions/meta-leadgen-webhook` as service_role.

### resolve_partner_slug(text)
- Latest definition: `supabase/migrations_applied_manually/20261030141959_p18_resolve_partner_slug.sql:25` (plpgsql, STABLE, SECURITY DEFINER, `search_path TO 'public', 'pg_temp'`; grants at lines 92-93). Header says NOT APPLIED, but version `20261030141959` is in `migrations-reconciliation-baseline.json` (lines 279, 377), so it is applied. The draft `migrations_drafts/p18_resolve_partner_slug.sql` is identical except the header line.
- Reads: `referral_agents` (vanity_slug, unique_code, status), `referral_agent_slug_history`, `platform_settings` (attribution window), `p18_slug_is_reserved()`. Writes: none.
- In-body caller check: none needed. It validates the slug shape, refuses reserved names, and returns only the `unique_code` of an `active` partner (NULL for pending or suspended). The file states the return value is what visiting `/ref/<code>` already exposes.
- Anon safe: yes. Caller: `netlify/edge-functions/vanity-redirect.ts:41` with the publishable key. It can be used to confirm that a guessed slug exists; that is the redirect's whole purpose.
- Prod match: ledger-listed; body not re-read from prod.

### set_lead_role(uuid, text, text)
- Latest definition: `supabase/migrations/20260916132127_gh1994_router_leads_columns.sql:385` (plpgsql, SECURITY DEFINER, `search_path = public, pg_temp`; grants at 424-425). No later redefinition found.
- Reads: none besides the target row. Writes: `UPDATE public.leads SET role, partner_industry WHERE id = p_lead_id AND created_at > now() - interval '30 minutes' AND prefill_used_at IS NULL`.
- In-body caller check: no identity check; capability guard as in get_lead_prefill (lead uuid + 30 minutes + `prefill_used_at IS NULL`). It also validates `p_role` against `homeowner, contractor, referral_partner` (NULL raises) and `p_partner_industry` against a fixed list, so it cannot write arbitrary values.
- Anon safe: yes, as designed (the file says an anon client has no UPDATE policy on `leads`, so this RPC is the intended write path). The writable surface is two columns on a fresh lead the caller already holds the uuid of.
- Callers (logged-out): `js/oq-lead-core.js:203`, `js/router-discovery.js:772,1089`, `js/router-variant-d.js:373,422,584`, `js/router-variant-e.js:576,628`, `js/router-variant-f.js:567`, `start.html`.

### track_referral_click(text, text, text, text, text)
- Latest definition: `supabase/migrations/20260829221649_gh1302_track_referral_click_dedupe_and_is_test.sql:33` (plpgsql, SECURITY DEFINER, `search_path TO 'public', 'pg_temp'`). Earlier: baseline `:2736`, v95 `:37`.
- Reads: `referral_agents` (active agent by `unique_code`), `referrals` (10-second dedupe), `rate_limit_config` via `check_rate_limit`. Writes: `INSERT INTO referrals` (a `clicked` row with landing page and UTM fields truncated to 2048 or 256 characters), and the limiter counter.
- In-body caller check: none by identity; unknown or non-active codes return NULL; all errors are swallowed (`EXCEPTION WHEN OTHERS THEN RETURN NULL`).
- Anon safe: yes, as designed. Availability note (not a data exposure): the limiter is called with `auth.uid()`, which is NULL for every anon caller, so all anonymous clicks share one bucket; a flood could make real clicks return NULL and be uncounted. `is_test` is inherited from the agent, not the caller.
- Callers (logged-out): `ref.html:186`, `ref-re.html:799`, `ref-insurance.html:875`, `ref-inspector.html:899`; also `netlify/edge-functions/ref-redirect.ts`.

### update_lead_contact(uuid, text, text, text)
- Latest definition: `supabase/migrations/20260920161339_gh2042_update_lead_contact_optional_phone.sql:26` (plpgsql, SECURITY DEFINER, `search_path TO 'public', 'pg_temp'`; grants set in gh1994 `:524-525`, `CREATE OR REPLACE` keeps them). Ledger-aligned: the file records that its body was diffed against `schema_migrations.statements` for version `20260920161339`.
- Reads: none besides the target row. Writes: `UPDATE public.leads SET name, email, phone` under the same 30-minute and `prefill_used_at IS NULL` guard.
- In-body caller check: capability guard as above, plus validation: name required and at most 200 characters, email regex and at most 320 characters, optional phone must be a valid 10-digit NANP number.
- Anon safe: yes, as designed. Residual risk as for get_lead_prefill: whoever holds the lead uuid in the window can overwrite that lead's name, email and phone once.
- Callers (logged-out): `js/router-variant-d.js:483,493`, `js/router-variant-e.js:696,879,1011,1095`, `start.html:2279`.

## Least-privilege change (group a, in the companion migration)

`get_contractors_public` and `get_contractor_licenses_public` have no logged-out caller: every caller (bids.html, contractor-about.html, repair-intake.html, and the react-app `(homeowner)` bids and repair-intake hooks) runs after `Auth.requireAuth()` or inside the signed-in route group, so it uses the `authenticated` role. No Edge Function, Netlify edge function or RLS policy calls them (the service role is granted anyway). The migration revokes EXECUTE from PUBLIC and anon and grants authenticated and service_role. A logged-out `POST /rest/v1/rpc/get_contractors_public` then returns 42501 instead of the full directory (contact_name, license_number, city, about text, review links of every active or approved contractor). The 24-hour edge-log window read on 2026-12-02 showed no call of either function, so the log gives no counter-evidence but is too short to prove anything alone.

## Hardening notes for group (b) (not changed in this PR; each function stays anon-callable)

- register_partner: no length cap on first/last name, company, website, service_area, photo_url, referred_by_note or `p_metadata` (unbounded jsonb); a new row is `active` at once, and `get_referral_agents_public` then returns its name, company, photo_url, bio, website and service_area to every visitor. Suggested: cap lengths, constrain `website` and `photo_url` to https URLs (or hold photo/bio/website until reviewed), cap `p_metadata` size. `partner_exists` is an email-existence oracle (rate limited per client and globally). The attestation IP still uses the spoofable first X-Forwarded-For hop (known; needs LEGAL-READ).
- track_referral_click: every anonymous caller shares the NULL-caller bucket of `check_rate_limit`, so a flood can starve real clicks (availability only). A valid public code is enough to inflate an agent's click rows at the limiter's rate. Suggested: key by the same salted client hash that register_partner uses.
- get_lead_prefill, set_lead_role, update_lead_contact: safe only while the lead uuid stays secret; the 30-minute and `prefill_used_at IS NULL` window is the only other guard. Suggested: keep the lead id out of URLs and third-party requests (the gh2060 ledger tracks this), and consider `role IS NULL` as an extra guard on set_lead_role if the funnel never changes a role.
- get_referral_agents_public: world-readable list of all active partners (names, company, photo, bio, website, service area, both codes). Intended by design; the exposure grows with register_partner's missing length and URL checks above.
- is_admin_email, resolve_partner_slug: no concern found; both must stay anon-callable (RLS policies on claims, payout_approvals, platform_fee_config and hover_orders apply to PUBLIC and evaluate is_admin_email as anon).

## Still owed for the issue's closes-on

1. The `supabase_admin` default row (closes-on query returns 1 today). The migration role postgres is not a superuser and not a member of supabase_admin (read 2026-12-02), so `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin ...` is refused (reproduced in `supabase/tests/gh3895_contractor_directory_acl_proof.sh`; a recorded production refusal is still owed). The statement was removed from this PR because a refusal inside the migration transaction would roll the REVOKEs back, and on its own it is cosmetic (anon still inherits PUBLIC). `supabase/migrations_drafts/gh3256b_default_privs_no_anon_execute.sql` already records, from a throwaway-Postgres proof, that the migration role `postgres` gets 42501 for this statement because it is neither a superuser nor a member of `supabase_admin`.
2. If refused: a CI gate for new functions (plan B; see the draft header). No gate for new functions exists today.
3. Done in revision 2: register_partner has one overload in production and its live body was read; the UNVERIFIED flag is settled for the overload question.
4. Recommended follow-up, deliberately not in the draft: the same `supabase_admin` default grants `arwdDxtm` on new tables and `rwU` on new sequences to anon.
