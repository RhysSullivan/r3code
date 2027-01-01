import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/AudioPlayer";

export interface AudioPlayerStatus {
  readonly isLoaded: boolean;
  readonly playing: boolean;
  /** Told to play, but still loading or buffering. */
  readonly waiting: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly didJustFinish: boolean;
  readonly error: string;
}

/** Lazy native audio player (AVPlayer on iOS, MediaPlayer on Android) for AudioFilePreview. */
@iOS({ language: "swift", implementation: { className: "HybridAudioPlayer" } })
@Android({ language: "kotlin", implementation: { className: "HybridAudioPlayer" } })
export declare class AudioPlayer extends HybridObject {
  public constructor();
  load(url: string): void;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  release(): void;
  /** How fast it plays, with the pitch kept; a file can change it while it plays. */
  setRate(rate: number): void;
  /** Where it is right now, more exact than the last status. */
  currentTime(): number;
  /**
   * Shows this on the lock screen and in Control Center, whose buttons call `listener` with whether
   * to play. It then keeps its audio session through a pause, so that Play works from there.
   */
  setNowPlaying(
    title: string,
    artist: string,
    listener: ((play: boolean) => void) | undefined,
  ): void;
  setOnStatus(listener: ((status: AudioPlayerStatus) => void) | undefined): void;
}
