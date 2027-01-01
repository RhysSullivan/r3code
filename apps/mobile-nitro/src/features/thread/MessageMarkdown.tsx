import { mayContainNativeAppLink } from "@t3tools/client-runtime/app-links";
import { useAtomValue } from "@effect/atom-react";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { ComposerContextClipboardFragment } from "@t3tools/contracts/composerContextClipboard";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2MessageMediaSizes,
  OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { CodexArtifactTemplate } from "@t3tools/shared/codexArtifactTemplates";
import { markdownImageSizeKey } from "@t3tools/shared/markdownLinks";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { resolveLinkedThreadOpen } from "@t3tools/client-runtime/linked-thread";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  agentDelegateWorktrees,
  agentGitDirectories,
  agentWorkingDirectories,
  findReplyFileBeyondWorkspacePath,
  WORKSPACE_BASENAME_LOOKUP_LIMIT,
  workspaceLinkLookupQuery,
} from "@t3tools/client-runtime/workspace-basename-lookup";
import { renderCodexInlineDirectivesAsMarkdown } from "@t3tools/shared/codexMarkdownDirectives";
import { resolveMarkdownLinkPath, resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import {
  fileBasename,
  isAbsolutePath,
  resolveWorkspaceFilePath,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";
import {
  hostedThreadLink,
  parseThreadLinkHref,
  type ThreadLink,
  threadLinkCandidates,
} from "@t3tools/shared/threadLinks";
import { msg } from "gt-i18n";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Image, Text, View } from "nitro-ui-renderer";
import type { View as NativeView } from "nitro-ui-renderer/hybrids";

import { m, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import {
  copyText,
  notifyClipboardWriteStart,
  openUrl,
  subscribeClipboardWriteStart,
} from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import {
  assetEnvironment,
  refreshAssetUrl,
  useAssetUrlState,
  useImageAssetUrlState,
} from "../../state/assets.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { peerLinkEnvironment } from "../../state/peerLinks.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { readEnvironmentPreviewTunnelOff } from "../../state/preview.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import {
  environmentProjects,
  environmentThreadDetails,
  environmentThreadShells,
  projectAtomOrNone,
  threadFamilies,
} from "../../state/threads.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useAssetImageLoader } from "../../ui/assetImages.ts";
import { imageLoaderFor, svgImageLoaderFor } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, impactHaptic, mediaLibraryKind, shareUrl, showAlert } from "../../ui/uikit.ts";
import { saveMediaUrlToLibrary, shareMediaUrl } from "../files/FilePreviews.tsx";
import { openLocalPreview } from "../browser/openLocalPreview.ts";
import { openImagePreview } from "../files/openImagePreview.ts";
import { InlineVideo } from "../files/InlineVideo.tsx";
import { forgeMediaUri } from "../forge/forgeMediaSource.ts";
import { Markdown, type MarkdownImage, type MarkdownProps } from "../markdown/Markdown.tsx";
import { fileLinkColor, type MarkdownStyleVariant } from "../markdown/markdownStyle.ts";
import { settingsTargetsAtom } from "../settings/EnvironmentPicker.tsx";
import {
  extractInlineMarkdownImageUrls,
  inlineVideoLinks,
  joinLinksJson,
  markdownAppLink,
  markdownLinkUrls,
  markdownParts,
  rewriteInlineMarkdownImageUrls,
} from "../markdown/markdownDocument.ts";
import { openThreadPullRequest } from "./git/threadGit.ts";
import { hasMentionCandidates, type MentionLinkTarget, useMentionLinks } from "./mentionLinks.ts";
import { MarkdownMediaRow, useMessageMediaFrame } from "./MarkdownMediaRow.tsx";
import { MessageAudio } from "./MessageAudio.tsx";
import { useMessageTextGallery } from "./messageGallery.tsx";
import { MarkdownDetails, mayHoldDetails } from "./MessageDetails.tsx";
import {
  type MessageLinkMenuItemId,
  type MessageLinkTarget,
  messageLinkMenuItems,
  messageLinkTarget,
  threadLinkRef,
  threadLinkStep,
} from "./messageLinks.ts";
import {
  type MessageImageContext,
  type MessageImageGallery,
  type ResolvedMessageMedia,
  resolveMessageMedia,
} from "./messageImageSource.ts";
import {
  type ThreadInspectorPreviewTarget,
  useThreadInspectorPreviewOpener,
} from "./threadInspectorContext.ts";
import { hasThreadLinks, useThreadLinkChips } from "./threadLinkChips.ts";
import { cachedImageDimensions, displaySize, rememberImageDimensions } from "./ViewedImages.tsx";

type Navigation = StackNavigationProp<DetailRoutes>;

const WEB_URL = /^(?:https?:)?\/\//i;
const HOME_PATH = /^~[\\/]/;
const PARENT_SEGMENT = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
// On POSIX `\` is a file name character, so only `/` separates segments there.
const POSIX_PARENT_SEGMENT = /(?:^|\/)\.\.(?:\/|$)/;
const CURRENT_DIR_PREFIX = /^\.[\\/]+[^\\/]/;
const POSIX_CURRENT_DIR_PREFIX = /^\.\/+[^/]/;
const IMAGE_BLOCK_LAYOUT = { gap: 6, alignItems: "flex-start" } as const;
const CAPTION_LAYOUT = { flexShrink: 1 } as const;

/**
 * apps/mobile's resolveFileChipTarget: `~/` expands against the environment's home. A path inside
 * the workspace opens workspace-relative, so the file viewer names its project.
 */
function threadFilePaths(
  path: string,
  workspaceRoot: string | null,
  homeDirectory: string | undefined,
) {
  const home = HOME_PATH.test(path);
  const posix = workspaceRoot?.startsWith("/");
  const parent = posix ? POSIX_PARENT_SEGMENT : PARENT_SEGMENT;
  const currentDir = posix ? POSIX_CURRENT_DIR_PREFIX : CURRENT_DIR_PREFIX;
  const resolved =
    workspaceRoot === null
      ? path
      : home
        ? resolvePathLinkTarget(path, workspaceRoot, homeDirectory)
        : (parent.test(path) || currentDir.test(path)) && !isAbsolutePath(path)
          ? resolveMarkdownLinkPath(path, workspaceRoot)
          : path;
  if (HOME_PATH.test(resolved)) return null;
  // Above `/` there is nothing to collapse, so the result keeps its `..`.
  if (!home && resolved !== path && parent.test(resolved)) return null;
  const inside = workspaceRelativeFilePath(resolved, workspaceRoot);
  const absolute = isAbsolutePath(resolved);
  const relativePath = inside !== null && inside !== "." ? inside : absolute ? null : resolved;
  const fullPath = absolute
    ? resolved
    : workspaceRoot !== null
      ? resolveWorkspaceFilePath(resolved, workspaceRoot)
      : null;
  const name = fileBasename(fullPath ?? resolved);
  const dot = name.lastIndexOf(".");
  // apps/mobile offers "Save or share" only for a file it knows how to hand over.
  const mimeType = dot >= 0 ? hostPreviewMimeTypeFromExtension(name.slice(dot)) : null;
  return {
    open: projectPanelPath(relativePath ?? resolved),
    fullPath,
    relativePath,
    shareable: fullPath !== null && mimeType !== null,
    libraryKind: mimeType === null ? null : mediaLibraryKind(mimeType),
  };
}

