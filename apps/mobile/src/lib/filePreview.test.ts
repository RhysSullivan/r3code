import {
  act,
  createElement,
  Fragment,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type ReactNode,
  type Ref,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { inlineFilePreviewKind, isPdfFile } from "./filePreview";
import { ThreadInlineFilePreview } from "../features/threads/ThreadInlineFilePreview";
import {
  ThreadMediaRetainContext,
  ThreadMediaVisibleContext,
} from "../features/threads/ThreadMarkdownVideo";
import { AudioFilePreview } from "../features/files/AudioFilePreview";
import { MediaVideoPlayer } from "../components/MediaVideoPlayer";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { acquireAudioSession, activateAudioSession, releaseAudioSession } from "./audioSession";
import { ThreadFeed, type ThreadFeedJumpHold } from "../features/threads/ThreadFeed";
import type { MeasureInWindow } from "../features/threads/messagePassage";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { MESSAGE_JUMP_REST } from "@t3tools/client-runtime/thread-message-jump";
import type { MarkdownImageRenderer } from "../native/SelectableMarkdownText";
import type { FilePreviewItem, FilePreviewSource } from "../components/ui/FilePreviewModal.types";

const audio = vi.hoisted(() => ({
  status: {
    playing: false,
    isLoaded: false,
    error: null,
    didJustFinish: false,
    currentTime: 0,
    duration: 10,
    isBuffering: false,
  },
  player: {
    play: vi.fn(),
    pause: vi.fn((_deactivateSession?: boolean) => {}),
    release: vi.fn(),
    replace: vi.fn(),
    seekTo: vi.fn(async () => {}),
  },
  refresh: vi.fn<() => Promise<string | null>>(),
  setAudioMode: vi.fn(async (_mode: unknown) => {}),
  setActive: vi.fn(async (_active: boolean) => {}),
  setSessionOwner: vi.fn((_owned: boolean) => {}),
  sessionOwned: false,
  enabled: true,
  played: vi.fn(),
  video: {
    playing: false,
    playbackRequested: false,
    status: "readyToPlay",
    play: vi.fn(),
    pause: vi.fn(),
    replaceAsync: vi.fn(async (_source: unknown) => {}),
    addListener: vi.fn(),
  },
  videoListeners: new Set<(event: { isPlaying: boolean }) => void>(),
  videoStatusListeners: new Set<(event: { status: string }) => void>(),
  videoEndListeners: new Set<() => void>(),
  videoRequestListeners: new Set<(event: { isPlaybackRequested: boolean }) => void>(),
  navigate: vi.fn(),
  query: vi.fn(),
}));
vi.mock("../features/read-aloud/ReadAloudButton", () => ({
  ReadAloudButton: () => null,
  useReadAloudHighlight: () => null,
}));
vi.mock("../features/read-aloud/useReadAloudSettings", () => ({
  useReadAloudSettings: () => ({ provider: "off" }),
}));
vi.mock("../features/read-aloud/playback", () => ({
  readAloudController: {
    getSnapshot: () => ({ id: null }),
    subscribe: () => () => {},
    isReading: () => false,
    stop: vi.fn(),
    stopMatching: vi.fn(),
  },
}));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { runtimeVersion: "t3-personal-ios-6" } },
}));
vi.mock("expo-audio", () => ({
  AudioModule: { setAudioSessionOwner: audio.setSessionOwner },
  useAudioPlayer: () => audio.player,
  createAudioPlayer: () => audio.player,
  useAudioPlayerStatus: () => audio.status,
  setAudioModeAsync: audio.setAudioMode,
  setIsAudioActiveAsync: audio.setActive,
}));
vi.mock("@react-navigation/native", () => ({
  createNavigationContainerRef: () => ({ isReady: () => false }),
  useIsFocused: () => true,
  useNavigation: () => ({ navigate: audio.navigate }),
  useRoute: () => ({ name: "Thread", params: {} }),
  useFocusEffect: (callback: () => (() => void) | undefined) => useEffect(callback, [callback]),
}));
vi.mock("react-native", () => ({
  Keyboard: { addListener: () => ({ remove: () => undefined }) },
  Platform: { OS: "android", select: (values: { android?: unknown }) => values.android },
  StyleSheet: { create: (styles: unknown) => styles },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  Text: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => true,
    addEventListener: () => ({ remove() {} }),
  },
  View: ({ children, ref }: { children?: ReactNode; ref?: Ref<unknown> }) => {
    // The feed is 800 points tall.
    useImperativeHandle(ref, () => ({
      measureInWindow: (report: (x: number, y: number, width: number, height: number) => void) =>
        report(0, 0, 390, 800),
    }));
    return createElement("div", null, children);
  },
  ScrollView: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  Pressable: (props: {
    children?: ReactNode;
    onPress: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    accessibilityState?: { busy: boolean };
  }) =>
    createElement(
      "button",
      {
        onClick: props.onPress,
        disabled: props.disabled,
        "aria-label": props.accessibilityLabel,
        "aria-busy": props.accessibilityState?.busy,
      },
      props.children,
    ),
}));
vi.mock("../components/PierreEntryIcon", () => ({ PierreEntryIcon: () => null }));
vi.mock("../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
}));
vi.mock("../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../components/ui/Button", () => ({
  Button: (props: { label: string; onPress(): void; disabled?: boolean }) =>
    createElement("button", { onClick: props.onPress, disabled: props.disabled }, props.label),
}));
vi.mock("expo", () => ({
  requireNativeModule: () => ({ is24HourFormat: () => true }),
  useEvent: (_player: unknown, _event: unknown, initial: unknown) => initial,
  useReleasingSharedObjectWithLifecycle: (
    lifecycle: {
      factory: () => typeof audio.player;
      release: (player: typeof audio.player) => void;
    },
    dependencies: ReadonlyArray<unknown>,
  ) => {
    const player = useMemo(lifecycle.factory, dependencies);
    useEffect(() => () => lifecycle.release(player), [player]);
    return player;
  },
}));
vi.mock("expo-video", () => ({
  useVideoPlayer: () => audio.video,
  VideoView: () => null,
}));
vi.mock("../components/VideoThumbnailImage", () => ({ VideoThumbnailImage: () => null }));
vi.mock("../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../components/MediaActionsMenu", () => ({
  MediaActionsMenu: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../state/mediaActions", () => ({
  useMediaActions: () => ({ sharing: false, actions: [] }),
}));
vi.mock("./videoAudioSession", () => ({
  useMediaAudioSessionHold() {},
  useFullscreenVideoOpen: () => false,
}));
vi.mock("../state/assets", () => ({
  useNewSession() {},
  useRefreshAssetUrl: () => audio.refresh,
  useRefreshAssetUrlSuccess: () => async () => {
    const url = await audio.refresh();
    return url === null ? null : { url };
  },
  useAssetUrlState: () => ({ _tag: "Success", url: "https://example.com/clip.mp4" }),
  useImageAssetUrlState: () => ({ _tag: "Success", url: "https://example.com/clip.mp4" }),
  assetEnvironment: {},
}));
vi.mock("../features/threads/ThreadMarkdownVideo", async (importOriginal) => {
  const { createContext } = await import("react");
  const actual = await importOriginal<typeof import("../features/threads/ThreadMarkdownVideo")>();
  return {
    ...actual,
    ThreadMediaVisibleContext: createContext(true),
    ThreadMarkdownVideo: (props: Parameters<typeof actual.ThreadMarkdownVideo>[0]) =>
      createElement(actual.ThreadMarkdownVideo, { ...props, thumbnailVisible: true }),
  };
});

vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  executeAtomQuery: (...args: unknown[]) => audio.query(...args),
}));
vi.mock("../state/projects", () => ({
  projectEnvironment: {
    searchEntries: (input: unknown) => input,
    fileMetadata: (input: unknown) => input,
  },
}));
vi.mock("../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  return { serverEnvironment: { configValueAtom: () => noConfig } };
});
vi.mock("../state/session", () => ({
  readEnvironmentScope: () => true,
  usePreparedConnection: () => ({ _tag: "Some", value: { httpBaseUrl: "https://example.com" } }),
}));
vi.mock("../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../state/threads", () => ({ environmentThreadShells: {}, threadEnvironment: {} }));
vi.mock("../features/activity/NeedMark", () => ({ MessageNeedMark: () => null }));
vi.mock("../features/threads/useThreadChipIcons", () => ({ useThreadChipIcons: () => new Map() }));
vi.mock("../features/threads/useLiveThreadLinkLabels", () => ({
  useLiveThreadLinkLabels: (text: string) => text,
}));
vi.mock("../state/entities", () => ({
  useEnvironmentPreviewTunnelOff: () => false,
}));
vi.mock("../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));
vi.mock("../features/threads/useOpenThreadLink", () => ({ useOpenThreadLink: () => vi.fn() }));
vi.mock("../features/topicProjects/useOpenMentionedProject", () => ({
  useOpenMentionedProject: () => vi.fn(),
}));
vi.mock("../features/topicProjects/useTopicProjects", () => ({
  useThreadTopicProject: () => null,
}));
vi.mock("../features/threads/HandoffRequestCard", () => ({ HandoffRequestCard: () => null }));
vi.mock("../features/threads/useSeenMessages", () => ({ useSeenMessages: () => undefined }));
vi.mock("../features/threads/CaptainMessageThreads", () => ({
  CaptainMessageThreads: () => null,
}));
vi.mock("../state/use-thread-selection", () => ({
  useThreadSelection: () => ({ selectedThread: null }),
}));
vi.mock("../state/presentation", () => ({
  useEnvironmentPresentation: () => ({ isReady: true, presentation: null }),
  useEnvironmentConnection: () => ({ isReady: true, connection: null }),
}));
vi.mock("../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("../state/use-atom-command", () => ({}));
vi.mock("../state/v2-item-support", () => ({}));
vi.mock("../native/SelectableMarkdownText", () => ({
  SelectableMarkdownText: (props: {
    markdown: string;
    onLinkPress(href: string): void;
    renderImage?: MarkdownImageRenderer;
  }) => {
    const embeds = [...props.markdown.matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)];
    return createElement(
      "div",
      null,
      createElement("button", { onClick: () => props.onLinkPress("target.ts") }, props.markdown),
      embeds.map(([, alt, href], index) =>
        createElement(
          Fragment,
          // oxlint-disable-next-line react/no-array-index-key -- the mock's embeds never reorder
          { key: index },
          props.renderImage?.({ href: href!, alt: alt!, title: null }),
        ),
      ),
    );
  },
}));
const feedList = vi.hoisted(() => ({
  /** What the feed does with its list, in order. Null leaves the list without a handle. */
  log: null as string[] | null,
  onReady: undefined as (() => void) | undefined,
  onItemSizeChanged: undefined as ((info: { itemKey: string; size: number }) => void) | undefined,
  onScrollBeginDrag: undefined as ((event: unknown) => void) | undefined,
  onScrollEndDrag: undefined as ((event: unknown) => void) | undefined,
  onScroll: undefined as ((event: unknown) => void) | undefined,
  scroll: 0,
  maxScroll: 0,
  /** What is on screen, a line about work first. */
  rows: [] as { readonly type: string; readonly id: string }[],
  /** Where the message a jump lands on is in the feed. */
  message: { top: 3_000, height: 100 },
  /** Native measurements that have yet to answer. */
  holdMeasure: false,
  held: [] as (() => void)[],
  /** A scroll to a row that never reports that it is there. */
  neverArrives: false,
  isAtEnd: true,
  /** The room the feed keeps below a row, so that it can rest high in the chat. */
  room: undefined as
    | { anchorIndex: number; anchorOffset: number; onSizeChanged?: (size: number) => void }
    | undefined,
}));
vi.mock("@legendapp/list/keyboard", () => ({
  KeyboardAwareLegendList: (props: {
    data: ThreadFeedEntry[];
    renderItem(info: { item: ThreadFeedEntry; index: number }): ReactNode;
    ref?: (list: unknown) => void;
    style?: { opacity?: number };
    maintainScrollAtEnd?: unknown;
    anchoredEndSpace?: typeof feedList.room;
    onReady?: () => void;
    onItemSizeChanged?: typeof feedList.onItemSizeChanged;
    onScrollBeginDrag?: typeof feedList.onScrollBeginDrag;
    onScrollEndDrag?: typeof feedList.onScrollEndDrag;
    onScroll?: typeof feedList.onScroll;
  }) => {
    if (feedList.log !== null) {
      feedList.rows = [{ type: "run-fold", id: "worked" }, ...props.data];
      feedList.onReady = props.onReady;
      feedList.onItemSizeChanged = props.onItemSizeChanged;
      feedList.onScrollBeginDrag = props.onScrollBeginDrag;
      feedList.onScrollEndDrag = props.onScrollEndDrag;
      feedList.onScroll = props.onScroll;
      feedList.room = props.anchoredEndSpace;
      const seen = `${props.style?.opacity === 0 ? "hidden" : "shown"}${props.maintainScrollAtEnd === false ? "" : ", follows the end"}`;
      if (feedList.log.at(-1) !== seen) feedList.log.push(seen);
    }
    const [handle] = useState(() => ({
      getState: () => ({
        isAtEnd: feedList.isAtEnd,
        isFollowingEnd: true,
        distanceFromEnd: Math.max(0, feedList.maxScroll - feedList.scroll),
        scroll: feedList.scroll,
        data: feedList.rows,
        start: 0,
        end: feedList.rows.length - 1,
        listen: () => () => {},
        listenToPosition: () => () => {},
      }),
      reportContentInset: () => {},
      cancelScroll: () => {},
      anchorVisibleContent: (at?: { key: string }) =>
        void feedList.log?.push(`holds ${at?.key ?? "the first row"}`),
      scrollToIndex: async ({ index, animated }: { index: number; animated: boolean }) => {
        feedList.log?.push(`${animated ? "scrolls" : "jumps"} to ${index}`);
        if (feedList.neverArrives) await new Promise(() => {});
      },
      scrollToOffset: async ({ offset, animated }: { offset: number; animated: boolean }) => {
        feedList.scroll = offset;
        if (animated) feedList.log?.push(`scrolls to offset ${offset}`);
      },
    }));
    const { ref } = props;
    useEffect(() => {
      if (feedList.log !== null) ref?.(handle);
    });
    return props.data.map((item, index) =>
      createElement("div", { key: item.id }, props.renderItem({ item, index })),
    );
  },
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: { dismiss: vi.fn(), isVisible: () => false },
  KeyboardEvents: { addListener: () => ({ remove: () => {} }) },
}));
vi.mock("react-native-nitro-modules", () => ({
  NitroModules: { hasHybridObject: () => false },
}));
vi.mock("@legendapp/list/react-native", () => ({
  useViewabilityAmount: (callback: (token: { sizeVisible: number }) => void) =>
    useEffect(() => callback({ sizeVisible: 1 }), [callback]),
}));
vi.mock("react-native-reanimated", () => {
  const transition = { delay: () => transition, duration: () => transition };
  return {
    default: { View: ({ children }: { children?: ReactNode }) => children },
    FadeIn: transition,
    FadeInDown: transition,
    FadeInUp: transition,
    useAnimatedReaction: (
      read: () => unknown,
      react: (value: unknown, previous: unknown) => void,
    ) => {
      const previous = useRef<unknown>(null);
      useEffect(() => {
        const value = read();
        react(value, previous.current);
        previous.current = value;
      });
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo/fetch", () => ({}));
vi.mock("react-native-svg", () => ({}));
vi.mock("uniwind", () => ({}));
vi.mock("../components/ui/Dialog", () => ({}));
vi.mock("../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label, onPress }: { label: string; onPress(): void }) =>
    createElement("button", { onClick: onPress }, label),
}));
vi.mock("../components/ui/NativePresentation", () => ({
  PresentationSource: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../components/ui/Menu", () => ({
  Menu: ({ children }: { children?: ReactNode }) => children,
}));
function previewPath(item: FilePreviewItem) {
  return "resource" in item && "path" in item.resource ? item.resource.path : null;
}

vi.mock("../components/ui/FilePreviewModal", () => ({
  FilePreviewModal: ({ source }: { source: FilePreviewSource | null }) =>
    source
      ? createElement("div", {
          "data-file-preview": source.name,
          "data-selected-path": previewPath(source),
          "data-gallery": JSON.stringify(source.gallery?.map(previewPath)),
        })
      : null,
}));
vi.mock("../components/ui/Toast", () => ({ Toast: () => null }));
vi.mock("../components/ui/VideoPreviewModal", () => ({ VideoPreviewModal: () => null }));
vi.mock("../components/ComposerContextSheet", () => ({}));
vi.mock("../native/useOpenPullRequest", () => ({ useOpenPullRequest: () => vi.fn() }));
vi.mock("../native/useMarkdownImageSource", () => ({ useMarkdownImageSource: () => vi.fn() }));
vi.mock("../native/useEnrichedLinkVariants", () => ({
  enrichedThreadLinkCustomization: () => undefined,
  enrichedContextLinkCustomization: () => undefined,
  withChipIcon: (value: unknown) => value,
}));
vi.mock("../native/NativeScrollViewMarker", () => ({
  NativeScrollViewMarker: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../native/NativeWorkspaceColumns", () => ({
  useNativeWorkspaceColumnsSupported: () => false,
}));
vi.mock("../native/native-layout-metrics", () => ({
  useDeviceType: () => "phone",
  useNativeColumnLayoutMetrics: () => null,
}));
vi.mock("../features/layout/workspace-content-width", () => ({
  useWorkspaceSettledContentWidth: () => null,
}));
vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    appearance: { baseFontSize: 14 },
    themeAppearance: "dark",
    fontFamilies: { regular: "System", medium: "System", bold: "System" },
    monoFontFamily: "ui-monospace",
  }),
}));
vi.mock("./useUniwindTheme", () => ({
  useUniwindTheme: () => new Proxy({}, { get: () => "#000000" }),
}));
vi.mock("./composerContextClipboard", () => ({}));
vi.mock("./copyTextWithHaptic", () => ({}));
vi.mock("./openExternalUrl", () => ({}));
vi.mock("./attachmentDownload", () => ({}));
vi.mock("./uuid", () => ({}));
vi.mock("../features/threads/thread-context-divider", () => ({}));
vi.mock("../features/threads/thread-handoff-row", () => ({ ThreadModelSwitchNote: () => null }));
vi.mock("../features/threads/ThreadGuestShareBar", () => ({ useThreadGuestShare: () => null }));
vi.mock("../features/threads/SecretRequestCard", () => ({}));
vi.mock("../features/threads/LinkRequestCard", () => ({ LinkRequestCard: () => null }));
vi.mock("../features/threads/worktree-setup-card", () => ({}));
vi.mock("../features/threads/CopyTextButton", () => ({ CopyTextButton: () => null }));
vi.mock("../features/threads/thread-work-log", () => ({ THREAD_DISCLOSURE_TRANSITION_MS: 100 }));
vi.mock("../features/threads/thread-subagent-group", () => ({ ThreadSubagentGroup: () => null }));
vi.mock("../features/threads/CollapsibleUserMessageBody", () => ({
  CollapsibleUserMessageBody: (props: { children: ReactNode }) => props.children,
}));
vi.mock("../features/threads/HtmlRenderWebView", () => ({}));
vi.mock("react-native-worklets", () => ({ scheduleOnRN: (run: () => void) => run() }));
vi.mock("../features/threads/JumpHighlight", () => ({
  JumpHighlight: ({ onShown }: { onShown: (measure: MeasureInWindow) => void }) => {
    const [shown] = useState(() => onShown);
    useEffect(() => {
      shown((report) => {
        const answer = () => {
          const { top, height } = feedList.message;
          report({ top: top - feedList.scroll, height });
        };
        if (feedList.holdMeasure) feedList.held.push(answer);
        else answer();
      });
    }, [shown]);
    return null;
  },
}));
vi.mock("../features/threads/McpAppWebView", () => ({}));
vi.mock("../features/layout/AdaptiveWorkspaceLayout", () => ({
  useWorkspacePaneState: () => ({ fileInspector: { supported: false } }),
}));
vi.mock("../features/threads/thread-workflow-opening", () => ({ useWorkflowOpening: () => null }));
vi.mock("../features/threads/useFileChipShare", () => ({ useFileChipShare: () => vi.fn() }));
vi.mock("../features/threads/ZoomableImagePressable", async () => {
  const { Pressable } = await import("react-native");
  return { ZoomableImagePressable: Pressable };
});
vi.mock("../features/review/ReviewCommentCard", () => ({ useReviewCommentColors: () => ({}) }));
vi.mock("../features/prompt-links/prompt-link-actions", () => ({}));
vi.mock("@react-navigation/elements", async () => {
  const { createContext } = await import("react");
  return { HeaderHeightContext: createContext(0) };
});

