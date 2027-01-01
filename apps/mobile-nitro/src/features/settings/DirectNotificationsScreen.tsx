import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { DEFAULT_QUIET_HOURS, type QuietHours } from "@t3tools/contracts/quietHours";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";
import {
  directPushEnvironmentIdsAtom,
  directPushRegisteredAtom,
  registerForDirectPush,
} from "../notifications/directPush.ts";
import {
  type NotificationPermission,
  readNotificationPermission,
  requestNotificationPermission,
} from "../notifications/pushRegistration.ts";
import { ChoiceMenuRow, Note, SettingsPage, ToggleRow } from "./controls.tsx";
import { formatTime } from "./scheduledTaskForm.ts";

const HOURS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);

/** When alerts wait for the morning, in the time of wherever the phone is. */
function QuietHoursSection() {
  const m = useMessages();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const environmentIds = useAtomValue(directPushEnvironmentIdsAtom);
  const quiet =
    environmentIds
      .map((id) => configs.get(id)?.settings.phoneQuietHours)
      .find((hours) => hours !== undefined) ?? null;
  const save = (phoneQuietHours: QuietHours | null) => {
    for (const environmentId of environmentIds) {
      void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
        environmentId,
        input: { patch: { phoneQuietHours } },
      });
    }
  };
  const options = (other: string) =>
    HOURS.filter((time) => time !== other).map((time) => ({ id: time, title: formatTime(time) }));
  return (
    <GroupedSection title={m(msg("Night"))}>
      <ToggleRow
        icon="moon"
        title={m(msg("Quiet at night"))}
        description={m(
          msg(
            "Only problems that can't wait get through. The rest comes as one alert in the morning.",
          ),
        )}
        value={quiet !== null}
        onChange={(on) => save(on ? DEFAULT_QUIET_HOURS : null)}
      />
      {quiet === null ? null : (
        <ChoiceMenuRow
          label={m(msg({ context: "start of a time range" })`From`)}
          options={options(quiet.to)}
          selected={quiet.from}
          unselected={formatTime(quiet.from)}
          onSelect={(from) => save({ ...quiet, from })}
        />
      )}
      {quiet === null ? null : (
        <ChoiceMenuRow
          label={m(msg({ context: "end of a time range" })`Until`)}
          options={options(quiet.from)}
          selected={quiet.to}
          unselected={formatTime(quiet.to)}
          onSelect={(to) => save({ ...quiet, to })}
        />
      )}
    </GroupedSection>
  );
}

/** For machines that alert this phone themselves, which needs nothing but the user's consent. */
export function DirectNotificationsScreen() {
  const m = useMessages();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const environmentIds = useAtomValue(directPushEnvironmentIdsAtom);
  const registered = useAtomValue(directPushRegisteredAtom);
  const names = environmentIds.map((id) => configs.get(id)?.environment.label ?? id).join(", ");
  const [permission, setPermission] = useState<NotificationPermission>();
  useEffect(() => {
    const read = () => void readNotificationPermission().then(setPermission);
    read();
    return onAppStateChange((state) => {
      if (state === "active") read();
    });
  }, []);

  const change = async (enabled: boolean) => {
    if (enabled) {
      const next = await requestNotificationPermission().catch(() => null);
      if (next === null) {
        void showAlert(
          mNow(msg("Notifications unavailable")),
          mNow(msg("Could not request notification permission.")),
        );
        return;
      }
      setPermission(next);
      if (next === "granted") {
        const isSent = await registerForDirectPush().then(
          () => true,
          () => false,
        );
        if (!isSent) {
          void showAlert(
            mNow(msg("Couldn't finish enabling notifications")),
            mNow(msg("T3 Code tries again the next time you open it.")),
          );
        }
        return;
      }
    }
    const choice = await showAlert(
      enabled ? mNow(msg("Notifications disabled")) : mNow(msg("Disable notifications")),
      enabled
        ? mNow(msg("Notifications were denied for this app. Open Settings to enable them."))
        : mNow(msg`Open system Settings to disable notifications for ${{ product: "T3 Code" }}.`),
      [{ title: mNow(msg("Cancel")), style: "cancel" }, { title: mNow(msg("Open Settings")) }],
    );
    if (choice === 1) t3Platform().openAppSettings();
  };

  if (environmentIds.length === 0) {
    return (
      <SettingsPage>
        <Note>{m(msg`Notifications require ${{ product: "T3 Connect" }} in this app build.`)}</Note>
      </SettingsPage>
    );
  }
  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Agent activity"))}>
        <ToggleRow
          icon="bell.badge"
          title={m(msg("Device Notifications"))}
          description={m(msg`What comes into Notifications on ${{ machines: names }}.`)}
          value={
            permission === undefined
              ? null
              : permission === "granted" && environmentIds.some((id) => registered[id] === true)
          }
          onChange={(enabled) => void change(enabled)}
        />
      </GroupedSection>
      <QuietHoursSection />
    </SettingsPage>
  );
}
