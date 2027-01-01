import { T3Updates } from "app-t3updates";
import { Platform } from "nitro-ui-core";

/**
 * Without `restart` and `markFailed`, for which there is `start.ts`. After those two, builds 9 and 10 paint every window
 * of the scene in the launch screen's color. One of them is iOS's own for the keyboard, which lies clear above the app:
 * painted, it covers everything until the app is quit.
 */
export type NativeUpdates = Omit<T3Updates, "restart" | "markFailed">;

let instance: NativeUpdates | null | undefined;

/** The native side of over-the-air updates, or null where the app has none. */
export function nativeUpdates(): NativeUpdates | null {
  if (instance === undefined) {
    try {
      instance = Platform.OS === "ios" ? new T3Updates() : null;
    } catch {
      // A preview of the screens outside the app.
      instance = null;
    }
  }
  return instance;
}