type MessageReply = Pick<OrchestrationV2ProjectedTurnItem, "sourceThreadId" | "sourceItemId">;

/**
 * apps/mobile's fallback for a relative path a reply cites that its workspace lacks: the folders
 * the agent worked in, then its delegates' worktrees, then in a Windows workspace the one file the
 * path shortens, then the folders `git -C` named. `null` when the workspace has the path as written
 * or none do.
 */
async function findReplyFile(
  threadRef: ScopedThreadRef,
  reply: MessageReply,
  relativePath: string,
  workspaceRoot: string,
): Promise<string | null> {
  const { environmentId } = threadRef;
  const options = { reportFailure: false, reportDefect: false };
  const metadataOf = (path: string) =>
    executeAtomQuery(
      appAtomRegistry,
      projectEnvironment.fileMetadata({ environmentId, input: { path } }),
      options,
    );
  const original = await metadataOf(resolveWorkspaceFilePath(relativePath, workspaceRoot));
  if (original._tag !== "Success" || original.value !== null) return null;
  const items =
    appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection
      .visibleTurnItems ?? [];
  const visited = agentWorkingDirectories(items, reply, workspaceRoot).filter(
    (root) => root !== workspaceRoot,
  );
  const delegates = async () =>
    agentDelegateWorktrees(
      items,
      reply,
      [workspaceRoot, ...visited],
      await threadFamilies.readWithFamily(
        appAtomRegistry,
        environmentId,
        reply.sourceThreadId,
        () => appAtomRegistry.get(environmentThreadShells.environmentThreadsAtom(environmentId)),
      ),
    );
  const literalFile = async (roots: ReadonlyArray<string>) => {
    const paths = roots.map((root) => resolveWorkspaceFilePath(relativePath, root));
    const found = await Promise.all(paths.map(metadataOf));
    const index = found.findIndex(
      (result) => result._tag === "Success" && result.value?.kind === "file",
    );
    return paths[index] ?? null;
  };
  const searchRoot = (root: string) =>
    executeAtomQuery(
      appAtomRegistry,
      projectEnvironment.searchEntries({
        environmentId,
        input: {
          cwd: root,
          query: workspaceLinkLookupQuery(relativePath, root) ?? relativePath,
          kind: "file",
          limit: WORKSPACE_BASENAME_LOOKUP_LIMIT,
        },
      }),
      options,
    ).then((result) => ({ root, entries: result._tag === "Success" ? result.value.entries : [] }));
  return findReplyFileBeyondWorkspacePath(
    relativePath,
    workspaceRoot,
    [() => visited, delegates],
    () => agentGitDirectories(items, reply, workspaceRoot, [workspaceRoot, ...visited]),
    literalFile,
    searchRoot,
  );
}

/** Starts `findReplyFile` for a file link, or `null` when the link's path needs no lookup. */
function startReplyFileLookup(
  threadRef: ScopedThreadRef,
  reply: MessageReply | undefined,
  path: string,
  directory: string | null,
  workspaceRoot: string | null,
): Promise<string | null> | null {
  return reply === undefined ||
    directory !== null ||
    workspaceRoot === null ||
    isAbsolutePath(path) ||
    HOME_PATH.test(path)
    ? null
    : findReplyFile(threadRef, reply, path, workspaceRoot).catch(() => null);
}

function threadWorkspaceRoot(threadRef: ScopedThreadRef): string | null {
  const projectId = appAtomRegistry.get(environmentThreadDetails.threadAtom(threadRef))?.projection
    .thread.projectId;
  return (
    appAtomRegistry.get(environmentThreadDetails.worktreePathAtom(threadRef)) ??
    appAtomRegistry.get(projectAtomOrNone(threadRef.environmentId, projectId))?.workspaceRoot ??
    null
  );
}

function environmentHomeDirectory(environmentId: EnvironmentId): string | undefined {
  return appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.homeDirectory;
}

function linkedThreadRef(link: ThreadLink, messageEnvironmentId: EnvironmentId): ScopedThreadRef {
  return threadLinkRef(link, messageEnvironmentId, {
    has: (candidate) =>
      appAtomRegistry.get(environmentThreadShells.threadShellAtom(candidate)) !== null,
    refs: () => appAtomRegistry.get(environmentThreadShells.threadRefsAtom),
  });
}

/**
 * apps/mobile's useOpenThreadLink: the thread a link names opens in place where this app is
 * connected to its environment, else read-only through the linking thread's environment.
 */
export function openThreadLink(navigation: Navigation, via: ScopedThreadRef, link: ThreadLink) {
  const ref = linkedThreadRef(link, via.environmentId);
  const state = navigation.getState();
  const step = threadLinkStep(state.routes, state.index, ref);
  if (step === "stay") return;
  impactHaptic();
  if (step === "pop") {
    navigation.goBack();
    return;
  }
  const shell = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  const title = shell?.title ?? "";
  const project = shell
    ? appAtomRegistry
        .get(environmentProjects.projectsAtom)
        .find((entry) => entry.environmentId === ref.environmentId && entry.id === shell.projectId)
    : undefined;
  const pushThread = () =>
    navigation.push("Thread", { ...ref, title, subtitle: project?.title ?? "" });
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const own = presentations.get(ref.environmentId);
  const reach = {
    environmentId: ref.environmentId,
    viaEnvironmentId: via.environmentId,
    own: own && { connected: own.connection.phase === "connected" },
  };
  const openDirect = () => {
    if (shell !== null) {
      pushThread();
      return;
    }
    // A thread this app has not listed is asked for, so a deleted one does not open as a new chat.
    // Every spelling the link allows is asked for: an id may be written percent-encoded.
    const candidates = threadLinkCandidates(link, via.environmentId).filter(
      (candidate) => candidate.environmentId === ref.environmentId,
    );
    void executeAtomQuery(
      appAtomRegistry,
      orchestrationEnvironment.threadLinkMetadata({
        environmentId: ref.environmentId,
        input: { threadIds: candidates.map((candidate) => candidate.threadId) },
      }),
      { label: "thread link target", reportFailure: false },
    ).then((result) => {
      const target =
        result._tag === "Success"
          ? candidates.find((candidate) => result.value[candidate.threadId] !== undefined)
          : ref;
      const found =
        result._tag === "Success" && target !== undefined
          ? result.value[target.threadId]
          : undefined;
      if (target === undefined) {
        void showAlert(
          m(msg("Thread not found")),
          m(
            msg`It may be deleted or not on ${{
              environment:
                appAtomRegistry
                  .get(settingsTargetsAtom)
                  .find((entry) => entry.environmentId === ref.environmentId)?.label ?? "",
            }}.`,
          ),
        );
        return;
      }
      // An environment that does not answer still opens the thread, which says it is offline.
      navigation.push("Thread", { ...target, title: found?.title ?? "", subtitle: "" });
    });
  };
  if (resolveLinkedThreadOpen({ ...reach, linked: true }) === "direct") {
    openDirect();
    return;
  }
  const open = (label: string | undefined) => {
    // Read again: the environment may have connected while its links were asked for.
    const current = appAtomRegistry
      .get(environmentPresentations.presentationsAtom)
      .get(ref.environmentId);
    const how = resolveLinkedThreadOpen({
      ...reach,
      own: current && { connected: current.connection.phase === "connected" },
      linked: label !== undefined,
    });
    if (how === "linked" && label !== undefined) {
      navigation.push("LinkedThread", {
        viaEnvironmentId: via.environmentId,
        ...ref,
        label,
        ...(title === "" ? {} : { title }),
      });
    } else if (how === "direct") {
      openDirect();
    } else {
      // apps/mobile's thread screen says this for an environment this app has not added.
      void showAlert(m(msg("Environment not added")), m(msg("Add it to open this thread.")));
    }
  };
  if (!offersLinkedEnvironments(presentations.get(via.environmentId)?.serverConfig)) {
    open(undefined);
    return;
  }
  // Only a thread on a machine this app is not connected to asks which machines the link's holds.
  void executeAtomQuery(
    appAtomRegistry,
    peerLinkEnvironment.names({ environmentId: via.environmentId, input: {} }),
    { label: "thread link environments", reportFailure: false },
  ).then((result) =>
    open(
      result._tag === "Success"
        ? result.value.links.find((entry) => entry.environmentId === ref.environmentId)?.label
        : undefined,
    ),
  );
}

