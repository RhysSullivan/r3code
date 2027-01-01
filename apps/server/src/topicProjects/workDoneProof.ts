import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Stream from "effect/Stream";

import * as McpWebhookTransport from "../mcp/McpWebhookTransport.ts";

const MAX_BYTES = 512 * 1024;
// A captain names the address, so this must not become a way into the private network.
const transport = McpWebhookTransport.make([]);

/** Whether the running product at a public `url` says `contains`. Undefined when it could not be read. */
export const pageContains = Effect.fn("WorkDoneProof.pageContains")(
  function* (url: string, contains: string) {
    const address = URL.parse(url);
    if (address === null || !/^https?:$/u.test(address.protocol)) return undefined;
    yield* transport.check(address);
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(address, { headers: { "cache-control": "no-cache" } }),
    );
    if (response.status !== 200) return undefined;
    let read = 0;
    const body = yield* response.stream.pipe(
      Stream.takeWhile((chunk) => {
        read += chunk.byteLength;
        return read <= MAX_BYTES;
      }),
      Stream.decodeText(),
      Stream.mkString,
    );
    return body.includes(contains);
  },
  Effect.timeout("10 seconds"),
  Effect.provide(transport.layerClient),
  Effect.orElseSucceed(() => undefined),
);
