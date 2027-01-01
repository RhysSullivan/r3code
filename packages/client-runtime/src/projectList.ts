import { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";

/** The list of a project the user keeps beside the chats, as the phone saves it. */
export const ProjectListPreference = Schema.Struct({
  isOpen: Schema.Boolean,
  /** The project chat whose list the user works through. */
  host: Schema.optional(ScopedThreadRef),
  /** The chat of another thread or project it last led to. */
  thread: Schema.optional(ScopedThreadRef),
});
export type ProjectListPreference = typeof ProjectListPreference.Type;

export const CLOSED_PROJECT_LIST: ProjectListPreference = { isOpen: false };

export const isSameThread = (left: ScopedThreadRef | undefined, right: ScopedThreadRef | null) =>
  left !== undefined &&
  left.environmentId === right?.environmentId &&
  left.threadId === right.threadId;

/** Whether the list is open beside this chat: the one it was opened in, or the one it led to. */
export const isProjectListBeside = (
  { isOpen, host, thread }: ProjectListPreference,
  chat: ScopedThreadRef | null,
): boolean =>
  isOpen && host !== undefined && (isSameThread(host, chat) || isSameThread(thread, chat));

/** The project chat whose list belongs beside this chat. */
export const projectListOf = (
  { host, thread }: ProjectListPreference,
  chat: ScopedThreadRef | null,
  isMainChat: boolean,
): ScopedThreadRef | null =>
  host !== undefined && isSameThread(thread, chat) ? host : isMainChat ? chat : null;
