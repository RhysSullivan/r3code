import { ENV, HTTP } from "./world";
/** What the phone's keychain holds: one paired machine. */
export const stored = {
  "t3code.connection-catalog.v1": JSON.stringify({
    schemaVersion: 1,
    targets: [
      {
        _tag: "BearerConnectionTarget",
        environmentId: ENV,
        label: "studio",
        connectionId: "studio",
      },
    ],
    profiles: [
      {
        _tag: "BearerConnectionProfile",
        connectionId: "studio",
        environmentId: ENV,
        label: "studio",
        httpBaseUrl: HTTP,
        wsBaseUrl: HTTP.replace("http", "ws"),
      },
    ],
    credentials: [
      {
        connectionId: "studio",
        credential: {
          _tag: "BearerConnectionCredential",
          token: "made-up",
        },
      },
    ],
    remoteDpopTokens: [],
    disabledEnvironmentIds: [],
    pinnedEnvironmentIds: [],
  }),
};
/** The settings on this phone. `prefs` in the address adds to them. */
export const preferences = () => ({
  themeMode: "system",
  ...JSON.parse(new URLSearchParams(location.search).get("prefs") ?? "{}"),
});