// The environment's own server serves T3 Code, so its thread routes open in the app.
function readEnvironmentAppOrigins(environmentId: EnvironmentId): ReadonlyArray<string> {
  const connection = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  return connection._tag === "Some" ? [connection.value.httpBaseUrl] : [];
}

/**
 * apps/mobile's message link handling: thread links open their thread, change request links
 * their PR screen when a project here reads them, files the file viewer, other links the browser.
 */
function openMessageLink(
  navigation: Navigation,
  threadRef: ScopedThreadRef,
  href: string,
  directory: string | null,
  openInspectorPreview: ((target: ThreadInspectorPreviewTarget) => void) | null,
  reply: MessageReply | undefined,
) {
  const target = messageLinkTarget(
    href,
    readEnvironmentPreviewTunnelOff(threadRef.environmentId),
    readEnvironmentAppOrigins(threadRef.environmentId),
  );
  switch (target.kind) {
    case "thread":
      openThreadLink(navigation, threadRef, target.link);
      return;
    case "workflowRun":
      navigation.push("WorkflowRun", { ...target.run, title: m(msg("Workflow")) });
      return;
    case "loopback":
      // Safari would open the phone's own localhost, so these open through the environment's tunnel.
      if (openInspectorPreview !== null) {
        openInspectorPreview({
          type: "localPreview",
          environmentId: threadRef.environmentId,
          url: target.url,
        });
      } else {
        openLocalPreview(navigation, threadRef, target.url);
      }
      return;
    case "web": {
      const projectId = appAtomRegistry.get(environmentThreadDetails.threadAtom(threadRef))
        ?.projection.thread.projectId;
      if (projectId == null) openUrl(target.url);
      else {
        openThreadPullRequest(
          navigation,
          { environmentId: threadRef.environmentId, projectId },
          target.url,
        );
      }
      return;
    }
    case "external":
      openUrl(target.url);
      return;
    case "file": {
      // A markdown file's own links are relative to its folder, like apps/mobile's file preview.
      const path =
        directory === null ? target.path : resolveMarkdownLinkPath(target.path, directory);
      const workspaceRoot = threadWorkspaceRoot(threadRef);
      const paths = threadFilePaths(
        path,
        workspaceRoot,
        environmentHomeDirectory(threadRef.environmentId),
      );
      if (paths === null) return;
      const open = (filePath: string) =>
        navigation.push("ThreadFile", {
          ...threadRef,
          path: filePath,
          ...(target.line === undefined ? {} : { line: target.line }),
        });
      const lookup = startReplyFileLookup(threadRef, reply, path, directory, workspaceRoot);
      if (lookup === null) {
        open(paths.open);
        return;
      }
      // The lookup asks the server, and the thread can be left before it answers.
      void lookup.then((found) => {
        if (navigation.isFocused()) open(found === null ? paths.open : projectPanelPath(found));
      });
      return;
    }
    case "none":
      return;
  }
}

/**
 * Opens a link in a thread's markdown as its messages do: files in the viewer, PRs in the app.
 * `directory` is where relative file links start, for a markdown file's own links.
 */
export function useThreadLinkPress(
  threadRef: ScopedThreadRef,
  directory: string | null = null,
  reply?: MessageReply,
) {
  const navigation = useNavigation<Navigation>();
  const openInspectorPreview = useThreadInspectorPreviewOpener();
  return useMemo(
    () => (url: string) =>
      openMessageLink(navigation, threadRef, url, directory, openInspectorPreview, reply),
    [navigation, threadRef, directory, openInspectorPreview, reply],
  );
}

