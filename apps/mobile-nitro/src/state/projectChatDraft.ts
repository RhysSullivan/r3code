import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Atom from "effect/reactivity/Atom";

/**
 * The chat being written on the open project page, where the composer and the model picker look for
 * its folder and the model it starts on. It has no thread and is not the new thread's draft.
 */
export const projectChatDraftAtom = Atom.make<{
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly modelSelection: ModelSelection | null;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("nitro:project-chat-draft"));
