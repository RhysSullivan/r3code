import * as NodeHttp2 from "node:http2";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const TIMEOUT = Duration.seconds(10);
const MAX_REASON_BYTES = 1_000;

export const APPLE_PUSH = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
} as const;

export interface ApnsRequest {
  readonly origin: string;
  readonly token: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly payload: unknown;
}

/**
 * What became of a request. `unsent` never reached Apple. `unknown` may have: sending it again
 * could alert the user twice.
 */
export type ApnsOutcome =
  | { readonly type: "answered"; readonly status: number; readonly reason: string | null }
  | { readonly type: "unsent" | "unknown" };

const Reason = Schema.fromJsonString(Schema.Struct({ reason: Schema.String }));
const decodeReason = Schema.decodeUnknownOption(Reason);

/** Sends one notification over a connection of its own, since they are few and far between. */
export const sendToApple = Effect.fn("apns.send")(
  (request: ApnsRequest): Effect.Effect<ApnsOutcome> =>
    Effect.suspend(() => {
      let isSent = false;
      const failed = (): ApnsOutcome => ({ type: isSent ? "unknown" : "unsent" });
      return Effect.callback<ApnsOutcome>((resume) => {
        const connection = NodeHttp2.connect(request.origin);
        const end = (outcome: ApnsOutcome) => {
          connection.destroy();
          resume(Effect.succeed(outcome));
        };
        connection.on("error", () => end(failed()));
        connection.once("connect", () => {
          const stream = connection.request({
            ...request.headers,
            ":method": "POST",
            ":path": `/3/device/${request.token}`,
            "content-type": "application/json",
          });
          let status = 0;
          let body = "";
          stream.setEncoding("utf8");
          stream.on("error", () => end(failed()));
          stream.on("response", (headers) => {
            status = headers[":status"] ?? 0;
          });
          stream.on("data", (chunk: string) => {
            if (body.length < MAX_REASON_BYTES) body += chunk;
          });
          stream.on("close", () =>
            end(
              status === 0
                ? failed()
                : {
                    type: "answered",
                    status,
                    reason: Option.getOrNull(
                      Option.map(decodeReason(body), ({ reason }) => reason),
                    ),
                  },
            ),
          );
          isSent = true;
          stream.end(JSON.stringify(request.payload));
        });
        return Effect.sync(() => connection.destroy());
      }).pipe(Effect.timeoutOption(TIMEOUT), Effect.map(Option.getOrElse(failed)));
    }),
);