const BARE_URL = /https?:\/\/[^\s<>()[\]"'`]+/g;

const MENU_ICONS: Record<MessageLinkMenuItemId, string> = {
  "open-thread": "bubble.left",
  "copy-thread-link": "doc.on.doc",
  "open-on-device": "iphone",
  "copy-link": "doc.on.doc",
  "copy-full-path": "doc.on.doc",
  "copy-relative-path": "doc.on.doc",
  "open-file": "doc.text",
  "save-to-library": "tray.and.arrow.down",
  save: "square.and.arrow.up",
};

function menuItemLabel(
  id: MessageLinkMenuItemId,
  libraryKind: "image" | "video" | null,
  resolve: MessageResolver,
): string {
  switch (id) {
    case "open-thread":
      return resolve(msg("Open thread"));
    case "copy-thread-link":
    case "copy-link":
      return resolve(msg("Copy link"));
    case "open-on-device":
      return resolve(msg("Open on this device"));
    case "copy-full-path":
      return resolve(msg("Copy full path"));
    case "copy-relative-path":
      return resolve(msg("Copy relative path"));
    case "open-file":
      return resolve(msg("Open in file viewer"));
    case "save-to-library":
      return libraryKind === "video" ? resolve(msg("Save video")) : resolve(msg("Save image"));
    case "save":
      return libraryKind === null
        ? resolve(msg("Save or share"))
        : resolve(msg({ context: "verb, opens the system share sheet" })`Share`);
  }
}

/** The path a file link names from the thread's workspace, as its menu copies it. */
function fileLinkPaths(
  target: MessageLinkTarget,
  directory: string | null,
  workspaceRoot: string | null,
  homeDirectory: string | undefined,
) {
  if (target.kind !== "file") return null;
  return threadFilePaths(
    directory === null ? target.path : resolveMarkdownLinkPath(target.path, directory),
    workspaceRoot,
    homeDirectory,
  );
}

/**
 * apps/mobile's long-press menus for a thread's links: a thread link opens or copies its hosted
 * link, a localhost page opens on this device, a file copies its paths. `markdown` is what the
 * renderer is given, so each URL matches the link it draws.
 */
function threadLinkMenusJson(
  markdown: string,
  threadRef: ScopedThreadRef,
  directory: string | null,
  workspaceRoot: string | null,
  resolve: MessageResolver,
): string {
  // Bare URLs are links too: the renderer autolinks them, minus the sentence's punctuation.
  // Each link's URL as the renderer reports it, and the URL that says what kind of link it is.
  const urls = new Map<string, string>();
  for (const url of markdownLinkUrls(markdown)) urls.set(url, url);
  if (markdown.includes("://")) {
    // Both spellings get the menu, since the renderers differ on which trailing punctuation they
    // leave out; the kind is read without it either way.
    for (const [bare] of markdown.matchAll(BARE_URL)) {
      const trimmed = bare.replace(/[.,;:!?]+$/, "");
      if (!urls.has(bare)) urls.set(bare, trimmed);
      if (!urls.has(trimmed)) urls.set(trimmed, trimmed);
    }
  }
  if (urls.size === 0) return "";
  const tunnelOff = readEnvironmentPreviewTunnelOff(threadRef.environmentId);
  const appOrigins = readEnvironmentAppOrigins(threadRef.environmentId);
  const homeDirectory = environmentHomeDirectory(threadRef.environmentId);
  const menus = [];
  for (const [url, kindUrl] of urls) {
    const target = messageLinkTarget(kindUrl, tunnelOff, appOrigins);
    const paths = fileLinkPaths(target, directory, workspaceRoot, homeDirectory);
    const ids = messageLinkMenuItems(target, paths);
    if (ids.length === 0) continue;
    menus.push({
      url,
      items: ids.map((id) => ({
        id,
        label: menuItemLabel(id, paths?.libraryKind ?? null, resolve),
        icon: MENU_ICONS[id],
      })),
    });
  }
  return menus.length === 0 ? "" : JSON.stringify(menus);
}

function runLinkMenuAction(
  id: string,
  url: string,
  threadRef: ScopedThreadRef,
  directory: string | null,
  open: (url: string) => void,
  reply: MessageReply | undefined,
) {
  const tunnelOff = readEnvironmentPreviewTunnelOff(threadRef.environmentId);
  const appOrigins = readEnvironmentAppOrigins(threadRef.environmentId);
  // A bare thread URL can arrive with the sentence's punctuation still on it (see the menus).
  const trimmed = url.replace(/[.,;:!?]+$/, "");
  const written = messageLinkTarget(url, tunnelOff, appOrigins);
  const target =
    written.kind !== "thread" &&
    trimmed !== url &&
    parseThreadLinkHref(trimmed, appOrigins) !== null
      ? messageLinkTarget(trimmed, tunnelOff, appOrigins)
      : written;
  switch (id as MessageLinkMenuItemId) {
    case "open-thread":
      open(target === written ? url : trimmed);
      return;
    case "open-on-device":
    case "open-file":
      open(url);
      return;
    case "copy-link":
      copyText(url);
      return;
    case "copy-thread-link":
      if (target.kind === "thread") {
        copyText(hostedThreadLink(linkedThreadRef(target.link, threadRef.environmentId)));
      }
      return;
    case "copy-full-path":
    case "copy-relative-path": {
      if (target.kind !== "file") return;
      const workspaceRoot = threadWorkspaceRoot(threadRef);
      const homeDirectory = environmentHomeDirectory(threadRef.environmentId);
      const linkPaths = fileLinkPaths(target, directory, workspaceRoot, homeDirectory);
      const copy = (paths: typeof linkPaths) => {
        // A file outside the workspace has no relative path, so its full path is copied.
        const path =
          id === "copy-full-path" ? paths?.fullPath : (paths?.relativePath ?? paths?.fullPath);
        if (path != null) copyText(formatFilePathForClipboard(path, paths?.fullPath ?? path));
      };
      const lookup = startReplyFileLookup(threadRef, reply, target.path, directory, workspaceRoot);
      if (lookup === null) {
        copy(linkPaths);
        return;
      }
      // A later copy wins over this one's lookup.
      notifyClipboardWriteStart();
      let superseded = false;
      const unsubscribe = subscribeClipboardWriteStart(() => {
        superseded = true;
      });
      void lookup.then((found) => {
        unsubscribe();
        if (superseded) return;
        copy(
          (found === null ? null : threadFilePaths(found, workspaceRoot, homeDirectory)) ??
            linkPaths,
        );
      });
      return;
    }
    case "save-to-library":
    case "save": {
      const fullPath = fileLinkPaths(
        target,
        directory,
        threadWorkspaceRoot(threadRef),
        environmentHomeDirectory(threadRef.environmentId),
      )?.fullPath;
      if (fullPath == null) return;
      // The file itself, not its link: a share target wants the document.
      void refreshAssetUrl(threadRef.environmentId, {
        _tag: "media-file",
        threadId: threadRef.threadId,
        path: fullPath,
      }).then(async (fileUrl) => {
        if (fileUrl === null) {
          alert(
            m(msg("Could not share file")),
            m(msg("The file could not be loaded. Reconnect and try again.")),
          );
          return;
        }
        const media = { name: fileBasename(fullPath) };
        if (id === "save") await shareMediaUrl(fileUrl, media, m);
        else await saveMediaUrlToLibrary(fileUrl, media, m);
      });
      return;
    }
  }
}

function useThreadWorkspaceRoot(threadRef: ScopedThreadRef): string | null {
  const projectId = useAtomValue(
    environmentThreadDetails.threadOutlineAtom(threadRef),
    (thread) => thread?.projection.thread.projectId,
  );
  const worktreePath = useAtomValue(environmentThreadDetails.worktreePathAtom(threadRef));
  const project = useAtomValue(projectAtomOrNone(threadRef.environmentId, projectId));
  return worktreePath ?? project?.workspaceRoot ?? null;
}

function openImageInPreview(
  navigation: Navigation,
  environmentId: EnvironmentId,
  readGallery: () => MessageImageGallery,
  url: string,
  fallback: {
    readonly title: string;
    readonly uri?: string;
    readonly resource?: AssetResource;
  },
  thumbnail?: NativeView | null,
) {
  const gallery = readGallery();
  const index = gallery.indexByUrl.get(url);
  if (gallery.items.length > 1 && index !== undefined) {
    openImagePreview(
      navigation,
      { environmentId, title: fallback.title, items: gallery.items, initialIndex: index },
      gallery.items.map((_, itemIndex) => (itemIndex === index ? thumbnail : undefined)),
    );
    return;
  }
  if (fallback.resource !== undefined) {
    openImagePreview(
      navigation,
      { environmentId, title: fallback.title, resource: fallback.resource },
      [thumbnail],
    );
    return;
  }
  if (fallback.uri !== undefined) {
    openImagePreview(navigation, { environmentId, title: fallback.title, url: fallback.uri }, [
      thumbnail,
    ]);
  }
}

/** Resolves one inline/nested host image URL inside a list, blockquote, or table for T3MarkdownView. */
function InlineImageAssetResolver(props: {
  readonly environmentId: EnvironmentId;
  readonly href: string;
  readonly resource: AssetResource;
  readonly srcFragment: string;
  readonly onResolved: (href: string, signedUrl: string | null) => void;
}) {
  const state = useImageAssetUrlState(props.environmentId, props.resource);
  const signedUrl = state._tag === "Success" ? state.url + props.srcFragment : null;
  const { href, onResolved } = props;
  useEffect(() => {
    onResolved(href, signedUrl);
  }, [href, onResolved, signedUrl]);
  return null;
}

interface InlineAssetEntry {
  readonly href: string;
  readonly resource: AssetResource;
  readonly srcFragment: string;
}

/**
 * Only mounted when a message has inline local/workspace images inside lists, blockquotes, or tables.
 * Resolves signed server URLs and rewrites those destinations before handing the markdown to native.
 */
function InlineResolvedMarkdown(props: {
  readonly mathScrollKey: string | undefined;
  readonly text: string;
  readonly streaming?: boolean | undefined;
  readonly environmentId: EnvironmentId;
  readonly inlineAssets: ReadonlyArray<InlineAssetEntry>;
  readonly onLinkPress: (url: string) => void;
  readonly onCite?: MessageMarkdownProps["onCite"];
  readonly linkMenusJson: string;
  readonly onLinkMenuAction: (url: string, id: string) => void;
  readonly linksJson?: string | undefined;
  readonly copiedContext: MarkdownProps["copiedContext"];
  readonly variant?: MarkdownStyleVariant | undefined;
  readonly windowsDrivePaths: boolean | undefined;
  readonly onImagePress: (url: string) => void;
  readonly renderImage: (image: MarkdownImage, index: number) => React.ReactNode;
  readonly renderImageRow: MarkdownProps["renderImageRow"];
  readonly renderTemplate: MessageMarkdownProps["renderTemplate"];
}) {
  const [signedByHref, setSignedByHref] = useState<ReadonlyMap<string, string>>(() => new Map());
  const onResolved = useCallback((href: string, signedUrl: string | null) => {
    setSignedByHref((prev) => {
      if (signedUrl === null) {
        if (!prev.has(href)) return prev;
        const next = new Map(prev);
        next.delete(href);
        return next;
      }
      if (prev.get(href) === signedUrl) return prev;
      const next = new Map(prev);
      next.set(href, signedUrl);
      return next;
    });
  }, []);

  const rewrittenText = useMemo(
    () => rewriteInlineMarkdownImageUrls(props.text, signedByHref),
    [props.text, signedByHref],
  );

  // The native text names a picture by the URL it was given.
  const { onImagePress } = props;
  const pressImage = useCallback(
    (url: string) => {
      const signed = [...signedByHref].find(([, value]) => value === url);
      onImagePress(signed === undefined ? url : signed[0]);
    },
    [onImagePress, signedByHref],
  );

  return (
    <>
      {props.inlineAssets.map((entry) => (
        <InlineImageAssetResolver
          key={entry.href}
          environmentId={props.environmentId}
          href={entry.href}
          resource={entry.resource}
          srcFragment={entry.srcFragment}
          onResolved={onResolved}
        />
      ))}
      <Markdown
        text={rewrittenText}
        mathScrollKey={props.mathScrollKey}
        streaming={props.streaming}
        onLinkPress={props.onLinkPress}
        linkMenusJson={props.linkMenusJson}
        onCite={props.onCite}
        onLinkMenuAction={props.onLinkMenuAction}
        linksJson={props.linksJson}
        copiedContext={props.copiedContext}
        variant={props.variant}
        windowsDrivePaths={props.windowsDrivePaths}
        onImagePress={pressImage}
        renderImage={props.renderImage}
        renderImageRow={props.renderImageRow}
        renderTemplate={props.renderTemplate}
      />
    </>
  );
}

/** Links that stand for what a message carries: how they look, their menu, and what they open. */
export interface MessageLinks {
  readonly linksJson: string;
  readonly menusJson: string;
  /** False when the URL is none of them. */
  readonly open: (url: string) => boolean;
  /** Copies what a URL stands for, so that it can be pasted into a composer. */
  readonly copy: (url: string) => void;
  /** What copying a part of the text takes along. */
  readonly clipboard?: ComposerContextClipboardFragment;
}

interface MessageMarkdownProps {
  readonly onCite?: ((text: string, start: number, end: number) => void) | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly text: string;
  readonly streaming?: boolean;
  readonly directory?: string | null;
  /** The assistant reply the text is, whose agent's folders a relative file link can fall back to. */
  readonly reply?: MessageReply | undefined;
  /** Names a text that is no reply, so its folds stay as they are while it scrolls away and back. */
  readonly identity?: string;
  /** Where the message is drawn, when not on the thread's canvas (a user bubble). */
  readonly variant?: MarkdownStyleVariant;
  /** Sizes the server read for the message's local images; placeholders take them before loading. */
  readonly mediaSizes?: OrchestrationV2MessageMediaSizes | undefined;
  /** Optional workspace root from TimelineContext to avoid redundant atom subscriptions per cell. */
  readonly workspaceRoot?: string | null;
  readonly links?: MessageLinks | undefined;
  /** Draws the templates Codex saved, in text an agent wrote. Keep its identity across renders. */
  readonly renderTemplate?: ((template: CodexArtifactTemplate) => React.ReactNode) | undefined;
}

const EMPTY_MEDIA_STATE = {
  inlineAssets: [] as ReadonlyArray<InlineAssetEntry>,
  videoLinks: null,
};

function MessageMarkdownWithWorkspaceRoot(
  props: MessageMarkdownProps & {
    readonly linksJson?: string;
    readonly mentionTarget?: (url: string) => MentionLinkTarget | null;
  },
) {
  const workspaceRoot = useThreadWorkspaceRoot(props.threadRef);
  return <MessageMarkdownContent {...props} workspaceRoot={workspaceRoot} />;
}

/**
 * A message's markdown, with its links and images opening in the app. Only a message that names
 * a thread or may name a skill or model mounts the component that subscribes to their titles, so
 * every other row costs no subscription.
 */
export const MessageMarkdown = memo(function MessageMarkdown(props: MessageMarkdownProps) {
  if (props.variant !== "userBubble" && mayHoldDetails(props.text)) {
    return (
      <MarkdownDetails
        identity={props.reply?.sourceItemId ?? props.identity ?? props.text.slice(0, 80)}
        text={props.text}
        streaming={props.streaming === true}
        renderMarkdown={(text, streaming) => (
          <SectionMarkdown {...props} text={text} streaming={streaming} />
        )}
      />
    );
  }
  return <SectionMarkdown {...props} />;
});

function SectionMarkdown(props: MessageMarkdownProps) {
  if (hasThreadLinks(props.text) || hasMentionCandidates(props.text)) {
    return <LiveLinkMarkdown {...props} />;
  }
  return props.workspaceRoot === undefined ? (
    <MessageMarkdownWithWorkspaceRoot {...props} />
  ) : (
    <MessageMarkdownContent {...props} workspaceRoot={props.workspaceRoot} />
  );
}

function LiveLinkMarkdown(props: MessageMarkdownProps) {
  const chips = useThreadLinkChips(props.text, props.threadRef.environmentId, props.variant);
  const mentions = useMentionLinks(props.threadRef, props.text, props.variant);
  return props.workspaceRoot === undefined ? (
    <MessageMarkdownWithWorkspaceRoot
      {...props}
      text={chips.text}
      linksJson={joinLinksJson(mentions.linksJson, chips.linksJson)}
      mentionTarget={mentions.target}
    />
  ) : (
    <MessageMarkdownContent
      {...props}
      workspaceRoot={props.workspaceRoot}
      text={chips.text}
      linksJson={joinLinksJson(mentions.linksJson, chips.linksJson)}
      mentionTarget={mentions.target}
    />
  );
}

const MessageMarkdownContent = memo(function MessageMarkdownContent(
  props: MessageMarkdownProps & {
    readonly workspaceRoot: string | null;
    readonly linksJson?: string;
    readonly mentionTarget?: (url: string) => MentionLinkTarget | null;
  },
) {
  const { threadRef, directory = null, links, mentionTarget, mediaSizes, workspaceRoot } = props;
  const navigation = useNavigation<Navigation>();
  const m = useMessages();
  const windowsDrivePaths = useAtomValue(
    serverEnvironment.configValueAtom(threadRef.environmentId),
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const openLink = useThreadLinkPress(threadRef, directory, props.reply);
  // apps/mobile: a model mention says what it is, a skill mention opens its instructions.
  const onLinkPress = useCallback(
    (url: string) => {
      if (links?.open(url)) return;
      const mention = mentionTarget?.(url) ?? null;
      if (mention === null) {
        openLink(url);
      } else if (mention.kind === "model") {
        void showAlert(mention.title, mention.details);
      } else if (mention.instructionsPath !== undefined) {
        const paths = threadFilePaths(
          mention.instructionsPath,
          threadWorkspaceRoot(threadRef),
          environmentHomeDirectory(threadRef.environmentId),
        );
        if (paths !== null) navigation.push("ThreadFile", { ...threadRef, path: paths.open });
      }
    },
    [links, mentionTarget, openLink, navigation, threadRef],
  );
  const text = useMemo(() => renderCodexInlineDirectivesAsMarkdown(props.text), [props.text]);

  const theme = useTheme();
  const appIcons = useAtomValue(
    assetEnvironment.appLinkIcons(
      { environmentId: threadRef.environmentId, cwd: directory ?? workspaceRoot },
      mayContainNativeAppLink(text) ? markdownLinkUrls(text) : [],
    ),
  );
  const ownLinksJson = joinLinksJson(links?.linksJson ?? "", props.linksJson ?? "");
  const linksJson =
    appIcons.size === 0
      ? ownLinksJson
      : joinLinksJson(
          ownLinksJson,
          JSON.stringify(
            Array.from(appIcons, ([url, icon]) => markdownAppLink(url, fileLinkColor(theme), icon)),
          ),
        );

  const mediaContext = useMemo<MessageImageContext>(
    () => ({
      environmentId: threadRef.environmentId,
      threadId: threadRef.threadId,
      workspaceRoot,
      directory,
    }),
    [threadRef.environmentId, threadRef.threadId, workspaceRoot, directory],
  );

  const readGallery = useMessageTextGallery(text, mediaContext);

  const { inlineAssets, videoLinks } = useMemo(() => {
    if (!text.includes("![")) return EMPTY_MEDIA_STATE;
    const parts = markdownParts(text);
    const nestedAssets: InlineAssetEntry[] = [];
    const videos = new Map<
      string,
      Extract<ResolvedMessageMedia, { kind: "direct-video" | "environment-video" }>
    >();
    const seenNested = new Set<string>();
    for (const part of parts) {
      if (part.kind === "markdown") {
        for (const href of extractInlineMarkdownImageUrls(part.text)) {
          if (seenNested.has(href)) continue;
          seenNested.add(href);
          const resolved = resolveMessageMedia(href, "", mediaContext);
          if (resolved.kind === "direct-video" || resolved.kind === "environment-video") {
            videos.set(href, resolved);
          } else if (resolved.kind === "environment-image") {
            nestedAssets.push({
              href,
              resource: resolved.resource,
              srcFragment: resolved.srcFragment,
            });
          } else if (resolved.kind === "direct-image" && resolved.forgeResource !== undefined) {
            nestedAssets.push({
              href,
              resource: resolved.forgeResource,
              srcFragment: "",
            });
          }
        }
      }
    }
    return {
      inlineAssets: nestedAssets,
      videoLinks: videos.size ? inlineVideoLinks(text, videos) : null,
    };
  }, [text, mediaContext]);

  const openInlineLink = useCallback(
    (href: string) => {
      const target = videoLinks?.targets.get(href);
      const video = target?.video;
      if (video?.kind === "direct-video") {
        navigation.push("VideoPreview", {
          url: video.uri,
          name: video.name,
          mimeType: video.mimeType,
        });
        return;
      }
      onLinkPress(target?.href ?? href);
    },
    [navigation, onLinkPress, videoLinks],
  );

  // Inline code spans and bare paths that name files are links too.
  const hasLinkMenus =
    !props.streaming &&
    (text.includes("](") || text.includes("/") || text.includes("`") || text.includes(":\\"));
  const linkMenusJson = useMemo(() => {
    const menus = joinLinksJson(
      links?.menusJson ?? "",
      hasLinkMenus ? threadLinkMenusJson(text, threadRef, directory, workspaceRoot, m) : "",
    );
    if (!videoLinks?.aliases.length) return menus;
    // Default menus copy the rendered destination, even during streaming.
    const items = [
      { id: "open-video", label: m(msg("Open link")), icon: "arrow.up.right.square" },
      { id: "copy-video", label: m(msg("Copy link")), icon: "doc.on.doc" },
    ];
    if (Platform.OS === "ios") {
      items.push({ id: "share-video", label: m(msg("Share link")), icon: "square.and.arrow.up" });
    }
    return joinLinksJson(JSON.stringify(videoLinks.aliases.map((url) => ({ url, items }))), menus);
  }, [links, hasLinkMenus, text, videoLinks, threadRef, directory, workspaceRoot, m]);
  const onLinkMenuAction = useCallback(
    (url: string, id: string) => {
      const target = videoLinks?.targets.get(url);
      if (id === "open-context") return onLinkPress(url);
      if (id === "copy-context") return links?.copy(url);
      if (id === "open-video") return openInlineLink(url);
      if (id === "copy-video" && target) return copyText(target.href);
      if (id === "share-video" && target) return shareUrl(target.href);
      runLinkMenuAction(id, url, threadRef, directory, onLinkPress, props.reply);
    },
    [videoLinks, openInlineLink, threadRef, directory, onLinkPress, links, props.reply],
  );

  const onImagePress = useCallback(
    (href: string) => {
      const resolved = resolveMessageMedia(href, "", mediaContext);
      if (resolved.kind === "environment-image") {
        openImageInPreview(navigation, threadRef.environmentId, readGallery, href, {
          title: resolved.title,
          resource: resolved.resource,
        });
        return;
      }
      if (resolved.kind === "direct-image") {
        openImageInPreview(navigation, threadRef.environmentId, readGallery, href, {
          title: resolved.title,
          ...(resolved.forgeResource
            ? { resource: resolved.forgeResource }
            : { uri: resolved.uri }),
        });
        return;
      }
      if (resolved.kind === "file-link") {
        onLinkPress(resolved.href);
        return;
      }
      if (WEB_URL.test(href) || /^data:image\//i.test(href)) {
        openImagePreview(navigation, {
          environmentId: threadRef.environmentId,
          title: m(msg("Image")),
          url: href.startsWith("//") ? `https:${href}` : href,
        });
        return;
      }
      onLinkPress(href);
    },
    [readGallery, m, mediaContext, navigation, onLinkPress, threadRef.environmentId],
  );

  const renderImage = useCallback(
    (image: MarkdownImage) => (
      <MessageImage
        threadRef={threadRef}
        mediaContext={mediaContext}
        image={image}
        storedSize={mediaSizes?.[markdownImageSizeKey(image.url)]}
        readGallery={readGallery}
        onLinkPress={onLinkPress}
      />
    ),
    [threadRef, mediaContext, mediaSizes, readGallery, onLinkPress],
  );

  // apps/mobile puts them side by side in what an agent writes, not in a sent bubble.
  const renderImageRow = useMemo(
    () =>
      props.variant === undefined
        ? (images: ReadonlyArray<MarkdownImage>) => (
            <MarkdownMediaRow images={images} renderImage={renderImage} />
          )
        : undefined,
    [props.variant, renderImage],
  );

  const sourceItemId = props.reply?.sourceItemId;
  const sourceThreadId = props.reply?.sourceThreadId;
  const mathScrollKey = useMemo(
    () =>
      Platform.OS === "android" && sourceItemId
        ? JSON.stringify([threadRef.environmentId, sourceThreadId, sourceItemId])
        : undefined,
    [threadRef.environmentId, sourceThreadId, sourceItemId],
  );
  if (inlineAssets.length > 0) {
    return (
      <InlineResolvedMarkdown
        mathScrollKey={mathScrollKey}
        text={videoLinks?.text ?? text}
        streaming={props.streaming}
        environmentId={threadRef.environmentId}
        inlineAssets={inlineAssets}
        onLinkPress={openInlineLink}
        linkMenusJson={linkMenusJson}
        onCite={props.onCite}
        onLinkMenuAction={onLinkMenuAction}
        linksJson={linksJson}
        copiedContext={links?.clipboard}
        variant={props.variant}
        windowsDrivePaths={windowsDrivePaths}
        onImagePress={onImagePress}
        renderImage={renderImage}
        renderImageRow={renderImageRow}
        renderTemplate={props.renderTemplate}
      />
    );
  }

  return (
    <Markdown
      mathScrollKey={mathScrollKey}
      text={videoLinks?.text ?? text}
      streaming={props.streaming}
      onLinkPress={openInlineLink}
      linkMenusJson={linkMenusJson}
      onCite={props.onCite}
      onLinkMenuAction={onLinkMenuAction}
      linksJson={linksJson}
      copiedContext={links?.clipboard}
      variant={props.variant}
      windowsDrivePaths={windowsDrivePaths}
      onImagePress={onImagePress}
      renderImage={renderImage}
      renderImageRow={renderImageRow}
      renderTemplate={props.renderTemplate}
    />
  );
});

export function ImageCaption(props: { readonly alt: string }) {
  const theme = useTheme();
  const trimmed = props.alt.trim();
  if (trimmed.length === 0) return null;
  return (
    <Text
      fontSize={12}
      lineHeight={16}
      color={theme.muted}
      numberOfLines={0}
      layout={CAPTION_LAYOUT}
    >
      {trimmed}
    </Text>
  );
}

function ImageUnavailableBox(props: {
  readonly width: number;
  readonly detail?: string;
  readonly alt: string;
}) {
  const theme = useTheme();
  const m = useMessages();
  const size = displaySize(props.width, undefined);
  return (
    <View layout={IMAGE_BLOCK_LAYOUT}>
      <View
        layout={{ ...size, alignItems: "center", justifyContent: "center", padding: 12 }}
        style={{ background: theme.codeBackground, cornerRadius: 10 }}
      >
        <Text fontSize={12} color={theme.muted} textAlign="center" numberOfLines={0}>
          {props.detail
            ? m(msg`Image unavailable. ${{ detail: props.detail }}`)
            : m(msg("Image unavailable"))}
        </Text>
      </View>
      <ImageCaption alt={props.alt} />
    </View>
  );
}

/** apps/mobile's message image: left aligned, at most 480 pt, caption, tapping opens gallery preview. */
function MessageImage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly mediaContext: MessageImageContext;
  readonly image: MarkdownImage;
  readonly storedSize: { readonly width: number; readonly height: number } | undefined;
  readonly readGallery: () => MessageImageGallery;
  readonly onLinkPress: (url: string) => void;
}) {
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
  const { width, captioned } = useMessageMediaFrame();
  const { threadRef, mediaContext, image, readGallery, onLinkPress } = props;
  const resolved = useMemo(
    () => resolveMessageMedia(image.url, image.alt, mediaContext),
    [image.url, image.alt, mediaContext],
  );

  if (resolved.kind === "file-link") {
    if (resolved.audio) {
      return (
        <MessageAudio
          key={resolved.href}
          environmentId={threadRef.environmentId}
          source={resolved.audio.source}
          name={resolved.audio.name}
          onOpen={() => onLinkPress(resolved.href)}
        />
      );
    }
    return (
      <Pressable onPress={() => onLinkPress(resolved.href)}>
        <Text fontSize={15} lineHeight={22} color={theme.variables["--color-md-link"]}>
          {resolved.label}
        </Text>
      </Pressable>
    );
  }

  const alt = captioned ? "" : resolved.alt;
  if (resolved.kind === "unavailable") {
    return <ImageUnavailableBox width={width} alt={alt} />;
  }

  if (resolved.kind === "direct-video") {
    return (
      <View layout={{ gap: IMAGE_BLOCK_LAYOUT.gap, width }}>
        <InlineVideo
          identity={resolved.uri}
          url={resolved.uri}
          hidesName={captioned}
          media={{ name: resolved.name, mimeType: resolved.mimeType }}
        />
        <ImageCaption alt={alt} />
      </View>
    );
  }

  if (resolved.kind === "environment-video") {
    return (
      <EnvironmentVideoEmbed
        environmentId={threadRef.environmentId}
        resource={resolved.resource}
        srcFragment={resolved.srcFragment}
        name={resolved.name}
        mimeType={resolved.mimeType}
        alt={alt}
        width={width}
        hidesName={captioned}
      />
    );
  }

  if (resolved.kind === "direct-image") {
    return (
      <DirectMessageImage
        environmentId={threadRef.environmentId}
        sourceUrl={image.url}
        uri={resolved.uri}
        svg={resolved.svg}
        title={resolved.title}
        alt={alt}
        forgeResource={resolved.forgeResource}
        width={width}
        readGallery={readGallery}
        navigation={navigation}
      />
    );
  }

  return (
    <EnvironmentMessageImage
      environmentId={threadRef.environmentId}
      sourceUrl={image.url}
      resource={resolved.resource}
      srcFragment={resolved.srcFragment}
      svg={resolved.svg}
      title={resolved.title}
      alt={alt}
      storedSize={props.storedSize}
      width={width}
      readGallery={readGallery}
      navigation={navigation}
    />
  );
}

