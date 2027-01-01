import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

const sources = new WeakMap<AtomRegistry.AtomRegistry, AtomRegistry.AtomRegistry>();

/** The registry behind a resting one, or the same one. */
export const sourceRegistry = (registry: AtomRegistry.AtomRegistry): AtomRegistry.AtomRegistry =>
  sources.get(registry) ?? registry;

export interface RestingRegistry {
  /**
   * Reads and writes the same atoms as the registry it was made from. For drawing only: commands
   * would wait for an answer that does not reach them, and queue apart from those of other pages.
   */
  readonly registry: AtomRegistry.AtomRegistry;
  /**
   * While resting, what changes tells nobody. Once it ends, everyone who missed something is told
   * once, with the value of that moment.
   */
  readonly setResting: (resting: boolean) => void;
}

/**
 * A registry for a part of the screen that stays mounted while nobody sees it. Its atoms stay
 * mounted too, so it loads nothing when it comes back.
 */
export function createRestingRegistry(source: AtomRegistry.AtomRegistry): RestingRegistry {
  let isResting = false;
  const missed = new Set<() => void>();

  const subscribe = <A>(
    atom: Atom.Atom<A>,
    listener: (value: A) => void,
    options?: { readonly immediate?: boolean },
  ) => {
    const catchUp = () => listener(source.get(atom));
    // Whoever asks for the value right away gets it, resting or not.
    let isSubscribing = true;
    const unsubscribe = source.subscribe(
      atom,
      (value) => {
        if (isResting && !isSubscribing) missed.add(catchUp);
        else listener(value);
      },
      options,
    );
    isSubscribing = false;
    return () => {
      missed.delete(catchUp);
      unsubscribe();
    };
  };

  // Bound to the source: an atom first read in here must not get this registry as its own, or it
  // would rest for the rest of the app too.
  const bound = new Map<PropertyKey, unknown>([["subscribe", subscribe]]);

  const registry = new Proxy(source, {
    get: (target, key) => {
      if (bound.has(key)) return bound.get(key);
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      const method: unknown = value.bind(target);
      bound.set(key, method);
      return method;
    },
  });
  sources.set(registry, sourceRegistry(source));

  return {
    registry,
    setResting: (resting) => {
      isResting = resting;
      if (resting) return;
      // Not from a copy: one of them can end the subscription of another.
      for (const catchUp of missed) {
        missed.delete(catchUp);
        catchUp();
      }
    },
  };
}
