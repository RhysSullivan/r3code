/** The build of this fork that is signed for one's own phones. */
export default {
  expoConfig: {
    version: "1.0.0",
    name: "T3 Personal",
    scheme: "t3code",
    extra: {
      appVariant: "production",
      iosPersonalTeamBuild: true,
      personalPairing: "made-up",
    },
  },
  executionEnvironment: "standalone",
  sessionId: "phone",
};
