import { describe, expect, it } from "vite-plus/test";

import {
  createMessageAudioPlayback,
  type MessageAudioPlayer,
} from "./messageAudioPlayback.logic.ts";

type Status = Parameters<Parameters<MessageAudioPlayer["setOnStatus"]>[0] & {}>[0];

function setup() {
  const players: Array<{ calls: string[]; emit: (status: Partial<Status>) => void }> = [];
  const playback = createMessageAudioPlayback(() => {
    const calls: string[] = [];
    let listener: ((status: Status) => void) | undefined;
    players.push({
      calls,
      emit: (status) =>
        listener?.({
          isLoaded: true,
          playing: false,
          currentTime: 0,
          duration: 42,
          didJustFinish: false,
          error: "",
          ...status,
        }),
    });
    return {
      load: (url) => calls.push(`load ${url}`),
      play: () => calls.push("play"),
      pause: () => calls.push("pause"),
      seek: (at) => calls.push(`seek ${at}`),
      release: () => calls.push("release"),
      setOnStatus: (next) => {
        listener = next;
      },
    };
  });
  return { playback, players };
}
const url = (value: string | null) => () => Promise.resolve(value);
const settle = async () => {
  // The URL and the load that follows it each take a turn.
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

describe("message audio playback", () => {
  it("plays on while no row watches it, and one clip at a time", async () => {
    const { playback, players } = setup();
    const unsubscribe = playback.subscribe("a", () => {});
    playback.toggle("a", url("file:a"));
    await settle();
    players[0]!.emit({});
    players[0]!.emit({ playing: true, currentTime: 12 });
    unsubscribe();
    expect(players[0]!.calls).toEqual(["load file:a", "play"]);
    expect(playback.get("a")).toMatchObject({ playing: true, busy: false, currentTime: 12 });

    playback.toggle("b", url("file:b"));
    await settle();
    expect(players[0]!.calls).toContain("release");
    expect(playback.get("a")).toMatchObject({ playing: false, currentTime: 12 });

    // Back to the first one: it goes on where it was.
    players[1]!.emit({});
    playback.toggle("a", url("file:a"));
    await settle();
    players[2]!.emit({});
    expect(players[2]!.calls).toEqual(["load file:a", "seek 12", "play"]);
  });

  it("does not start a clip that was paused before its address came", async () => {
    const { playback, players } = setup();
    playback.toggle("a", url("file:a"));
    playback.pause();
    await settle();
    expect(players).toHaveLength(0);
    expect(playback.get("a").playing).toBe(false);
  });

  it("offers another try when the file cannot be had, and starts over after the end", async () => {
    const { playback, players } = setup();
    playback.toggle("a", url(null));
    await settle();
    expect(playback.get("a")).toMatchObject({ failed: true, playing: false });
    playback.toggle("a", url("file:a"));
    await settle();
    players[0]!.emit({});
    players[0]!.emit({ currentTime: 42, didJustFinish: true });
    expect(playback.get("a").playing).toBe(false);
    playback.toggle("a", url("file:a"));
    expect(players[0]!.calls).toEqual(["load file:a", "play", "seek 0", "play"]);
  });

  it("forgets every clip when the screen closes", async () => {
    const { playback, players } = setup();
    playback.toggle("a", url("file:a"));
    await settle();
    players[0]!.emit({ playing: true, currentTime: 5 });
    playback.stop();
    expect(players[0]!.calls.at(-1)).toBe("release");
    expect(playback.get("a").currentTime).toBe(0);
  });
});
