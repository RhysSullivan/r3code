import { useCallback, useEffect, useSyncExternalStore } from "react";

import { useIsFocused } from "../../lib/screenState.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { createAudioPlayer } from "../../ui/AudioPlayer.ts";
import { claimMediaPlayback } from "../files/mediaPlayback.ts";
import { createMessageAudioPlayback } from "./messageAudioPlayback.logic.ts";

const playback = createMessageAudioPlayback(createAudioPlayer);
let stopWatching: (() => void) | undefined;

export function useMessageAudio(key: string) {
  const subscribe = useCallback((listener: () => void) => playback.subscribe(key, listener), [key]);
  return useSyncExternalStore(subscribe, () => playback.get(key));
}

export function toggleMessageAudio(key: string, resolveUrl: () => Promise<string | null>): void {
  // Like apps/mobile's audio session: a clip pauses once the app is no longer in front, or
  // something else starts to play.
  stopWatching ??= onAppStateChange((state) => {
    if (state !== "active") playback.pause();
  });
  if (!playback.get(key).playing) claimMediaPlayback(playback.pause);
  playback.toggle(key, resolveUrl);
}

export function pauseMessageAudio(): void {
  playback.pause();
}

/** Stops the clips of a chat when its screen is left. */
export function useStopMessageAudioOnLeave(): void {
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) return;
    return () => {
      stopWatching?.();
      stopWatching = undefined;
      playback.stop();
    };
  }, [focused]);
}
