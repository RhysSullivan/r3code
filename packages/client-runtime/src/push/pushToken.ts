/** As `expo-notifications` has it. */
export interface PushTokenSource<Token extends { readonly data: unknown }> {
  readonly getDevicePushTokenAsync: () => Promise<Token>;
  readonly addPushTokenListener: (listener: (token: { readonly data: unknown }) => void) => {
    readonly remove: () => void;
  };
}

/**
 * This phone's address with Apple. iOS announces it on every read, not only when it is new, so
 * whoever reads it on each announcement would never stop.
 */
export function createPushToken<Token extends { readonly data: unknown }>(
  source: PushTokenSource<Token>,
) {
  let known: unknown;
  return {
    read: async () => {
      const token = await source.getDevicePushTokenAsync();
      known = token.data;
      return token;
    },
    onMoved: (listener: () => void) =>
      source.addPushTokenListener(({ data }) => {
        if (data === known) return;
        known = data;
        listener();
      }),
  };
}
