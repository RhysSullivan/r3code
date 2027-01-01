import * as NodeWorkerThreads from "node:worker_threads";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { rawAsset } from "../rawAsset.ts";

const LOOK_EVERY_MS = 5_000;

/**
 * The machine's addresses as a thread of its own saw them, at most seconds ago. Linux answers this
 * question only once no network is being set up or removed: on a full server with many containers
 * that took over 15 seconds, and asking on the main thread would stop the whole server for as long.
 */
const make = Effect.gen(function* () {
  const askDirectly = yield* HostProcess.NetworkInterfaces;
  if ((yield* HostProcess.Platform) !== "linux") return askDirectly;
  let latest: ReturnType<typeof askDirectly> | undefined;
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      try {
        const worker = new NodeWorkerThreads.Worker(
          rawAsset("environment/networkInterfaces.raw.cjs"),
          { eval: true, workerData: { everyMs: LOOK_EVERY_MS } },
        );
        worker.unref();
        worker.on("message", (interfaces) => {
          latest = interfaces;
        });
        worker.on("error", () => {});
        worker.once("exit", () => {
          latest = undefined;
        });
        return worker;
      } catch {
        return undefined; // No room for another thread: the main thread asks.
      }
    }),
    // Not awaited: the thread may be waiting for the kernel, and shutdown must not.
    (worker) => Effect.sync(() => void worker?.terminate().catch(() => {})),
  );
  return () => latest ?? askDirectly();
});

export const layer = Layer.effect(HostProcess.NetworkInterfaces, make);
