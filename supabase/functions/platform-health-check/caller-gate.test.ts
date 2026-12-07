// gh-3586 -- caller gate for platform-health-check: accepts the project's CURRENT secret key
// (SUPABASE_SECRET_KEYS.default, the sb_secret_ key) as well as the runtime SUPABASE_SERVICE_ROLE_KEY,
// and refuses every other caller exactly as before. Legacy JWT keys are disabled at the gateway
// (2026-08-06), so this is how a by-hand call (the #3586 planted-case proof) can reach the function.
//
// Drives the REAL exported handler with injected env, a fake supabase client and a counting fetch stub.
// NEGATIVE CONTROL (output is in the PR body): on origin/main's index.ts the gate is
// `authHeader !== "Bearer " + SUPABASE_SERVICE_ROLE_KEY`, so the "current secret key" test FAILS there
// (401), while the anon / publishable / user-JWT / wrong-bearer refusals PASS on both.
import { assert, assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import {
  ANON_JWT,
  BAD_BEARERS,
  BASE_ENV,
  type Env,
  fakeSupabase,
  PUBLISHABLE,
  req,
  SECRET_DEFAULT,
  SERVICE_KEY,
  USER_JWT,
  withFetchStub,
} from "../_shared/caller-gate-test-kit.ts";
import { handler } from "./index.ts";

const URL_ = "https://x.supabase.co/functions/v1/platform-health-check";
// The two bodies a caller sends: cron's empty object, and the #3586 proof's flagged run.
const BODIES: unknown[] = [{}, { fee_gap_include_test: true }];
// Stand-in for the disabled legacy service-role JWT: a third value, present in neither env var.
const LEGACY_KEY = "fixture-legacy-header.fixture-legacy-payload.fixture-legacy-signature";

async function run(r: Request, env: Env = BASE_ENV) {
  const sb = fakeSupabase({});
  const { result, fetchCalls } = await withFetchStub(() => handler(r, (n) => env[n], sb.make));
  return { res: result, fetchCalls, clientCalls: sb.calls };
}

// Past the gate the handler builds the client and runs the whole health check (real probes, 5 s
// retries). For ACCEPTED callers we only need to know the gate let them through, so the injected
// client factory records the call and throws a sentinel that stops the handler right there.
const PAST_GATE = "past-the-gate-sentinel";
async function passesGate(r: Request, env: Env = BASE_ENV): Promise<boolean> {
  let built = false;
  // deno-lint-ignore no-explicit-any
  const make = ((..._a: unknown[]) => { built = true; throw new Error(PAST_GATE); }) as any;
  const { result } = await withFetchStub(async () => {
    try { return await handler(r, (n) => env[n], make); } catch (e) { return e instanceof Error && e.message === PAST_GATE ? null : Promise.reject(e); }
  });
  if (result === null) return built;           // sentinel thrown: gate passed
  return result.status !== 401 && built;       // a Response came back: must not be the 401
}

Deno.test("refused callers (anon, publishable, user JWT, legacy key, near-misses) -> 401, zero I/O", async () => {
  const bearers: [string, string | null][] = [
    ...BAD_BEARERS,
    ["user JWT", `Bearer ${USER_JWT}`],
    ["disabled legacy service-role key (not the runtime key)", `Bearer ${LEGACY_KEY}`],
    ["secret key sent only as apikey header (no Authorization)", null],
  ];
  for (const body of BODIES) {
    for (const [label, auth] of bearers) {
      const r = await run(req(URL_, body, auth));
      assertEquals(r.res.status, 401, `${label} ${JSON.stringify(body)}`);
      assertEquals(r.fetchCalls.length, 0, `no fetch for ${label}`);
      assertEquals(r.clientCalls.length, 0, `no client for ${label}`);
      assertEquals(await r.res.json(), { error: "Unauthorized" });
    }
  }
  // the apikey header alone never authorizes
  const viaApikey = new Request(URL_, { method: "POST", headers: { apikey: SECRET_DEFAULT, "Content-Type": "application/json" }, body: "{}" });
  assertEquals((await run(viaApikey)).res.status, 401);
  // anon / publishable explicitly, in the shapes the platform issues
  for (const k of [ANON_JWT, PUBLISHABLE]) assertEquals((await run(req(URL_, {}, `Bearer ${k}`))).res.status, 401);
});

Deno.test("fail-closed: empty/unset keys authorize nobody, even an empty bearer", async () => {
  const envs: Env[] = [
    { ...BASE_ENV, SUPABASE_SERVICE_ROLE_KEY: "", SUPABASE_SECRET_KEYS: "" },
    { ...BASE_ENV, SUPABASE_SERVICE_ROLE_KEY: undefined, SUPABASE_SECRET_KEYS: undefined },
    { ...BASE_ENV, SUPABASE_SECRET_KEYS: JSON.stringify({ default: "" }), SUPABASE_SERVICE_ROLE_KEY: "" },
  ];
  for (const env of envs) {
    for (const h of ["Bearer ", "Bearer", "Bearer undefined", "Bearer null", null]) {
      const r = await run(req(URL_, {}, h), env);
      assert(r.res.status === 401 || r.res.status === 500, `${JSON.stringify(h)} -> ${r.res.status}`);
      assertEquals(r.clientCalls.length, 0);
      assertEquals(r.fetchCalls.length, 0);
    }
  }
});

Deno.test("the project's CURRENT secret key (SUPABASE_SECRET_KEYS.default) is accepted, as is the runtime service key", async () => {
  // Runtime env where SUPABASE_SERVICE_ROLE_KEY is NOT the current secret key (the case the #3586 proof hits).
  const env: Env = { ...BASE_ENV, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET_DEFAULT }) };
  for (const key of [SECRET_DEFAULT, SERVICE_KEY]) {
    for (const body of BODIES) {
      assert(await passesGate(req(URL_, body, `Bearer ${key}`), env), `key accepted for ${JSON.stringify(body)}`);
    }
  }
  // lower-case scheme, as pg_net / other clients may send
  assert(await passesGate(req(URL_, {}, `bearer ${SECRET_DEFAULT}`), env));
  // the key that is accepted never lets a refused class through in the same env
  for (const bad of [ANON_JWT, PUBLISHABLE, USER_JWT, LEGACY_KEY]) assert(!(await passesGate(req(URL_, {}, `Bearer ${bad}`), env)), bad);
  // legacy-only env (SUPABASE_SECRET_KEYS unset): the runtime key still passes, the secret default does not
  const legacy = { ...BASE_ENV, SUPABASE_SECRET_KEYS: undefined };
  assert(await passesGate(req(URL_, {}, `Bearer ${SERVICE_KEY}`), legacy));
  assertEquals((await run(req(URL_, {}, `Bearer ${SECRET_DEFAULT}`), legacy)).res.status, 401);
});