function EnvironmentVideoEmbed(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: AssetResource;
  readonly srcFragment: string;
  readonly name: string;
  readonly mimeType: string;
  readonly alt: string;
  readonly width: number;
  readonly hidesName: boolean;
}) {
  const m = useMessages();
  const state = useAssetUrlState(props.environmentId, props.resource);
  const url = state._tag === "Success" ? state.url + props.srcFragment : null;
  return (
    <View layout={{ gap: IMAGE_BLOCK_LAYOUT.gap, width: props.width }}>
      <InlineVideo
        identity={`${props.environmentId}:${JSON.stringify(props.resource)}${props.srcFragment}`}
        url={url}
        unavailable={
          state._tag === "Failure"
            ? {
                detail:
                  state.reason === "missing-file-access"
                    ? m(
                        msg(
                          "This connection cannot read host files. Pair again with a new link to view it.",
                        ),
                      )
                    : undefined,
              }
            : undefined
        }
        hidesName={props.hidesName}
        media={{ name: props.name, mimeType: props.mimeType }}
      />
      <ImageCaption alt={props.alt} />
    </View>
  );
}

// A loaded image can replace its placeholder without a commit in the containing card.
export const MarkdownImageLayoutContext = createContext<React.EffectCallback | null>(null);

function useImageLayoutNotification() {
  const onLayout = useContext(MarkdownImageLayoutContext);
  useEffect(() => onLayout?.());
}

