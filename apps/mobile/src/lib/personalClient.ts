import Constants from "expo-constants";

const config = Constants.expoConfig;
export const personalClient =
  Boolean(config?.extra?.personalPairing) ||
  (typeof config?.runtimeVersion === "string" &&
    config.runtimeVersion.startsWith("t3-personal-ios-"));
