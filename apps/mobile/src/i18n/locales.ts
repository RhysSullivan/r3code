import gtConfig from "../../gt.config.json";

export const DEFAULT_LOCALE = gtConfig.defaultLocale;
/** Builds for one person can leave the other languages out. */
export const SUPPORTED_LOCALES: ReadonlyArray<string> =
  process.env.EXPO_PUBLIC_ENGLISH_ONLY === "1"
    ? [DEFAULT_LOCALE]
    : [DEFAULT_LOCALE, ...gtConfig.locales];
