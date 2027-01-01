import { resolveRemotePairingTarget } from "@t3tools/shared/remote";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";

import { resolveMarkedText } from "./errors/translatable.ts";
import {
  pairPersonalTargets,
  personalPairingConfig,
  personalPairingError,
  requestPersonalPairing,
} from "./personalPairing.ts";
import {
  buildPairingUrl,
  extractPairingUrlFromQrPayload,
  parsePairingUrl,
} from "./pairingLinks.ts";

describe("buildPairingUrl", () => {
  it("uses HTTP for a schemeless IP address", () => {
    expect(buildPairingUrl("192.168.1.100:3773", "pairing-token")).toBe(
      "http://192.168.1.100:3773/#token=pairing-token",
    );
  });

  it("keeps HTTPS as the default for a schemeless hostname", () => {
    expect(buildPairingUrl("remote.example.com", "pairing-token")).toBe(
      "https://remote.example.com/#token=pairing-token",
    );
  });

  it("pairs with the address's own origin when the address carries a query", () => {
    const pairingUrl = buildPairingUrl(
      "https://remote.example.com/?host=https%3A%2F%2Fother.example.com",
      "pairing-token",
    );

    expect(pairingUrl).toBe("https://remote.example.com/#token=pairing-token");
    expect(resolveRemotePairingTarget({ pairingUrl })).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });
});

describe("extractPairingUrlFromQrPayload", () => {
  it.each(["t3code", "t3code-dev", "t3code-preview", "t3nitro", "t3nitro-dev"])(
    "unwraps %s:// deep links that carry an encoded pairing url",
    (scheme) => {
      expect(
        extractPairingUrlFromQrPayload(
          `${scheme}://pair?pairingUrl=https%3A%2F%2Fremote.example.com%2Fpair%23token%3Dpairing-token`,
        ),
      ).toBe("https://remote.example.com/pair#token=pairing-token");
    },
  );
});

describe("parsePairingUrl", () => {
  it("reads hosted pairing links into backend host fields", () => {
    expect(
      parsePairingUrl(
        "https://app.t3.codes/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%2F#token=pairing-token",
      ),
    ).toEqual({
      host: "https://desktop.tailnet.ts.net",
      code: "pairing-token",
    });
  });
});

it("pairs approved machines only at their pinned tailnet origins and keeps failures separate", async () => {
  const manifest = {
    mac: "100.70.0.1",
    environments: ["one", "two", "three"].map((id) => ({
      id,
      label: id,
      url: `https://${id}.example.ts.net`,
    })),
  };
  const targets = personalPairingConfig(JSON.stringify(manifest))!.environments;
  expect(personalPairingConfig(JSON.stringify({ ...manifest, mac: "192.168.0.1" }))).toBeNull();
  expect(
    personalPairingConfig(
      JSON.stringify({
        ...manifest,
        environments: [{ id: "one", label: "one", url: "https://unexpected.example" }],
      }),
    ),
  ).toBeNull();
  const attempted: string[] = [];
  const abort = new AbortController();
  const run = (ids: string[], challenge = "ABCDEF12") =>
    pairPersonalTargets(
      targets,
      "ABCDEF12",
      JSON.stringify({
        challenge,
        pairings: ids.map((id) => ({
          id,
          credential: "example",
          url: "https://unexpected.example",
        })),
      }),
      async (url, id) => {
        expect(url).toBe(`https://${id}.example.ts.net/#token=example`);
        attempted.push(id);
        return { ok: id !== "two" };
      },
      abort.signal,
    );
  expect(await run(["one"], "WRONG")).toBeNull();
  expect(await run(["one", "one"])).toBeNull();
  expect(await run(["one", "unknown"])).toBeNull();
  expect(attempted).toEqual([]);
  expect(await run(["three", "one", "two"])).toEqual([targets[1]]);
  expect(attempted).toEqual(["one", "two", "three"]);
  expect(await run(["one", "three"])).toEqual([targets[1]]);
  abort.abort();
  expect(await run(["one"])).toBeNull();
  expect(attempted).toEqual(["one", "two", "three", "one", "three"]);
});

describe("pairing through our own server", () => {
  const server = "https://sample.example.ts.net:4443/pair";
  const machines = ["one", "two"].map((id) => ({
    id,
    label: id,
    url: `https://${id}.example.ts.net`,
  }));
  const configOf = (pairing?: string) =>
    personalPairingConfig(
      JSON.stringify({ mac: "100.100.1.1", ...(pairing && { pairing }), environments: machines }),
    );
  afterEach(() => vi.unstubAllGlobals());

  it("asks the Mac unless the build names a server on our tailnet", () => {
    expect(configOf()).toMatchObject({
      endpoint: "http://100.100.1.1:47373/pair",
      approvedOnMac: true,
    });
    expect(configOf(server)).toMatchObject({ endpoint: server, approvedOnMac: false });
    for (const refused of [
      "http://sample.example.ts.net:4443/pair",
      "https://sample.example.ts.net/pair",
      "https://sample.example.ts.net:4443/pair?to=x",
      "https://sample.example.ts.net:4443@evil.example:1/pair",
      "https://evil.example:4443/pair",
    ]) {
      expect(configOf(refused)).toBeNull();
    }
  });

  const run = async (answer: () => Promise<Partial<Response>>) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    const config = configOf(server)!;
    const paired: string[] = [];
    const result = await requestPersonalPairing(
      config.endpoint,
      config.environments,
      "ABCDEF12",
      async (url, id) => {
        paired.push(`${id} ${url}`);
        return { ok: id === "one" };
      },
      new AbortController(),
    );
    return { paired, error: resolveMarkedText([personalPairingError(config, result) ?? ""]) };
  };

  it("connects past a machine that fails and names it", async () => {
    const { paired, error } = await run(async () => ({
      ok: true,
      status: 200,
      url: server,
      text: async () =>
        JSON.stringify({
          challenge: "ABCDEF12",
          pairings: machines.map(({ id }) => ({ id, credential: `code-${id}` })),
        }),
    }));
    expect(paired).toEqual([
      "one https://one.example.ts.net/#token=code-one",
      "two https://two.example.ts.net/#token=code-two",
    ]);
    expect(error).toContain("two");
    expect(error).not.toContain("code-two");
  });

  it.each([
    ["refused", async () => ({ ok: false, status: 403, url: server }), "Open the install page"],
    [
      "no answer",
      async () => {
        throw new TypeError("Network request failed");
      },
      "Turn on Tailscale",
    ],
    [
      "sent elsewhere",
      async () => ({ ok: true, status: 200, url: "https://evil.example/pair" }),
      "made no sense",
    ],
  ])("says in plain words what to do when %s", async (_name, answer, words) => {
    const { paired, error } = await run(answer);
    expect(paired).toEqual([]);
    expect(error).toContain(words);
  });
});
