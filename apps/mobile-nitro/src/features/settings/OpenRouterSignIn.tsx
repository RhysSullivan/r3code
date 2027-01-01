import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  finishOpenRouterSignIn,
  getOpenRouterSignInStatus,
  startOpenRouterSignIn,
} from "@t3tools/client-runtime/voice-input";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { runSpeech } from "../../state/voice.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ActionRow, FieldRow } from "./controls.tsx";

type Phase =
  | { readonly kind: "idle" }
  | { readonly kind: "starting" }
  | { readonly kind: "waiting"; readonly state: string }
  | { readonly kind: "code"; readonly state: string };

/**
 * apps/mobile's OpenRouterSignIn, which creates a key for the environment. OpenRouter returns to
 * the environment when it can; otherwise it shows a code to paste here.
 */
export function OpenRouterSignIn(props: {
  readonly prepared: PreparedConnection;
  readonly disabled: boolean;
  readonly onSignedIn: () => void;
}) {
  const { prepared, onSignedIn } = props;
  const m = useMessages();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);

  const start = async () => {
    setError(undefined);
    setPhase({ kind: "starting" });
    const signIn = await runSpeech(startOpenRouterSignIn(prepared)).catch(() => null);
    const opened =
      signIn !== null &&
      signIn.authorizationUrl.startsWith("https://") &&
      (await t3Platform()
        .openURL(signIn.authorizationUrl)
        .catch(() => false));
    if (!signIn || !opened) {
      setError(m(msg("Couldn’t start signing in with OpenRouter. Try again.")));
      setPhase({ kind: "idle" });
      return;
    }
    setPhase({ kind: signIn.pasteCode ? "code" : "waiting", state: signIn.state });
  };

  const waitingFor = phase.kind === "waiting" ? phase.state : null;
  // OpenRouter finishes in the browser; returning to the app is when the sign-in may have finished.
  useEffect(() => {
    if (waitingFor === null) return;
    // Asks about this sign-in, not whether a key exists, so replacing a saved key works too.
    return onAppStateChange((appState) => {
      if (appState !== "active") return;
      void runSpeech(getOpenRouterSignInStatus(prepared, waitingFor)).then(
        ({ status }) => {
          if (status === "signed-in") return onSignedIn();
          if (status === "pending") return;
          setError(
            status === "rejected"
              ? m(msg("OpenRouter didn’t accept this sign-in. Sign in again."))
              : status === "unavailable"
                ? m(msg("Couldn’t reach OpenRouter. Try again."))
                : m(msg("This OpenRouter sign-in expired. Sign in again.")),
          );
          setPhase({ kind: "idle" });
        },
        () => {
          // Checked again the next time the app comes back.
        },
      );
    });
  }, [waitingFor, prepared, onSignedIn, m]);

  const finish = async (state: string) => {
    setError(undefined);
    try {
      await runSpeech(finishOpenRouterSignIn(prepared, state, code.trim()));
      onSignedIn();
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : m(msg("OpenRouter didn’t accept this code. Sign in again.")),
      );
    }
  };

  const footer =
    phase.kind === "waiting"
      ? m(msg("Finish signing in on OpenRouter, then come back here."))
      : m(msg("or paste an API key"));
  return (
    <GroupedSection problem={error} footer={footer}>
      {phase.kind === "code" ? (
        <FieldRow
          key="code"
          placeholder={m(msg("Code from OpenRouter"))}
          defaultValue=""
          verbatim
          autoFocus
          onChange={setCode}
        />
      ) : null}
      {phase.kind === "code" ? (
        <ActionRow
          key="finish"
          icon="checkmark.circle"
          title={m(msg("Finish"))}
          disabled={!code.trim()}
          onPress={() => void finish(phase.state)}
        />
      ) : (
        <ActionRow
          key="start"
          icon="arrow.up.right.square"
          title={
            phase.kind === "waiting" ? m(msg("Sign in again")) : m(msg("Sign in with OpenRouter"))
          }
          disabled={props.disabled || phase.kind === "starting"}
          onPress={() => void start()}
        />
      )}
    </GroupedSection>
  );
}
