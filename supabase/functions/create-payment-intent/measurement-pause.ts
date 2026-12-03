// gh-3911 ("3858 pause"): the homeowner $22.63 measurement PaymentIntent is refused while the P23 measurement-charge flag is off.
// Owner answer relayed by the CEO in issue #3929 comment 7354904969: pause the static $22.63 page (hide the card plus the server refusal).
//
// The switch is the P23 flag, the same env var the stripe-webhook reconcile (#3870) and hand-off use: ON only when
// MEASUREMENT_CHARGE_ENABLED is exactly "true", anything else (unset, "TRUE", "1", "") is paused. P23's deliberate switch-on lifts
// this refusal with no code change. Kept in its own file because index.ts starts a server at import time.
//
// Scope: PaymentIntent creation only. create-measurement-order (the order step after a charge) is NOT refused here, so a homeowner who
// already paid is never stranded. The refusal carries a code and no customer wording (the paused wording waits on #3865).
export const MEASUREMENT_CHARGE_FLAG_ENV = "MEASUREMENT_CHARGE_ENABLED";
export const MEASUREMENT_PAUSED_CODE = "MEASUREMENT_CHARGE_PAUSED";
export const MEASUREMENT_PAUSED_STATUS = 503;

/** True (paused) unless the env var is exactly "true". */
export function measurementChargePaused(getEnv: (k: string) => string | undefined): boolean {
  return getEnv(MEASUREMENT_CHARGE_FLAG_ENV) !== "true";
}

export function measurementPausedResponseBody(): { error: string; code: string } {
  return { error: "measurement_charge_paused", code: MEASUREMENT_PAUSED_CODE };
}
