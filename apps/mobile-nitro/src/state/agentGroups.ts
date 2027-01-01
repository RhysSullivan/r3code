import { createAgentGroupAtoms } from "@t3tools/client-runtime/state/agent-groups";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { environmentPresentations, environmentShell } from "./environments.ts";
import { environmentThreadShells } from "./threads.ts";

/** The chats agents have with each other, and what they wrote to the user there. */
export const {
  agentGroupEnvironmentIdsAtom,
  mentionedGroupsAtom,
  agentGroupAtom,
  agentGroupFeedAtoms,
  groupMentionPageAtom,
  changeGroupMention,
} = createAgentGroupAtoms({
  runtime: connectionAtomRuntime,
  serverConfigsAtom: environmentPresentations.serverConfigsAtom,
  shellStateAtom: environmentShell.stateValueAtom,
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
});