describe("ThreadInlineFilePreview playback", () => {
  let root: ReturnType<typeof createRoot> | undefined;
  beforeEach(() => {
    audio.sessionOwned = false;
    audio.setSessionOwner.mockImplementation((owned) => {
      audio.sessionOwned = owned;
    });
    audio.player.pause.mockReset();
    audio.enabled = true;
    audio.setActive.mockImplementation(async (enabled) => {
      audio.enabled = enabled;
    });
    // Expo's play() silently does nothing while its global gate is disabled.
    audio.player.play.mockImplementation(() => {
      if (audio.enabled) audio.played();
    });
    audio.video.addListener.mockImplementation(
      (event: string, listener: (event: { isPlaying: boolean }) => void) => {
        if (event === "playbackRequestedChange") {
          const requestListener = listener as unknown as (event: {
            isPlaybackRequested: boolean;
          }) => void;
          audio.videoRequestListeners.add(requestListener);
          return { remove: () => audio.videoRequestListeners.delete(requestListener) };
        }
        if (event === "statusChange") {
          const statusListener = listener as unknown as (event: { status: string }) => void;
          audio.videoStatusListeners.add(statusListener);
          return { remove: () => audio.videoStatusListeners.delete(statusListener) };
        }
        if (event === "playToEnd") {
          const endListener = listener as unknown as () => void;
          audio.videoEndListeners.add(endListener);
          return { remove: () => audio.videoEndListeners.delete(endListener) };
        }
        audio.videoListeners.add(listener);
        return { remove: () => audio.videoListeners.delete(listener) };
      },
    );
    audio.video.play.mockImplementation(() => {
      audio.video.playing = true;
      audio.video.playbackRequested = true;
      for (const listener of audio.videoRequestListeners) listener({ isPlaybackRequested: true });
      for (const listener of audio.videoListeners) listener({ isPlaying: audio.video.playing });
    });
    audio.video.pause.mockImplementation(() => {
      const wasRequested = audio.video.playbackRequested;
      const wasPlaying = audio.video.playing;
      audio.video.playbackRequested = false;
      audio.video.playing = false;
      if (wasRequested) {
        for (const listener of audio.videoRequestListeners)
          listener({ isPlaybackRequested: false });
      }
      if (wasPlaying) {
        for (const listener of audio.videoListeners) listener({ isPlaying: false });
      }
    });
  });
  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    vi.clearAllMocks();
    audio.refresh.mockReset();
    audio.setAudioMode.mockReset();
    audio.setActive.mockReset();
    audio.video.status = "readyToPlay";
    audio.status = {
      playing: false,
      isLoaded: false,
      error: null,
      didJustFinish: false,
      currentTime: 0,
      duration: 10,
      isBuffering: false,
    };
  });

  it("plays inline, opens the file viewer, and yields viewer playback to recording", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    audio.status = { ...audio.status, isLoaded: true };
    const container = document.createElement("div");
    root = createRoot(container);
    const openViewer = () =>
      root!.render(
        createElement(AudioFilePreview, {
          uri: "https://example.com/sound.mp3",
          environmentId: null,
          onRetry() {},
        }),
      );
    await act(async () =>
      root!.render(
        createElement(ThreadInlineFilePreview, {
          source: { kind: "document", name: "sound.mp3", uri: "https://example.com/sound.mp3" },
          onOpen: openViewer,
        }),
      ),
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Play audio"]')!.click(),
    );
    expect(audio.played).toHaveBeenCalledOnce();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Open sound.mp3"]')!.click(),
    );
    expect(audio.enabled).toBe(true);
    const play = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Play",
    )!;
    await act(async () => play.click());
    expect(audio.played).toHaveBeenCalledTimes(2);
    audio.player.pause.mockClear();
    let recording!: ReturnType<typeof acquireAudioSession>;
    await act(async () => {
      recording = acquireAudioSession("recording");
    });
    expect(audio.player.pause).toHaveBeenCalledOnce();
    await activateAudioSession(recording);
    await act(async () => play.click());
    expect(audio.played).toHaveBeenCalledTimes(2);
    await releaseAudioSession(recording);
    await act(async () => play.click());
    expect(audio.played).toHaveBeenCalledTimes(3);
    expect(audio.enabled).toBe(true);
  });

  it("keeps thread video playback and native controls working after audio releases", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const recording = acquireAudioSession("recording");
    await activateAudioSession(recording);
    await releaseAudioSession(recording);
    const modes = audio.setAudioMode.mock.calls.length;
    const activations = audio.setActive.mock.calls.length;
    const container = document.createElement("div");
    root = createRoot(container);
    await act(async () =>
      root!.render(
        createElement(MediaVideoPlayer, {
          uri: "https://example.com/clip.mp4",
          name: "clip.mp4",
          thumbnailKey: "clip",
          expanded: true,
          autoPlay: true,
        }),
      ),
    );
    expect(audio.video.playing).toBe(true);
    expect(audio.setAudioMode).toHaveBeenCalledTimes(modes);
    expect(audio.setActive).toHaveBeenCalledTimes(activations);
    audio.video.pause();
    audio.video.play();
    expect(audio.video.playing).toBe(true);
    const takeover = acquireAudioSession("recording");
    expect(audio.video.playing).toBe(false);
    await activateAudioSession(takeover);
    audio.video.play();
    expect(audio.video.playing).toBe(false);
    await releaseAudioSession(takeover);
    audio.video.play();
    expect(audio.video.playing).toBe(true);
    await act(async () => root!.unmount());
    root = undefined;
    expect(audio.video.playing).toBe(false);
  });

  it("keeps a started inline audio player mounted when its row scrolls out of view", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    audio.status = { ...audio.status, isLoaded: true };
    const container = document.createElement("div");
    root = createRoot(container);
    const retainRow = vi.fn();
    const render = (visible: boolean) =>
      root!.render(
        createElement(
          ThreadMediaRetainContext,
          { value: retainRow },
          createElement(
            ThreadMediaVisibleContext,
            { value: visible },
            createElement(ThreadInlineFilePreview, {
              source: { kind: "document", name: "sound.mp3", uri: "https://example.com/sound.mp3" },
              onOpen() {},
            }),
          ),
        ),
      );
    await act(async () => render(true));
    const playButton = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Play audio"]');
    const pauseButton = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Pause audio"]');
    expect(playButton()).not.toBeNull();
    // An idle preview still unmounts off-screen, so off-screen rows stay cheap.
    await act(async () => render(false));
    expect(playButton()).toBeNull();
    await act(async () => render(true));
    await act(async () => playButton()!.click());
    expect(audio.player.play).toHaveBeenCalledOnce();
    expect(pauseButton()).not.toBeNull();
    // The feed list recycles rows beyond its draw distance, so the row itself is pinned too.
    expect(retainRow).toHaveBeenLastCalledWith(true);
    audio.player.release.mockClear();
    audio.player.pause.mockClear();
    // Scrolling the playing chip out of view (or a new reply pushing it out)
    // must not unmount it: unmounting disposes the native player mid-playback.
    await act(async () => render(false));
    expect(pauseButton()).not.toBeNull();
    expect(audio.player.release).not.toHaveBeenCalled();
    expect(audio.player.pause).not.toHaveBeenCalled();
    // Once playback finishes, the off-screen preview can unmount again.
    audio.status = { ...audio.status, didJustFinish: true, currentTime: 10 };
    await act(async () => render(false));
    expect(pauseButton()).toBeNull();
    expect(playButton()).toBeNull();
    expect(audio.player.release).toHaveBeenCalledOnce();
    expect(retainRow).toHaveBeenLastCalledWith(false);
  });
});

