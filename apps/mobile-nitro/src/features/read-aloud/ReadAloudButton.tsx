import { useAtomValue } from "@effect/atom-react";
import { readAloudButtonAction } from "@t3tools/client-runtime/read-aloud";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { msg } from "gt-i18n";
import { useEffect, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { canReadAloud, readAloudController, warmReadAloud } from "./playback.ts";
import { alertReadAloudError } from "./readAloudText.ts";

const BUTTON_LAYOUT = {
  width: 30,
  height: 30,
  alignItems: "center",
  justifyContent: "center",
} as const;

interface ReadAloudButtonProps {
  readonly id: string;
  readonly text: string;
  readonly windowsDrivePaths: boolean | undefined;
}

/** Reads a reply aloud, or stops; the bar above the composer shows what is being read. */
export function ReadAloudButton(props: ReadAloudButtonProps) {
  const settings = useAtomValue(preferencesAtom, (preferences) => preferences.readAloud);
  if (!canReadAloud || settings.provider === "off") return null;
  return <EnabledReadAloudButton {...props} settings={settings} />;
}

function EnabledReadAloudButton(
  props: ReadAloudButtonProps & { readonly settings: ReadAloudSettings },
) {
  const { id, text, windowsDrivePaths, settings } = props;
  const theme = useTheme();
  const m = useMessages();
  const action = useSyncExternalStore(readAloudController.subscribe, () =>
    readAloudButtonAction(readAloudController.getSnapshot(), id),
  );
  // Loading the environment's local model while replies are on screen hides its startup.
  useEffect(() => warmReadAloud(settings), [settings]);
  return (
    <Pressable
      accessibilityTitle={
        action === "cancel"
          ? m(msg("Cancel speech generation"))
          : action === "stop"
            ? m(msg("Stop reading"))
            : action === "resume"
              ? m(msg("Resume reading"))
              : m(msg("Read aloud"))
      }
      layout={BUTTON_LAYOUT}
      onPress={() => {
        void readAloudController
          .toggle(id, text, settings, { windowsDrivePaths })
          .then(() => alertReadAloudError(id, m(msg("Could not read aloud"))));
      }}
    >
      <Icon
        name="speaker.wave.2"
        size={14}
        color={action === "read" ? theme.iconSubtle : theme.foreground}
      />
    </Pressable>
  );
}
