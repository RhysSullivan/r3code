import { useAtomValue } from "@effect/atom-react";
import {
  pinThreadRepository,
  threadRepositoryPins,
  unpinThreadRepository,
  updateThreadRepositoryPins,
  type PinnedThreadRepository,
  type ThreadRepositoryPins,
} from "@t3tools/client-runtime/state/thread-repositories";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../../state/registry.ts";

// Kept for the session only: a relaunch shows the repositories the thread changed.
const pinsByThreadAtom = Atom.make<ThreadRepositoryPins>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:thread-repository-pins"),
);

export function pinRepositoryToThread(
  ref: ScopedThreadRef,
  repository: PinnedThreadRepository,
): void {
  appAtomRegistry.update(pinsByThreadAtom, (pins) =>
    updateThreadRepositoryPins(pins, ref, (pinned) => pinThreadRepository(pinned, repository)),
  );
}

export function unpinRepositoryFromThread(ref: ScopedThreadRef, repositoryPath: string): void {
  appAtomRegistry.update(pinsByThreadAtom, (pins) =>
    updateThreadRepositoryPins(pins, ref, (pinned) =>
      unpinThreadRepository(pinned, repositoryPath),
    ),
  );
}

export function useThreadRepositoryPins(
  ref: ScopedThreadRef | null,
): ReadonlyArray<PinnedThreadRepository> {
  return useAtomValue(pinsByThreadAtom, (pins) => threadRepositoryPins(pins, ref));
}