Deno.test("OPTIONS preflight stays ungated and does no I/O", async () => {
  const o = await run(new Request(URL_, { method: "OPTIONS" }));
  assert(o.res.status === 200 || o.res.status === 204);
  assertEquals(o.clientCalls.length, 0);
  assertEquals(o.fetchCalls.length, 0);
});

// Structural pin: the gate runs before the client is built and before any `.from(` / `.rpc(` in the handler,
// and the old exact-string comparison is gone.
Deno.test("index.ts wiring: serviceGate precedes makeClient(...) and every .from(/.rpc( in handler", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const lines = src.split("\n");
  const live = (l: string) => !l.trim().startsWith("//");
  const at = (needle: string) => lines.findIndex((l) => live(l) && l.includes(needle));
  const handlerAt = at("export async function handler(");
  const gateAt = at("serviceGate(req, getEnv, corsHeaders)");
  const clientAt = at("makeClient(supabaseUrl,");
  const firstIo = lines.findIndex((l, i) => i > handlerAt && live(l) && (l.includes(".from(") || l.includes(".rpc(")));
  assert(handlerAt > 0 && gateAt > handlerAt, "gate inside handler");
  assert(clientAt > gateAt && (firstIo === -1 || firstIo > gateAt), "gate before client and DB");
  assert(!src.includes("authHeader !== `Bearer"), "old string comparison removed");
  assert(src.includes("if (import.meta.main)"), "serve() guarded by import.meta.main");
});

// One source of truth: this copy of caller-gate.ts must stay byte-identical to process-bid-expirations'.
Deno.test("caller-gate.ts is byte-identical to process-bid-expirations/caller-gate.ts", async () => {
  const mine = await Deno.readTextFile(new URL("./caller-gate.ts", import.meta.url));
  const ref = await Deno.readTextFile(new URL("../process-bid-expirations/caller-gate.ts", import.meta.url));
  assertEquals(mine, ref);
});
