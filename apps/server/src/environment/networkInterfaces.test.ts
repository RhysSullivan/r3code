import * as NodeOS from "node:os";

import { describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect } from "vite-plus/test";

import * as NetworkInterfaces from "./networkInterfaces.ts";

describe("network interfaces", () => {
  it.live("come from a thread of their own on Linux, not from the main thread", () => {
    let asked = 0;
    const mainThread = Layer.succeed(HostProcess.NetworkInterfaces, () => {
      asked++;
      return {};
    });
    return Effect.gen(function* () {
      const interfaces = yield* HostProcess.NetworkInterfaces;
      // The main thread asks only until the thread has given its first answer.
      yield* Effect.promise(() =>
        expect
          .poll(() => Object.keys(interfaces()).toSorted(), { timeout: 30_000 })
          .toEqual(Object.keys(NodeOS.networkInterfaces()).toSorted()),
      );
      const before = asked;
      interfaces();
      expect(asked).toBe(before);
    }).pipe(
      Effect.provide(NetworkInterfaces.layer.pipe(Layer.provide(mainThread))),
      Effect.provideService(HostProcess.Platform, "linux"),
    );
  });
});