export function EnvironmentMessageImage(props: {
  readonly environmentId: EnvironmentId;
  readonly sourceUrl: string;
  readonly resource: Extract<
    AssetResource,
    { readonly _tag: "media-file" | "draft-workspace-file" | "tool-output-image" }
  >;
  readonly srcFragment: string;
  readonly svg: boolean;
  readonly title: string;
  readonly alt: string;
  readonly storedSize: { readonly width: number; readonly height: number } | undefined;
  readonly width: number;
  readonly readGallery: () => MessageImageGallery;
  readonly navigation: Navigation;
}) {
  useImageLayoutNotification();
  const theme = useTheme();
  const thumbnail = useRef<NativeView | null>(null);
  const m = useMessages();
  const state = useImageAssetUrlState(props.environmentId, props.resource);
  const { resource } = props;
  const place =
    resource._tag === "tool-output-image" ? `${resource.itemId}:${resource.index}` : resource.path;
  const cacheKey = `${props.environmentId}:${resource._tag}:${place}`;
  if (state._tag === "Success" && state.imageDimensions !== undefined) {
    rememberImageDimensions(cacheKey, state.imageDimensions);
  }

  const url = state._tag === "Success" ? state.url + props.srcFragment : null;
  const bitmap = useAssetImageLoader(props.environmentId, props.resource, props.svg ? null : state);
  const loader = props.svg && url !== null ? svgImageLoaderFor(url) : bitmap;
  const serverDimensions = state._tag === "Success" ? state.imageDimensions : undefined;
  const [measured, setMeasured] = useState<{
    readonly key: string;
    readonly dimensions: { readonly width: number; readonly height: number };
  } | null>(null);
  const knownDimensions =
    serverDimensions ??
    props.storedSize ??
    (measured?.key === cacheKey ? measured.dimensions : undefined) ??
    cachedImageDimensions(cacheKey);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  // Only probe dimensions via loadImage() when the server didn't provide them (e.g. SVG or older server).
  useEffect(() => {
    if (loader === null || knownDimensions !== undefined) return;
    let live = true;
    loader.loadImage().then(
      (loaded) => {
        const dimensions = { width: loaded.width, height: loaded.height };
        rememberImageDimensions(cacheKey, dimensions);
        if (live) setMeasured({ key: cacheKey, dimensions });
      },
      () => {
        if (live) setFailedUrl(url);
      },
    );
    return () => {
      live = false;
    };
  }, [cacheKey, knownDimensions, loader, url]);

  if (state._tag === "Failure") {
    const detail =
      state.reason === "missing-file-access"
        ? m(msg("This connection cannot read host files. Pair again with a new link to view it."))
        : undefined;
    return <ImageUnavailableBox width={props.width} detail={detail} alt={props.alt} />;
  }

  if (url !== null && failedUrl === url) {
    return <ImageUnavailableBox width={props.width} alt={props.alt} />;
  }

  const size = displaySize(props.width, knownDimensions);
  if (loader === null) {
    return (
      <View layout={IMAGE_BLOCK_LAYOUT}>
        <View
          layout={{ ...size, alignItems: "center", justifyContent: "center" }}
          style={{ background: theme.codeBackground, cornerRadius: 10 }}
        >
          <ActivityIndicator />
        </View>
        <ImageCaption alt={props.alt} />
      </View>
    );
  }

  return (
    <View layout={IMAGE_BLOCK_LAYOUT}>
      <Pressable
        onPress={() =>
          openImageInPreview(
            props.navigation,
            props.environmentId,
            props.readGallery,
            props.sourceUrl,
            {
              title: props.title,
              resource: props.resource,
            },
            thumbnail.current,
          )
        }
      >
        <Image
          ref={(view: NativeView | null) => {
            thumbnail.current = view;
          }}
          image={loader}
          resizeMode="contain"
          layout={size}
          style={{ background: theme.codeBackground, cornerRadius: 10 }}
        />
      </Pressable>
      <ImageCaption alt={props.alt} />
    </View>
  );
}

