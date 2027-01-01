import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { rankMachines } from "./machineRanking.ts";

const machine = (
  id: string,
  {
    cpus = 32,
    used = 0.2,
    free = 0.5,
    weight = 50,
    placed = 0,
  }: Partial<Record<"cpus" | "used" | "free" | "weight" | "placed", number>> = {},
) => ({
  environmentId: EnvironmentId.make(id),
  weight,
  placed,
  load: {
    cpuCount: cpus,
    cpuUtilization: used,
    availableMemoryBytes: free * 100e9,
    totalMemoryBytes: 100e9,
  },
});

describe("rankMachines", () => {
  it("puts the machine with the most room first and leaves out a full one", () => {
    expect(
      rankMachines(
        [
          machine("busy", { used: 0.8 }),
          machine("full", { used: 0.96 }),
          machine("free"),
          machine("small", { cpus: 4 }),
        ],
        1_000,
      ),
    ).toEqual(["free", "busy", "small"]);
  });

  it("spreads tasks that start together", () => {
    const sent = new Map([
      ["a", 0],
      ["b", 0],
    ]);
    for (let task = 0; task < 20; task += 1) {
      const [first] = rankMachines(
        [...sent].map(([id, placed]) => machine(id, { placed })),
        1_000,
      );
      sent.set(first!, sent.get(first!)! + 1);
    }
    expect([...sent.values()]).toEqual([10, 10]);
  });
});
