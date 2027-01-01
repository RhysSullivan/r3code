import { expect, it } from "vite-plus/test";

import { createPushToken } from "./pushToken.ts";

it("reads the token again only when Apple moved the phone", async () => {
  let current = "a";
  let reads = 0;
  let announce: (token: { type: "ios"; data: string }) => void = () => undefined;
  const token = createPushToken({
    addPushTokenListener: (listener) => {
      announce = listener;
      return { remove: () => undefined };
    },
    // As iOS does: each read is announced before it is answered.
    getDevicePushTokenAsync: async () => {
      reads += 1;
      announce({ type: "ios", data: current });
      return { type: "ios", data: current };
    },
  });
  const pending: Array<Promise<unknown>> = [];
  token.onMoved(() => {
    if (reads < 20) pending.push(token.read());
  });
  const settle = async () => {
    while (pending.length > 0) await pending.shift();
  };
  await token.read();
  await settle();
  expect(reads).toBe(2);
  await token.read();
  await settle();
  expect(reads).toBe(3);
  current = "b";
  announce({ type: "ios", data: current });
  await settle();
  expect(reads).toBe(4);
});