function DirectMessageImage(props: {
  readonly environmentId: EnvironmentId;
  readonly sourceUrl: string;
  readonly uri: string;
  readonly svg: boolean;
  readonly title: string;
  readonly alt: string;
  readonly forgeResource?: AssetResource | undefined;
  readonly width: number;
  readonly readGallery: () => MessageImageGallery;
  readonly navigation: Navigation;
}) {
  useImageLayoutNotification();
  const theme = useTheme();
  const thumbnail = useRef<NativeView | null>(null);
  const forgeAsset = useAssetUrlState(props.environmentId, props.forgeResource ?? null);
  const resolved = forgeMediaUri(props.uri, props.forgeResource !== undefined, forgeAsset);
  const effectiveUrl = resolved.uri;
  const cacheKey = props.uri;
  if (forgeAsset._tag === "Success" && forgeAsset.imageDimensions !== undefined) {
    rememberImageDimensions(cacheKey, forgeAsset.imageDimensions);
  }
  const serverDimensions = forgeAsset._tag === "Success" ? forgeAsset.imageDimensions : undefined;
  const [measured, setMeasured] = useState<{
    readonly key: string;
    readonly dimensions: { readonly width: number; readonly height: number };
  } | null>(null);
  const knownDimensions =
    serverDimensions ??
    (measured?.key === cacheKey ? measured.dimensions : undefined) ??
    cachedImageDimensions(cacheKey);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  useEffect(() => {
    if (effectiveUrl === null || knownDimensions !== undefined) return;
    let live = true;
    const loader = props.svg ? svgImageLoaderFor(effectiveUrl) : imageLoaderFor(effectiveUrl);
    loader.loadImage().then(
      (loaded) => {
        const dimensions = { width: loaded.width, height: loaded.height };
        rememberImageDimensions(cacheKey, dimensions);
        if (live) setMeasured({ key: cacheKey, dimensions });
      },
      () => {
        if (live) setFailedUrl(effectiveUrl);
      },
    );
    return () => {
      live = false;
    };
  }, [cacheKey, effectiveUrl, knownDimensions, props.svg]);

  if (resolved.unavailable || (effectiveUrl !== null && failedUrl === effectiveUrl)) {
    return <ImageUnavailableBox width={props.width} alt={props.alt} />;
  }

  const size = displaySize(props.width, knownDimensions);
  if (effectiveUrl === null) {
    return (
      <View layout={IMAGE_BLOCK_LAYOUT}>
        <View
          layout={{ ...size, alignItems: "center", justifyContent: "center" }}
          style={{ background: theme.codeBackground, cornerRadius: 10 }}
        >
          <ActivityIndicator />
        </View>
        <ImageCaption alt={props.alt} />
      </View>
    );
  }

  const loader = props.svg ? svgImageLoaderFor(effectiveUrl) : imageLoaderFor(effectiveUrl);
  return (
    <View layout={IMAGE_BLOCK_LAYOUT}>
      <Pressable
        onPress={() =>
          openImageInPreview(
            props.navigation,
            props.environmentId,
            props.readGallery,
            props.sourceUrl,
            {
              title: props.title,
              ...(props.forgeResource !== undefined && resolved.proxied
                ? { resource: props.forgeResource }
                : { uri: effectiveUrl }),
            },
            thumbnail.current,
          )
        }
      >
        <Image
          ref={(view: NativeView | null) => {
            thumbnail.current = view;
          }}
          image={loader}
          resizeMode="contain"
          layout={size}
          style={{ background: theme.codeBackground, cornerRadius: 10 }}
        />
      </Pressable>
      <ImageCaption alt={props.alt} />
    </View>
  );
}
