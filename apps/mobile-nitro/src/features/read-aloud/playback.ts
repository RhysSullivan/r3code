import {
  appleSystemSpeechRate,
  createEnvironmentReadAloud,
  createEnvironmentSpeakMath,
  createReadAloudController,
  createSystemSpeech,
  type SpeechPlayback,
} from "@t3tools/client-runtime/read-aloud";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { SpeechSynthesizer, type SpeechVoice } from "app-t3uikit";
import * as Option from "effect/Option";

import { currentFormattingLocale, m } from "../../i18n/messages.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { randomUUID } from "../../platform/native.ts";
import { hasNative, nativeClass } from "../../lib/nativeParts.ts";
import { readPreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { runSpeech } from "../../state/voice.ts";
import { createAudioPlayer, type AudioPlayerStatus } from "../../ui/AudioPlayer.ts";
import { discardDownload, downloadToFile } from "../files/fileDownloads.ts";
import { claimMediaPlayback } from "../files/mediaPlayback.ts";
import { capturesAudio, globalVoiceSession } from "../voice/voiceSession.ts";

/** The id under which message `messageId` of a chat is read aloud. */
export const readAloudId = ({ environmentId, threadId }: ScopedThreadRef, messageId: string) =>
  `${environmentId}:${threadId}:${messageId}`;

const isRecording = () => capturesAudio(globalVoiceSession.getSnapshot().state.phase);
const pauseReading = () => readAloudController.pause();

function pauseInBackground(settings: ReadAloudSettings) {
  const shouldPause = !settings.backgroundPlayback && currentAppState() !== "active";
  if (shouldPause) pauseReading();
  return shouldPause;
}

/** Pauses when the app leaves the foreground, unless it may read on there, and for a recording. */
function watchInterruptions(settings: ReadAloudSettings) {
  const stopWatchingApp = onAppStateChange((state) => {
    if (!settings.backgroundPlayback && state !== "active") pauseReading();
  });
  const stopWatchingVoice = globalVoiceSession.subscribe(() => {
    if (isRecording()) pauseReading();
  });
  return () => {
    stopWatchingApp();
    stopWatchingVoice();
  };
}

function checkNotRecording() {
  if (isRecording()) throw new Error("Finish recording before reading aloud.");
}

function takePlayback() {
  checkNotRecording();
  claimMediaPlayback(pauseReading);
}

const Synthesizer = nativeClass(() => SpeechSynthesizer);

/** Whether the installed app can read aloud. Where it can't, nothing of it shows. */
export const canReadAloud = Synthesizer !== undefined;

let synthesizer: SpeechSynthesizer | undefined;
const pieces = new Map<
  string,
  { readonly onWord: (index: number) => void; readonly onDone: () => void }
>();

function systemSpeech(): SpeechSynthesizer {
  if (synthesizer) return synthesizer;
  if (!Synthesizer) throw new Error("This app can't read aloud.");
  synthesizer = new Synthesizer();
  synthesizer.setOnEvent(({ kind, id, index }) => {
    if (kind === "interrupted") return pauseReading();
    const piece = pieces.get(id);
    if (kind === "word") piece?.onWord(index);
    else if (kind === "done") {
      pieces.delete(id);
      piece?.onDone();
    }
  });
  return synthesizer;
}

/** The voices of this iPhone. */
export function systemVoices(): Promise<ReadonlyArray<SpeechVoice>> {
  return systemSpeech().voices();
}

function systemPlayback(text: string, settings: ReadAloudSettings): SpeechPlayback {
  const engine = systemSpeech();
  const speech = createSystemSpeech({
    text,
    voice: JSON.stringify([settings.voice, settings.language]),
    speakPiece: (piece, events) => {
      const id = randomUUID();
      pieces.set(id, events);
      engine.speak(
        id,
        piece,
        settings.voice,
        settings.language === "auto" ? "" : settings.language,
        appleSystemSpeechRate(settings.speed),
      );
    },
  });
  let started = false;
  const stopWatching = watchInterruptions(settings);
  return {
    play: async () => {
      if (pauseInBackground(settings)) return;
      takePlayback();
      if (started) return engine.resume();
      started = true;
      speech.speak();
    },
    pause: () => engine.pause(),
    stop: () => {
      stopWatching();
      speech.interrupt();
      pieces.clear();
      engine.stop();
      speech.finish();
    },
    finished: speech.finished,
    position: speech.position,
    words: speech.words,
  };
}

const connection = (environmentId: EnvironmentId) =>
  Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
const environmentReadAloud = createEnvironmentReadAloud({
  connection,
  run: runSpeech,
  beforeSynthesis: checkNotRecording,
});

export const warmReadAloud = environmentReadAloud.warm;

/** A stop that no `pause` asked for counts once it lasted this long: speech ends in one too. */
const OUTSIDE_PAUSE_MS = 300;

async function environmentPlayback(
  text: string,
  settings: ReadAloudSettings,
  signal: AbortSignal,
  from: number | undefined,
): Promise<SpeechPlayback> {
  const speech = await environmentReadAloud.start(text, settings, signal, from);
  const rate = speech.rate(settings.speed);
  // AVPlayer needs a finite file to play at a rate other than 1×.
  const file =
    rate === 1 ? null : await downloadToFile(speech.url, { name: "read-aloud.mp3" }, signal);
  const player = createAudioPlayer();
  if (!hasNative(player, "setRate", "currentTime", "setNowPlaying")) {
    throw new Error("This app can't read aloud.");
  }
  let playbackRate = rate;
  let status: AudioPlayerStatus | null = null;
  // Set once the player started after the last `play`, so that an older report is no pause.
  let running = false;
  let shownOutside = false;
  let outsidePause: ReturnType<typeof setTimeout> | undefined;
  let timed: ReturnType<typeof speech.timedWords> | null = null;
  // The environment measures the loudness: iOS cannot tap a stream of unknown length.
  const timedWords = () =>
    (timed ??= speech.timedWords(
      () => ({
        seconds: player.currentTime(),
        rate: playbackRate,
        playing: status?.playing ?? false,
      }),
      true,
    ));
  const finished = Promise.withResolvers<void>();
  player.setOnStatus((next) => {
    status = next;
    timed?.refresh();
    clearTimeout(outsidePause);
    if (next.didJustFinish) finished.resolve();
    else if (next.error) finished.reject(new Error("Could not play the generated speech."));
    else if (next.playing || next.waiting) running = true;
    // A call or unplugged headphones: iOS pauses the player by itself.
    else if (running) outsidePause = setTimeout(pauseReading, OUTSIDE_PAUSE_MS);
  });
  if (rate !== 1) player.setRate(rate);
  player.load(file?.fileUrl ?? speech.url);
  const stopWatching = watchInterruptions(settings);
  return {
    play: async () => {
      if (pauseInBackground(settings)) return;
      takePlayback();
      if (settings.backgroundPlayback && !shownOutside) {
        shownOutside = true;
        player.setNowPlaying("T3 Code", "Read aloud", (play) => {
          if (play) void readAloudController.resume();
          else pauseReading();
        });
      }
      running = false;
      player.play();
    },
    pause: () => {
      running = false;
      player.pause();
    },
    stop: () => {
      running = false;
      clearTimeout(outsidePause);
      timed?.stop();
      stopWatching();
      player.setOnStatus(undefined);
      player.release();
      if (file) discardDownload(file);
      finished.resolve();
    },
    finished: finished.promise,
    words: (listener) => timedWords().subscribe(listener),
    seek: (at) => {
      const seconds = timed?.secondsAt(at);
      if (seconds === undefined) return false;
      player.seek(seconds);
      return true;
    },
    // A new rate is ignored on a stream, so the controller reads on from the current word.
    ...(file
      ? {
          setSpeed: (speed: number) => {
            playbackRate = speech.rate(speed);
            player.setRate(playbackRate);
            timed?.refresh();
          },
        }
      : {}),
    levels: (listener) => timedWords().followLevels(listener),
  };
}

const prepareReadAloudMath = createEnvironmentSpeakMath({
  connection,
  run: runSpeech,
  source: () => {
    const { mathRenderingEnabled, readAloud } = readPreferences();
    return mathRenderingEnabled
      ? { environmentId: readAloud.environmentId, locale: currentFormattingLocale() }
      : null;
  },
});

export const readAloudController = createReadAloudController(
  async (text, settings, signal, from) => {
    if (settings.provider !== "system") return environmentPlayback(text, settings, signal, from);
    const voices = settings.voice ? await systemVoices() : [];
    signal.throwIfAborted();
    return systemPlayback(text, {
      ...settings,
      voice: voices.some((voice) => voice.identifier === settings.voice) ? settings.voice : "",
    });
  },
  async () => m,
  prepareReadAloudMath,
  {
    bufferedChunkSize: async (settings, signal) =>
      (await environmentReadAloud.usesPlayerSpeed(settings, signal)) ? 200 : undefined,
  },
);
