import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { msg, type Msg } from "gt-i18n";

import { buildPairingUrl } from "./pairingLinks.ts";

const Target = Schema.Struct({ id: EnvironmentId, label: Schema.String, url: Schema.String });
const Manifest = Schema.Struct({
  mac: Schema.String,
  /** A server that answers instead of the Mac. Then nobody compares a code there. */
  pairing: Schema.optionalKey(Schema.String),
  environments: Schema.Array(Target),
});
const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest));
const decodeResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      challenge: Schema.String,
      pairings: Schema.Array(Schema.Struct({ id: EnvironmentId, credential: Schema.String })),
    }),
  ),
);

export function personalPairingConfig(value: unknown) {
  const result = decodeManifest(value);
  if (result._tag === "None") return null;
  const { mac, pairing, environments } = result.value;
  const octets = mac.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.join(".") !== mac ||
    octets[0] !== 100 ||
    octets[1]! < 64 ||
    octets[1]! > 127 ||
    !octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ||
    (pairing !== undefined &&
      !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:[0-9]+\/pair$/.test(pairing)) ||
    environments.length === 0 ||
    new Set(environments.map((env) => env.id)).size !== environments.length ||
    environments.some(
      (env) => !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(:[0-9]+)?$/.test(env.url),
    )
  )
    return null;
  return {
    endpoint: pairing ?? `http://${mac}:47373/pair`,
    /** Someone compares the code on the Mac with the one the app shows. */
    approvedOnMac: pairing === undefined,
    environments,
  };
}

export type PersonalPairingConfig = NonNullable<ReturnType<typeof personalPairingConfig>>;
export type PersonalTarget = typeof Target.Type;

/** `failed` lists the machines that did not connect, none once all did. */
export type PersonalPairingResult =
  | { readonly failed: ReadonlyArray<PersonalTarget> }
  | { readonly problem: "refused" | "unreachable" | "unusable-answer" };

/** What to tell the user, or null once every machine is connected. */
export function personalPairingError(
  config: Pick<PersonalPairingConfig, "approvedOnMac">,
  result: PersonalPairingResult,
): string | Msg | null {
  if ("failed" in result) {
    if (result.failed.length === 0) return null;
    const machines = result.failed.map((machine) => machine.label).join(", ");
    return config.approvedOnMac
      ? msg`Couldn’t pair ${{ machines }}. Reopen Pair iPhone to retry.`
      : msg`Couldn’t connect ${{ machines }}. Tap Connect all to try again.`;
  }
  if (config.approvedOnMac) {
    return msg("Open Pair iPhone on your Mac and check Tailscale on both devices. Then try again.");
  }
  switch (result.problem) {
    case "refused":
      return msg(
        "This phone may not connect right now. Open the install page in Safari and tap Connect again.",
      );
    case "unreachable":
      return msg("Turn on Tailscale and try again.");
    case "unusable-answer":
      return msg("The server's answer made no sense to the app. Try again.");
  }
}

// Only the build manifest can name a destination. Each pairing is bound to that machine
// again by the ordinary onboarding flow before it exchanges the one-time code.
export async function pairPersonalTargets(
  requested: ReadonlyArray<PersonalTarget>,
  challenge: string,
  body: string,
  pair: (url: string, expectedId: EnvironmentId) => Promise<{ readonly ok: boolean }>,
  signal: AbortSignal,
) {
  const response = decodeResponse(body);
  if (response._tag === "None" || response.value.challenge !== challenge) return null;
  const { pairings } = response.value;
  if (
    new Set(pairings.map((entry) => entry.id)).size !== pairings.length ||
    pairings.some((entry) => !entry.credential || !requested.some((env) => env.id === entry.id))
  )
    return null;
  const failed: Array<PersonalTarget> = [];
  for (const target of requested) {
    if (signal.aborted) return null;
    const entry = pairings.find((item) => item.id === target.id);
    if (!entry || !(await pair(buildPairingUrl(target.url, entry.credential), target.id)).ok) {
      failed.push(target);
    }
  }
  return failed;
}

export async function requestPersonalPairing(
  endpoint: string,
  missing: ReadonlyArray<PersonalTarget>,
  challenge: string,
  pair: Parameters<typeof pairPersonalTargets>[3],
  request: AbortController,
): Promise<PersonalPairingResult> {
  // oxlint-disable-next-line effecttsgo/global-timers -- aborts the request below, whose signal the caller holds.
  const timeout = setTimeout(() => request.abort(), 60_000);
  let body: string;
  try {
    // oxlint-disable-next-line effecttsgo/global-fetch -- both apps bring the fetch that reads `response.url`, which this check needs.
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challenge, ids: missing.map((env) => env.id) }),
      credentials: "omit",
      redirect: "error",
      signal: request.signal,
    });
    if (response.redirected || response.url !== endpoint) return { problem: "unusable-answer" };
    if (response.status === 403) return { problem: "refused" };
    if (!response.ok) return { problem: "unusable-answer" };
    body = await response.text();
  } catch {
    return { problem: "unreachable" };
  } finally {
    clearTimeout(timeout);
  }
  try {
    const failed = await pairPersonalTargets(missing, challenge, body, pair, request.signal);
    if (failed !== null) return { failed };
  } catch {
    // Nothing of the reason goes further, because it may carry a code.
  }
  return { problem: "unusable-answer" };
}
