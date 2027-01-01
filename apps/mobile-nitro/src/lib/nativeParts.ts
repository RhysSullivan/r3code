/**
 * Which native parts the installed app has. An update over the air also reaches builds that are older than this code, and
 * those lack what came later. Ask here before using such a part, and leave out what needs it: no button that does nothing.
 * The check of the installed builds finds every use that doesn't ask, where a list of them is kept.
 */

/** `T` as an app has it that has `K`. */
export type WithNative<T, K extends keyof T> = Omit<T, K> & {
  -readonly [P in K]-?: NonNullable<T[P]>;
};

/** Whether `part`, a native object or the prototype of its class, has these members in the installed app. */
export function hasNative<T extends object, K extends keyof T>(
  part: T | WithNative<T, K>,
  ...members: ReadonlyArray<K>
): part is WithNative<T, K> {
  return members.every((member) => member in part);
}

/** The native class that `read` names, or undefined where the installed app lacks it. */
export function nativeClass<T>(
  read: () => T,
): Extract<T, abstract new (...args: never) => unknown> | undefined {
  try {
    return read() as Extract<T, abstract new (...args: never) => unknown>;
  } catch {
    // Nitro throws for a class that isn't in the app.
    return undefined;
  }
}
