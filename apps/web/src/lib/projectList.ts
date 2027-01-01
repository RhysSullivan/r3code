import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

/** The project's list the user works through, while it leads from chat to chat. */
interface ProjectListState {
  /** The chat of the project whose list it is, and the other project's chat it is shown in now. */
  readonly followed: { readonly host: ScopedThreadRef; readonly threadKey: string } | null;
  /** The entry each list last led to, by its project's chat. */
  readonly opened: Readonly<Record<string, string>>;
}

const useProjectListStore = create<ProjectListState>(() => ({ followed: null, opened: {} }));

/** The list that came along into this chat, if any. */
export const useFollowedProjectList = (threadKey: string) =>
  useProjectListStore(({ followed }) => (followed?.threadKey === threadKey ? followed.host : null));

export const useOpenedListItem = (host: ScopedThreadRef) =>
  useProjectListStore(({ opened }) => opened[scopedThreadKey(host)]);

export const followProjectList = (host: ScopedThreadRef, chat: ScopedThreadRef) =>
  useProjectListStore.setState({ followed: { host, threadKey: scopedThreadKey(chat) } });

/** For when the user leaves the chat some other way: it shows its own list again. */
export const leaveProjectList = (threadKey: string) =>
  useProjectListStore.setState(({ followed }) =>
    followed?.threadKey === threadKey ? { followed: null } : {},
  );

export const markOpenedListItem = (host: ScopedThreadRef, item: string) =>
  useProjectListStore.setState(({ opened }) => ({
    opened: { ...opened, [scopedThreadKey(host)]: item },
  }));
