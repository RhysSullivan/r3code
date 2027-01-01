import { createProjectChatStarter } from "@t3tools/client-runtime/state/project-chat";

import type { DraftComposerAttachment } from "../../lib/composerImages";
import { appAtomRegistry } from "../../state/atom-registry";
import { projectEnvironment } from "../../state/projects";
import { environmentServerConfigsAtom } from "../../state/server";
import { environmentSession } from "../../state/session";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { vcsEnvironment } from "../../state/vcs";

export type { NewChatFailure } from "@t3tools/client-runtime/state/project-chat";

export const startNewChat = createProjectChatStarter<DraftComposerAttachment>({
  registry: appAtomRegistry,
  projectEnvironment,
  vcsEnvironment,
  serverConfigsAtom: environmentServerConfigsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  enqueue: enqueueThreadOutboxMessage,
});