describe("PDF preview detection", () => {
  it.each([
    [{ name: "download", mimeType: "APPLICATION/PDF; charset=binary" }, true],
    [{ name: "https://example.com/report.pdf?signature=abc#page=2" }, true],
  ])("classifies %j as %s", (file, expected) => {
    expect(isPdfFile(file)).toBe(expected);
  });
});

describe("inline file previews", () => {
  it.each([
    [{ name: "sound.MP3" }, "audio"],
    [{ name: "sound", mimeType: "audio/wav" }, "audio"],
    [{ name: "file.zip" }, null],
  ])("classifies %j as %s", (file, expected) => {
    expect(inlineFilePreviewKind(file)).toBe(expected);
  });
});

describe("ThreadFeed previews", () => {
  it("opens a tapped workspace image on its own gallery page, in message order", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const threadId = ThreadId.make("thread-1");
    const messageId = MessageId.make("message-1");
    const timestamp = "2026-10-20T00:00:00.000Z";
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          createElement(ThreadFeed, {
            environmentId: EnvironmentId.make("environment-1"),
            threadId,
            detailRef: null,
            threadTitle: "preview",
            workspaceRoot: "/repo",
            feed: [
              {
                type: "message",
                id: messageId,
                createdAt: timestamp,
                message: {
                  id: messageId,
                  role: "assistant",
                  text: "![Red](./red.png)\n\n![Blue](./blue.png)",
                  attachments: [],
                  createdAt: timestamp,
                  updatedAt: timestamp,
                  runId: null,
                  streaming: false,
                  visibility: "local",
                  sourceThreadId: threadId,
                },
              },
            ],
            queuedMessages: [],
            dispatchingMessageId: null,
            onEditPendingMessage: null,
            contentPresentation: { kind: "ready" },
            latestRun: null,
            activeWorkStartedAt: null,
            listRef: { current: null },
            freeze: { value: false } as Parameters<typeof ThreadFeed>[0]["freeze"],
            contentInsetEndAdjustment: { value: 0 } as Parameters<
              typeof ThreadFeed
            >[0]["contentInsetEndAdjustment"],
            anchorMessageId: null,
            keyboardOffset: 0,
          }),
        ),
      );
      await act(async () =>
        container.querySelector<HTMLButtonElement>(`[aria-label="Red"]`)!.click(),
      );
      const preview = container.querySelector("[data-file-preview]");
      expect(preview?.getAttribute("data-selected-path")).toBe("/repo/./red.png");
      expect(preview?.getAttribute("data-gallery")).toBe(
        JSON.stringify(["/repo/./red.png", "/repo/./blue.png"]),
      );
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("shows the beginning of long messages and stops at the real end for the newest one", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const threadId = ThreadId.make("thread-jump");
    const timestamp = "2026-10-20T00:00:00.000Z";
    const chat = Array.from({ length: 6 }, (_, index) => {
      const id = MessageId.make(`message-${index}`);
      return {
        type: "message" as const,
        id,
        createdAt: timestamp,
        message: {
          id,
          role: "user" as const,
          text: `Message ${index}`,
          attachments: [],
          createdAt: timestamp,
          updatedAt: timestamp,
          runId: null,
          streaming: false,
          visibility: "local" as const,
          sourceThreadId: threadId,
        },
      };
    });
    const root = createRoot(document.createElement("div"));
    const listRef = { current: null };
    const show = (
      feed: ReadonlyArray<ThreadFeedEntry>,
      jump: Partial<Parameters<typeof ThreadFeed>[0]>,
    ) =>
      act(async () =>
        root.render(
          createElement(ThreadFeed, {
            environmentId: EnvironmentId.make("environment-1"),
            threadId,
            detailRef: null,
            threadTitle: "jump",
            feed,
            queuedMessages: [],
            dispatchingMessageId: null,
            onEditPendingMessage: null,
            contentPresentation: { kind: "ready" },
            latestRun: null,
            activeWorkStartedAt: null,
            listRef,
            freeze: { value: false } as Parameters<typeof ThreadFeed>[0]["freeze"],
            contentInsetEndAdjustment: { value: 0, get: () => 0 } as Parameters<
              typeof ThreadFeed
            >[0]["contentInsetEndAdjustment"],
            anchorMessageId: null,
            keyboardOffset: 0,
            ...jump,
          }),
        ),
      );
    const log: string[] = [];
    feedList.log = log;
    feedList.scroll = 9_000;
    const covered = (value: number) => ({
      jumpEndInset: { value, get: () => value } as NonNullable<
        Parameters<typeof ThreadFeed>[0]["jumpEndInset"]
      >,
    });
    /** From the top of the 800 points of the feed to where the message starts. */
    const startsAt = () => feedList.message.top - feedList.scroll;
    const rest = MESSAGE_JUMP_REST;
    try {
      // The end of the chat is there; the message still loads.
      await show(chat.slice(4), { jumpPending: true });
      await act(async () => feedList.onReady?.());
      expect(log.filter((entry) => entry.startsWith("shown"))).toEqual([]);
      const landed = vi.fn();
      await show(chat, {
        jumpPending: true,
        jumpToMessageId: MessageId.make("message-1"),
        onJumpedToMessage: landed,
        ...covered(200),
      });
      expect(landed).toHaveBeenCalledOnce();
      await show(chat, { jumpPending: false, ...covered(200) });
      await vi.waitFor(() => expect(log.at(-1)).toBe("shown"));
      expect(log.indexOf("jumps to 1")).toBeGreaterThan(-1);
      expect(log.findIndex((entry) => entry.startsWith("shown"))).toBeGreaterThan(
        log.indexOf("jumps to 1"),
      );
      expect(log.filter((entry) => entry.startsWith("scrolls"))).toEqual([]);
      expect(startsAt()).toBe(rest);
      expect(feedList.room).toBeUndefined();

      // The message it replies to appears above the composer, then a picture in the message makes it
      // longer than the screen: it still shows from its start.
      await show(chat, covered(260));
      expect(startsAt()).toBe(rest);
      feedList.message = { top: 3_000, height: 2_000 };
      await act(async () => feedList.onItemSizeChanged?.({ itemKey: "message-1", size: 2_000 }));
      expect(startsAt()).toBe(rest);

      // The screen knows of a message whose row is not here yet: it lands with the row.
      feedList.scroll = 9_000;
      const late = { jumpToMessageId: MessageId.make("message-2"), onJumpedToMessage: vi.fn() };
      await show(chat.slice(4), { ...late, ...covered(200) });
      expect(late.onJumpedToMessage).not.toHaveBeenCalled();
      // The list scrolls there without ever saying so.
      feedList.neverArrives = true;
      await show(chat, { ...late, ...covered(200) });
      expect(log.at(-1)).toBe("jumps to 2");
      await vi.waitFor(() => expect(late.onJumpedToMessage).toHaveBeenCalledOnce(), 4_000);
      feedList.neverArrives = false;
      await show(chat, covered(200));
      await vi.waitFor(() => expect(startsAt()).toBe(rest));

      // The newest message ends at the composer. The list has just 80 points left to scroll.
      feedList.message = { top: 3000, height: 100 };
      feedList.maxScroll = 2500;
      feedList.scroll = 2420;
      await show(chat, {
        jumpToMessageId: MessageId.make("message-5"),
        jumpPending: true,
        ...covered(200),
      });
      await show(chat, covered(200));
      await vi.waitFor(() => expect(log.at(-1)).toBe("shown"));
      expect(feedList.room).toBeUndefined();
      expect(startsAt()).toBe(500);

      // An incoming message creates real room to scroll. Leave the reader at the old position.
      feedList.maxScroll += 500;
      await show(
        [
          ...chat,
          {
            ...chat[0]!,
            id: "message-6",
            message: { ...chat[0]!.message, id: MessageId.make("message-6") },
          },
        ],
        covered(200),
      );
      expect(startsAt()).toBe(500);
      // Following resumes only once the user reaches the end.
      const scrolled = {
        nativeEvent: {
          contentOffset: { y: feedList.scroll },
          contentSize: { height: 9_000 },
          layoutMeasurement: { height: 800 },
        },
      };
      const touch = () =>
        act(async () => {
          feedList.onScrollBeginDrag?.(scrolled);
          feedList.onScroll?.(scrolled);
          feedList.onScrollEndDrag?.(scrolled);
        });
      expect(feedList.room).toBeUndefined();
      await touch();
      await show(chat, covered(200));
      expect(log.at(-1)).toBe("shown");
      expect(startsAt()).toBe(500);
      await touch();
      expect(log.at(-1)).toBe("shown");
      feedList.isAtEnd = false;
      await touch();
      feedList.isAtEnd = true;
      await touch();
      expect(log.at(-1)).toBe("shown, follows the end");

      // Once the user scrolls, it is theirs, and so is a chat whose message still loads.
      const left = vi.fn();
      await show(chat, { onLeaveJump: left, ...covered(200) });
      await act(async () =>
        feedList.onScrollBeginDrag?.({ nativeEvent: { contentOffset: { y: feedList.scroll } } }),
      );
      expect(left).toHaveBeenCalledOnce();
      feedList.scroll = 1_000;
      await show(chat, covered(200));
      expect(feedList.scroll).toBe(1_000);

      // On to another chat while one still lands: that one shows, and nothing moves it.
      feedList.holdMeasure = true;
      await show(chat, {
        jumpPending: true,
        jumpToMessageId: MessageId.make("message-3"),
        ...covered(200),
      });
      await show(chat, { jumpPending: false, ...covered(200) });
      expect(log.at(-1)).toMatch(/^hidden/);
      const elsewhere = ThreadId.make("thread-elsewhere");
      feedList.maxScroll = 0; // The other chat fits without scrolling.
      await show(chat.slice(0, 2), { threadId: elsewhere, ...covered(200) });
      await act(async () => feedList.onReady?.());
      expect(log.at(-1)).toMatch(/^shown/);
      feedList.scroll = 40;
      await act(async () => feedList.held.splice(0).forEach((report) => report()));
      expect(feedList.scroll).toBe(40);
      // Back in the first one, which never finished landing, it is a chat like any other.
      await show(chat, covered(200));
      await act(async () => feedList.onReady?.());
      expect(log.at(-1)).toMatch(/^shown/);
      expect(feedList.held).toEqual([]);
      expect(feedList.scroll).toBe(40);
    } finally {
      feedList.log = null;
      feedList.maxScroll = 0;
      await act(async () => root.unmount());
    }
  });

  it("moves nothing on its own while the user scrolls on from a message, or as the chat takes over", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const threadId = ThreadId.make("thread-jump-scroll");
    const timestamp = "2026-10-20T00:00:00.000Z";
    const chat = Array.from({ length: 6 }, (_, index) => {
      const id = MessageId.make(`message-${index}`);
      return {
        type: "message" as const,
        id,
        createdAt: timestamp,
        message: {
          id,
          role: "user" as const,
          text: `Message ${index}`,
          attachments: [],
          createdAt: timestamp,
          updatedAt: timestamp,
          runId: null,
          streaming: false,
          visibility: "local" as const,
          sourceThreadId: threadId,
        },
      };
    });
    const root = createRoot(document.createElement("div"));
    const listRef = { current: null };
    const show = (
      feed: ReadonlyArray<ThreadFeedEntry>,
      jump: Partial<Parameters<typeof ThreadFeed>[0]>,
    ) =>
      act(async () =>
        root.render(
          createElement(ThreadFeed, {
            environmentId: EnvironmentId.make("environment-1"),
            threadId,
            detailRef: null,
            threadTitle: "jump",
            feed,
            queuedMessages: [],
            dispatchingMessageId: null,
            onEditPendingMessage: null,
            contentPresentation: { kind: "ready" },
            latestRun: null,
            activeWorkStartedAt: null,
            listRef,
            freeze: { value: false } as Parameters<typeof ThreadFeed>[0]["freeze"],
            contentInsetEndAdjustment: { value: 0, get: () => 0 } as Parameters<
              typeof ThreadFeed
            >[0]["contentInsetEndAdjustment"],
            anchorMessageId: null,
            keyboardOffset: 0,
            ...jump,
          }),
        ),
      );
    const log: string[] = [];
    feedList.log = log;
    feedList.scroll = 9_000;
    feedList.holdMeasure = false;
    feedList.message = { top: 3_000, height: 100 };
    const event = () => ({
      nativeEvent: {
        contentOffset: { y: feedList.scroll },
        contentSize: { height: 9_000 },
        layoutMeasurement: { height: 800 },
      },
    });
    const hold = { current: null as ThreadFeedJumpHold | null };
    const moving: boolean[] = [];
    const opened = {
      jumpHoldRef: hold,
      leadsFromAbove: true,
      onMovingChange: (isMoving: boolean) => void moving.push(isMoving),
    };
    try {
      await show(chat.slice(1, 4), {
        ...opened,
        jumpPending: true,
        jumpToMessageId: MessageId.make("message-2"),
      });
      await act(async () => feedList.onReady?.());
      await show(chat.slice(1, 4), opened);
      await vi.waitFor(() => {
        expect(log.at(-1)).toBe("shown");
        expect(feedList.scroll).toBe(3_000 - MESSAGE_JUMP_REST);
      });

      // A finger on the feed counts as moving for as long as it rests there.
      vi.useFakeTimers();
      await act(async () => feedList.onScrollBeginDrag?.(event()));
      for (let step = 0; step < 5; step += 1) {
        feedList.scroll += 40;
        await act(async () => feedList.onScroll?.(event()));
      }
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(moving.at(-1)).toBe(true);
      await act(async () => feedList.onScrollEndDrag?.(event()));
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(moving.at(-1)).toBe(false);

      const before = log.length;
      hold.current?.keepPlace();
      await show(chat, { jumpHoldRef: hold });
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(feedList.scroll).toBe(3_200 - MESSAGE_JUMP_REST);
      // No jump or scroll, and what arrives at the end does not pull the user along.
      expect(new Set(log.slice(before))).toEqual(new Set(["holds message-1", "shown"]));
    } finally {
      vi.useRealTimers();
      feedList.log = null;
      await act(async () => root.unmount());
    }
  });
});
