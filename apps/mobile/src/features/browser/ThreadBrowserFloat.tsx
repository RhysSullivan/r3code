import { useIsScreenShown } from "../../native/useIsScreenShown";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { previewPdfAssetUrl } from "@t3tools/shared/preview";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { useAppForeground } from "../../lib/appState";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { browserTabTitle } from "./browserTabs";
import { PreviewStreamWebView } from "./PreviewStreamWebView";
import { useThreadServerBrowserTabs } from "../../state/preview";
import { usePreparedConnection } from "../../state/session";

const PLAYER_LONG_SIDE = 184;
const PLAYER_ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);
const PLAYER_EXITING = FadeOut.duration(120).reduceMotion(ReduceMotion.System);

export function ThreadBrowserFloat(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Whether the environment serves browser tabs. */
  readonly enabled: boolean;
  readonly top: number;
  readonly onOpen: (tabId: string) => void;
}) {
  // Read here rather than by the thread screen, so a list read re-renders only the float.
  const { tabs, loaded } = useThreadServerBrowserTabs(props);
  const [tabId, setTabId] = useState<string | null>(null);
  const [heldTabId, setHeldTabId] = useState<string | null>(null);
  // The reveal requests already seen, so only a tab revealed after the first
  // list pops the player.
  const [seen, setSeen] = useState<{
    readonly tabs: ReadonlyArray<PreviewSessionSnapshot>;
    readonly reveals: ReadonlyMap<string, string | undefined>;
  } | null>(null);
  if (loaded && seen?.tabs !== tabs) {
    setSeen({
      tabs,
      reveals: new Map(tabs.map((tab) => [tab.tabId, tab.revealRequest?.id])),
    });
    const previous = seen?.reveals;
    // One that waits for the user opens where they can act, also when they only now come here.
    const held = tabs.findLast(
      (tab) => tab.userHold !== undefined && !previous?.has(tab.tabId) && tab.tabId !== heldTabId,
    );
    if (held !== undefined) setHeldTabId(held.tabId);
    const opened =
      previous === undefined
        ? undefined
        : tabs.findLast(
            (tab) =>
              tab.userHold === undefined &&
              tab.reveal === true &&
              (tab.revealRequest
                ? previous.get(tab.tabId) !== tab.revealRequest.id
                : !previous.has(tab.tabId)),
          );
    if (opened !== undefined) setTabId(opened.tabId);
  }
  const focused = useIsScreenShown();
  const foreground = useAppForeground();
  const tab = tabs.find((entry) => entry.tabId === tabId) ?? null;
  const onOpen = props.onOpen;
  const showHeld = useEffectEvent((held: string) => onOpen(held));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigation is outside React; each held tab opens once
  useEffect(() => {
    if (heldTabId !== null) showHeld(heldTabId);
  }, [heldTabId]);
  const open = () => {
    if (tabId === null) return;
    setTabId(null);
    onOpen(tabId);
  };
  const close = () => setTabId(null);
  if (!tab || !focused) return null;
  return (
    <FloatingBrowserPlayer
      environmentId={props.environmentId}
      threadId={props.threadId}
      tab={tab}
      live={foreground}
      top={props.top}
      onOpen={open}
      onClose={close}
    />
  );
}

function FloatingBrowserPlayer(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tab: PreviewSessionSnapshot;
  readonly live: boolean;
  readonly top: number;
  readonly onOpen: () => void;
  readonly onClose: () => void;
}) {
  const { themeVariables } = useAppearancePreferences();
  const gt = useGT();
  const resolveMessage = useMessages();
  const prepared = usePreparedConnection(props.environmentId);
  const httpBaseUrl = Option.isSome(prepared) ? prepared.value.httpBaseUrl : null;
  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null);
  const aspect = Math.min(Math.max(viewport ? viewport.width / viewport.height : 16 / 10, 0.5), 2);
  const width = aspect >= 1 ? PLAYER_LONG_SIDE : Math.round(PLAYER_LONG_SIDE * aspect);
  const height = Math.round(width / aspect);
  const background = themeVariables["--color-sheet-solid"];
  return (
    <Animated.View
      entering={PLAYER_ENTERING}
      exiting={PLAYER_EXITING}
      className="absolute right-3 z-30 overflow-hidden rounded-2xl border border-border shadow-md shadow-black/20"
      style={{ top: props.top, width, height, backgroundColor: background }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open browser, ${{ title: browserTabTitle(props.tab, resolveMessage) }}`}
        accessibilityHint={gt`Opens the browser tab full screen`}
        onPress={props.onOpen}
        className="flex-1"
      >
        <View pointerEvents="none" className="flex-1">
          <PreviewStreamWebView
            environmentId={props.environmentId}
            threadId={props.threadId}
            tabId={props.tab.tabId}
            pdfUri={
              props.tab.navStatus._tag === "Success"
                ? previewPdfAssetUrl(props.tab.navStatus.url, httpBaseUrl)
                : null
            }
            interactive={false}
            background={background}
            compact
            paused={!props.live}
            onViewport={setViewport}
            onGone={props.onClose}
          />
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Close floating preview`}
        hitSlop={8}
        onPress={props.onClose}
        className="absolute right-1.5 top-1.5 size-6 items-center justify-center rounded-full bg-black/55"
      >
        <SymbolView name="xmark" size={11} tintColor="#ffffff" type="monochrome" />
      </Pressable>
    </Animated.View>
  );
}
