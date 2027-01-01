import {
  clampManagedRuntimeMode,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import { usesChatGptSharing } from "@t3tools/shared/usageLimits";
import { mSource, msg, type M, type Msg } from "gt-i18n";

import { managedRuntimeModeDenial } from "./contractLabels.ts";

/** A thread whose mode is above its environment's ceiling, where the server refuses every turn. */
export function managedRuntimeModeNotice(
  input: {
    readonly policy: ManagedPolicySummary | undefined;
    readonly runtimeMode: RuntimeMode;
    /** The modes its provider can run. */
    readonly choices: ReadonlyArray<{ readonly mode: RuntimeMode; readonly label: string | Msg }>;
  },
  resolve: M = mSource,
): {
  readonly text: string;
  readonly fix: { readonly mode: RuntimeMode; readonly label: string } | null;
} | null {
  const denial = managedRuntimeModeDenial(input.policy, input.runtimeMode, resolve);
  if (denial === undefined) return null;
  const mode = clampManagedRuntimeMode(
    input.policy,
    input.runtimeMode,
    input.choices.map((choice) => choice.mode),
  );
  const choice = input.choices.find((candidate) => candidate.mode === mode);
  return {
    text: resolve(msg`${{ denial }} Switch this thread's mode to continue.`),
    fix:
      choice === undefined
        ? null
        : {
            mode: choice.mode,
            label: resolve(msg`Switch to ${{ mode: resolve(choice.label) }}`),
          },
  };
}

/** What a Codex account that runs on the user's ChatGPT plan says about itself, else null. */
export function chatGptSharingNotice(provider: ServerProvider | null, resolve: M = mSource) {
  if (!usesChatGptSharing(provider)) return null;
  return {
    label: resolve(msg("Using ChatGPT plan")),
    accessibilityLabel: resolve(msg("ChatGPT token sharing is active")),
    manageLabel: resolve(msg("Manage usage")),
    title: resolve(msg("ChatGPT sharing is on")),
    detail: [
      provider?.auth.email,
      resolve(
        msg(
          "Eligible usage uses your ChatGPT plan. Credit settings and limits are managed in ChatGPT.",
        ),
      ),
      resolve(
        msg(
          "Fast and Ultrafast are unavailable with this ChatGPT connection. Use an existing Codex CLI login for speed options your account supports.",
        ),
      ),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
