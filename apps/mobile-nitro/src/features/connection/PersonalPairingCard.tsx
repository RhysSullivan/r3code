import { useAtomValue } from "@effect/atom-react";
import { hasSavedBearerRoute } from "@t3tools/client-runtime/connection";
import {
  personalPairingError,
  type PersonalTarget,
  requestPersonalPairing,
} from "@t3tools/client-runtime/personal-pairing";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { connectExpectedPairingUrl, environmentCatalog } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { personalPairing } from "./personalPairing.ts";

/** Whether the machine of this one-time code is the expected one, and is saved now. */
async function pairMachine(pairingUrl: string, expectedEnvironmentId: EnvironmentId) {
  const result = await runAtomCommand(
    appAtomRegistry,
    connectExpectedPairingUrl,
    { pairingUrl, expectedEnvironmentId },
    // The address in it carries the code, so nothing of a failure goes into a report.
    { reportFailure: false, reportDefect: false },
  );
  return { ok: result._tag === "Success" };
}

/** apps/mobile's PersonalPairingCard: connects every machine that this build knows with one tap. */
export function PersonalPairingCard(props: { readonly onComplete: () => void }) {
  const theme = useTheme();
  const m = useMessages();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The machines of the last try stay listed, so that it says what worked and what didn't.
  const [tried, setTried] = useState<ReadonlyArray<PersonalTarget>>([]);
  const pending = useRef<AbortController | null>(null);
  // Leaving the page cancels the request and any remaining pairings.
  useEffect(() => () => pending.current?.abort(), []);
  if (!personalPairing) return null;
  const config = personalPairing;
  const connected = (machine: PersonalTarget) => {
    const entry = catalog.entries.get(machine.id);
    return entry !== undefined && hasSavedBearerRoute(entry);
  };
  const missing = config.environments.filter((machine) => !connected(machine));
  if (missing.length === 0 && code === null) return null;

  const start = async () => {
    if (pending.current || missing.length === 0) return;
    const request = new AbortController();
    pending.current = request;
    const challenge = randomUUID().slice(0, 8).toUpperCase();
    setCode(challenge);
    setError(null);
    setTried(missing);
    const result = await requestPersonalPairing(
      config.endpoint,
      missing,
      challenge,
      pairMachine,
      request,
    );
    pending.current = null;
    setCode(null);
    const problem = personalPairingError(config, result);
    if (problem !== null) setError(mNow(problem));
    else if (!request.signal.aborted) props.onComplete();
  };

  return (
    <View
      layout={{ gap: 12, padding: 16 }}
      style={{ background: theme.groupedCard, cornerRadius: 26 }}
    >
      <View layout={{ gap: 6 }}>
        {(tried.length === 0 ? missing : tried).map((machine) => (
          <View
            key={machine.id}
            layout={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 24 }}
          >
            <Text
              fontSize={16}
              fontWeight="bold"
              color={theme.foreground}
              numberOfLines={0}
              layout={{ flexShrink: 1 }}
            >
              {machine.label}
            </Text>
            {connected(machine) ? (
              <>
                <Icon name="checkmark.circle.fill" size={16} color={theme.online} />
                <Text fontSize={14} color={theme.secondary}>
                  {m(msg("Connected"))}
                </Text>
              </>
            ) : error === null || tried.length === 0 ? null : (
              <Text fontSize={14} color={theme.danger}>
                {m(msg("Not connected"))}
              </Text>
            )}
          </View>
        ))}
      </View>
      {!config.approvedOnMac ? null : (
        <Text fontSize={14} lineHeight={20} color={theme.secondary} numberOfLines={0}>
          {code === null
            ? m(msg("Open Pair iPhone on your Mac. Keep Tailscale on both devices."))
            : m(msg("Approve only if your Mac shows the same code."))}
        </Text>
      )}
      {!config.approvedOnMac || code === null ? null : (
        <Text fontSize={24} fontWeight="bold" color={theme.foreground} textAlign="center">
          {code}
        </Text>
      )}
      {error === null ? null : (
        <Text fontSize={14} lineHeight={20} color={theme.danger} numberOfLines={0}>
          {error}
        </Text>
      )}
      <Button
        fullWidth
        tone="primary"
        label={
          code === null
            ? m(msg("Connect all"))
            : m(msg({ context: "connection status" })`Connecting`)
        }
        disabled={code !== null}
        onPress={() => void start()}
      />
    </View>
  );
}
