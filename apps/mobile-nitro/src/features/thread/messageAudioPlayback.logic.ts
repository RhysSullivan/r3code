/** What a clip in a message shows. */
export interface MessageAudioState {
  readonly playing: boolean;
  /** Asked to play and not there yet. */
  readonly busy: boolean;
  readonly failed: boolean;
  readonly isLoaded: boolean;
  readonly currentTime: number;
  readonly duration: number;
}

export interface MessageAudioPlayer {
  load(url: string): void;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  release(): void;
  setOnStatus(
    listener:
      | ((status: {
          readonly isLoaded: boolean;
          readonly playing: boolean;
          readonly currentTime: number;
          readonly duration: number;
          readonly didJustFinish: boolean;
          readonly error: string;
        }) => void)
      | undefined,
  ): void;
}

export const IDLE_AUDIO: MessageAudioState = {
  playing: false,
  busy: false,
  failed: false,
  isLoaded: false,
  currentTime: 0,
  duration: 0,
};

/**
 * The one player behind every clip in the messages. It belongs to no row: a list takes a row's
 * view for another message as soon as it scrolls away, and the clip has to play on. A clip that
 * another one takes the player from keeps its place until its screen closes.
 */
export function createMessageAudioPlayback(createPlayer: () => MessageAudioPlayer) {
  const states = new Map<string, MessageAudioState>();
  const listeners = new Map<string, Set<() => void>>();
  let current: { readonly key: string; readonly player: MessageAudioPlayer } | null = null;
  /** The clip the user wants to hear; a URL or a load that comes later than a pause plays nothing. */
  let wanted: string | null = null;
  let request = 0;

  const get = (key: string) => states.get(key) ?? IDLE_AUDIO;
  const set = (key: string, next: MessageAudioState) => {
    states.set(key, next);
    for (const listener of listeners.get(key) ?? []) listener();
  };
  const drop = () => {
    const last = current;
    current = null;
    if (last === null) return;
    last.player.setOnStatus(undefined);
    last.player.pause();
    last.player.release();
    const state = get(last.key);
    if (states.has(last.key)) set(last.key, { ...state, playing: false, busy: false });
  };
  const pause = () => {
    const key = wanted ?? current?.key;
    wanted = null;
    request += 1;
    current?.player.pause();
    if (key !== undefined) set(key, { ...get(key), playing: false, busy: false });
  };

  const start = async (key: string, resolveUrl: () => Promise<string | null>) => {
    drop();
    const { currentTime, duration } = get(key);
    const resumeAt = duration > 0 && currentTime < duration ? currentTime : 0;
    const id = ++request;
    set(key, { ...get(key), playing: true, busy: true, failed: false });
    const url = await resolveUrl().catch(() => null);
    if (id !== request) return;
    if (url === null) {
      wanted = null;
      set(key, { ...get(key), playing: false, busy: false, failed: true });
      return;
    }
    const player = createPlayer();
    current = { key, player };
    let started = false;
    player.setOnStatus((status) => {
      if (current?.player !== player) return;
      const failed = status.error !== "";
      if ((failed || status.didJustFinish) && wanted === key) wanted = null;
      if (status.isLoaded && !started) {
        started = true;
        if (resumeAt > 0) player.seek(resumeAt);
        // Android's player ignores play() until the clip has loaded.
        if (wanted === key) player.play();
      }
      set(key, {
        playing: !failed && (status.playing || wanted === key),
        busy: !failed && wanted === key && !status.playing,
        failed,
        isLoaded: status.isLoaded,
        // The first status after a load is still at the start.
        currentTime:
          started && status.currentTime === 0 && !status.playing && wanted === key
            ? resumeAt
            : status.currentTime,
        duration: status.duration,
      });
    });
    player.load(url);
  };

  return {
    get,
    subscribe(key: string, listener: () => void) {
      let set = listeners.get(key);
      if (set === undefined) listeners.set(key, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(key);
      };
    },
    /** Plays or pauses the clip; any other one stops. */
    toggle(key: string, resolveUrl: () => Promise<string | null>) {
      const state = get(key);
      if (state.playing) {
        pause();
        return;
      }
      if (wanted !== null && wanted !== key) pause();
      wanted = key;
      if (current?.key !== key || !state.isLoaded || state.failed) {
        void start(key, resolveUrl);
        return;
      }
      if (state.duration > 0 && state.currentTime >= state.duration) current.player.seek(0);
      set(key, { ...state, playing: true, busy: true });
      current.player.play();
    },
    pause,
    /** The screen closed: its clips stop, and start over when it opens again. */
    stop() {
      wanted = null;
      request += 1;
      drop();
      const played = [...states.keys()];
      states.clear();
      for (const key of played) for (const listener of listeners.get(key) ?? []) listener();
    },
  };
}
