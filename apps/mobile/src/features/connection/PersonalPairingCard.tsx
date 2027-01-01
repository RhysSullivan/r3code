import Constants from "expo-constants";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { uuidv4 } from "../../lib/uuid";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  personalPairingConfig,
  personalPairingError,
  requestPersonalPairing,
} from "@t3tools/client-runtime/personal-pairing";

export const personalPairing = personalPairingConfig(Constants.expoConfig?.extra?.personalPairing);

export function PersonalPairingCard(props: { readonly onComplete: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const { connectedEnvironments, onConnectPress } = useRemoteConnections();
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaving the sheet cancels the Mac request and any remaining pairings
  useEffect(() => () => pending.current?.abort(), []);
  if (!personalPairing) return null;
  const { environments, endpoint, approvedOnMac } = personalPairing;
  const missing = environments.filter(
    (target) =>
      !connectedEnvironments.some((env) => env.environmentId === target.id && !env.isRelayManaged),
  );
  if (missing.length === 0 && !code) return null;
  const names = missing.map((item) => item.label).join(", ");
  const start = async () => {
    if (pending.current || !missing.length) return;
    const request = new AbortController();
    pending.current = request;
    const challenge = uuidv4().slice(0, 8).toUpperCase();
    setCode(challenge);
    setError(null);
    const result = await requestPersonalPairing(
      endpoint,
      missing,
      challenge,
      onConnectPress,
      request,
    );
    pending.current = null;
    setCode(null);
    const problem = personalPairingError(personalPairing, result);
    if (problem !== null) setError(m(problem));
    else if (!request.signal.aborted) props.onComplete();
  };
  return (
    <View className="gap-3 rounded-[26px] bg-grouped-card p-4">
      <Text className="text-base font-t3-bold text-foreground">{names}</Text>
      {!approvedOnMac ? null : code ? (
        <View accessibilityLiveRegion="polite" className="gap-2">
          <Text className="text-sm text-foreground-muted">
            <T>Approve only if your Mac shows the same code.</T>
          </Text>
          <Text className="text-center text-2xl font-t3-bold text-foreground">{code}</Text>
        </View>
      ) : (
        <Text className="text-sm text-foreground-muted">
          <T>Open Pair iPhone on your Mac. Keep Tailscale on both devices.</T>
        </Text>
      )}
      {error ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}
      <Button
        fullWidth
        tone="primary"
        label={gt`Connect all`}
        onPress={() => void start()}
        loading={code !== null}
      />
    </View>
  );
}
