import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { editDraft, type ScheduledTaskDraft } from "@t3tools/client-runtime/scheduled-task-draft";
import { rebaseMobileScheduledTaskDraft } from "@t3tools/client-runtime/scheduled-task-draft-rebase";
import { withImplicitFastModeDefault } from "@t3tools/shared/model";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";

export type ScheduledTaskEditorSession = {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly draft: ScheduledTaskDraft;
  /** Per field, what the server last sent while the draft still matched it. */
  readonly base: ScheduledTaskDraft;
  /** Fields of `draft` that stay the user's even where they equal `base` again. */
  readonly kept?: ReadonlySet<PropertyKey> | undefined;
};

export const scheduledTaskEditorAtom = Atom.make<ScheduledTaskEditorSession | null>(null).pipe(
  Atom.keepAlive,
);

export function setScheduledTaskEditorSession(session: ScheduledTaskEditorSession | null): void {
  appAtomRegistry.set(scheduledTaskEditorAtom, session);
}

export function updateScheduledTaskEditorDraft(
  update: (current: ScheduledTaskDraft) => ScheduledTaskDraft,
): void {
  const session = appAtomRegistry.get(scheduledTaskEditorAtom);
  if (session === null) return;
  appAtomRegistry.set(scheduledTaskEditorAtom, {
    ...session,
    draft: update(session.draft),
  });
}

export function readScheduledTaskEditorSession(): ScheduledTaskEditorSession | null {
  return appAtomRegistry.get(scheduledTaskEditorAtom);
}

/** Spells out the Fast off the picker shows, or a provider such as Cursor applies its own default. */
export function withImplicitFastModeSelection(
  selection: ModelSelection,
  providers: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "capabilities">>;
  }>,
): ModelSelection {
  const capabilities = providers
    .find((provider) => provider.instanceId === selection.instanceId)
    ?.models.find((model) => model.slug === selection.model)?.capabilities;
  const options = capabilities
    ? withImplicitFastModeDefault(capabilities, selection.options)
    : selection.options;
  return options === selection.options ? selection : { ...selection, options };
}

export function resolveWorktreeBranchLabel(
  input: {
    readonly branchName: string | null;
    readonly startFromOrigin: boolean;
  },
  resolve: MessageResolver,
): string {
  const branch = input.branchName?.trim() ?? "";
  if (!branch) return resolve(msg("Loading…"));
  return input.startFromOrigin ? resolve(msg`${{ branch }} · from origin`) : branch;
}

/** Takes a live update of the task being edited: what the user changed stays, the rest follows. */
export function rebaseScheduledTaskEditorSession(
  session: ScheduledTaskEditorSession,
  task: ScheduledTask,
): ScheduledTaskEditorSession {
  return { ...session, ...rebaseMobileScheduledTaskDraft(session, editDraft(task)) };
}
