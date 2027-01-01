import { loadRepoEnv } from "../../../scripts/lib/public-config.ts";

interface BuildOptions {
  readonly transform?: { readonly define?: Readonly<Record<string, string>> };
}

/** Builds the machines of `T3CODE_PERSONAL_PAIRING` in, which apps/mobile keeps in its config. */
export default function personalPairing() {
  return {
    name: "t3-personal-pairing",
    options(options: BuildOptions) {
      const machines = loadRepoEnv().T3CODE_PERSONAL_PAIRING;
      if (!machines) return null;
      return {
        ...options,
        transform: {
          ...options.transform,
          define: {
            ...options.transform?.define,
            __T3CODE_PERSONAL_PAIRING__: JSON.stringify(machines),
          },
        },
      };
    },
  };
}
