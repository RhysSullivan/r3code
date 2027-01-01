import { iOS, type HybridObject } from "nitro-core";

export * from "#nitro/SpeechSynthesizer";

export interface SpeechVoice {
  readonly identifier: string;
  readonly name: string;
  /** A BCP 47 tag such as `en-US`. */
  readonly language: string;
}

/**
 * `word`: about to speak the word at `index` of text `id`. `done`: finished text `id`. `interrupted`:
 * a call or another app took the audio.
 */
export interface SpeechEvent {
  readonly kind: string;
  readonly id: string;
  readonly index: number;
}

/** The voices of this iPhone (AVSpeechSynthesizer), for reading aloud without a speech provider. */
@iOS({ language: "swift", implementation: { className: "HybridSpeechSynthesizer" } })
export declare class SpeechSynthesizer extends HybridObject {
  public constructor();
  voices(): Promise<SpeechVoice[]>;
  /** Queues `text` behind what is being spoken. Empty `voice` and `language`: the system's voice. */
  speak(id: string, text: string, voice: string, language: string, rate: number): void;
  pause(): void;
  resume(): void;
  /** Ends what is spoken and drops the queue; neither is reported as done. */
  stop(): void;
  setOnEvent(listener: ((event: SpeechEvent) => void) | undefined): void;
}
