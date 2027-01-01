import { foldSearchText } from "@t3tools/shared/path";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { MACHINE_SYMBOLS } from "@t3tools/client-runtime/machine-symbols";
import {
  cancelSpeechSynthesisModelDownload,
  downloadSpeechSynthesisModel,
  isSpeechModelBusyError,
  removeSpeechSynthesisModel,
  setCloudSpeechKey,
  speechModelDownloadErrorDetail,
} from "@t3tools/client-runtime/voice-input";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CloudSpeechSynthesisProvider,
  EMPTY_SPEECH_SYNTHESIS_CATALOG,
  READ_ALOUD_LABELS,
  READ_ALOUD_SPEEDS,
  type ReadAloudSettings,
  type SpeechSynthesisModelInstall,
  WORD_TIMING_MODEL_ID,
} from "@t3tools/contracts/readAloud";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { CLOUD_SPEECH_PROVIDER_NAMES } from "@t3tools/contracts/speech";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import type { SpeechVoice } from "app-t3uikit";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { TextInput, View } from "nitro-ui-renderer";
import { useEffect, useState, useSyncExternalStore } from "react";

import { m, useLocale, useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { speechCatalogAtom } from "../../state/readAloud.ts";
import { environmentSession, useEnvironmentScope } from "../../state/server.ts";
import { runSpeech } from "../../state/voice.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert, promptSecret } from "../../ui/uikit.ts";
import { readAloudController, systemVoices } from "../read-aloud/playback.ts";
import {
  ActionRow,
  ChoiceMenuRow,
  ChoiceRow,
  Note,
  SettingsPage,
  ToggleRow,
  ValueRow,
} from "./controls.tsx";
import { OpenRouterSignIn } from "./OpenRouterSignIn.tsx";

const PREVIEW_ID = "preview";

/** What is read stops, since it was started with the old settings. */
function changeReadAloud(patch: Partial<ReadAloudSettings>): void {
  readAloudController.stop();
  savePreferences({ readAloud: { ...readPreferences().readAloud, ...patch } }).catch(() =>
    alert(m(msg("Could not save settings")), m(msg("Read aloud"))),
  );
}

const useReadAloudSettings = () => useAtomValue(preferencesAtom, (prefs) => prefs.readAloud);

function useEnvironmentLabel(environmentId: EnvironmentId | null): string | undefined {
  return useAtomValue(environmentPresentations.presentationsAtom, (presentations) =>
    environmentId === null ? undefined : presentations.get(environmentId)?.entry.target.label,
  );
}

function useSpeechCatalog(settings: ReadAloudSettings) {
  const atom = speechCatalogAtom(settings.environmentId, settings.provider);
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const value = AsyncResult.isSuccess(result) ? result.value : null;
  const catalog = value?.catalog ?? EMPTY_SPEECH_SYNTHESIS_CATALOG;
  return {
    catalog,
    keys: value?.keys ?? null,
    failed: AsyncResult.isFailure(result),
    waiting: result.waiting,
    refresh,
    model: catalog.models.find(({ id }) => id === (settings.model || catalog.defaultModel)),
  };
}

function useSystemVoices(wanted: boolean): ReadonlyArray<SpeechVoice> {
  const [voices, setVoices] = useState<ReadonlyArray<SpeechVoice>>([]);
  // Reads the installed voices from the system's speech engine.
  useEffect(() => {
    if (!wanted) return;
    let mounted = true;
    systemVoices().then(
      (value) => {
        if (mounted) setVoices(value);
      },
      () => {},
    );
    return () => {
      mounted = false;
    };
  }, [wanted]);
  return voices;
}

/** The voices to pick from; none when a provider takes any voice by its name. */
function useVoiceChoices(
  settings: ReadAloudSettings,
  model: ReturnType<typeof useSpeechCatalog>["model"],
): ReadonlyArray<{ readonly id: string; readonly name: string; readonly detail?: string }> {
  const system = settings.provider === "system";
  const installed = useSystemVoices(system);
  return system
    ? installed.map(({ identifier, name, language }) => ({
        id: identifier,
        name,
        detail: language,
      }))
    : (model?.voices ?? []).map((voice) => ({
        id: voice,
        name: model?.voiceNames?.[voice] ?? voice,
      }));
}

/** Reading answers aloud, as a part of the Voice page. */
export function ReadAloudSections() {
  const m = useMessages();
  const locale = useLocale();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const settings = useReadAloudSettings();
  const environment = useEnvironmentLabel(settings.environmentId);
  const speech = useSpeechCatalog(settings);
  const voices = useVoiceChoices(settings, speech.model);
  const reading = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
  );
  // The preview belongs to this screen, so leaving it stops the sample.
  useEffect(
    () => () => {
      if (readAloudController.getSnapshot().id === PREVIEW_ID) readAloudController.stop();
    },
    [],
  );
  const { provider } = settings;
  const { catalog } = speech;
  const onEnvironment = provider !== "off" && provider !== "system";
  const previewing = reading.id === PREVIEW_ID && reading.status !== "error";
  const speeds = new Intl.NumberFormat(locale);
  const problem =
    // Only the preview's failure belongs here; a reply's shows where it was read.
    (reading.id === PREVIEW_ID ? reading.error : undefined) ||
    (onEnvironment && speech.failed
      ? m(
          msg(
            "Could not load speech models. Check the environment connection and speech server setup.",
          ),
        )
      : catalog.error) ||
    undefined;

  return (
    <>
      <GroupedSection
        title={m(msg("Read aloud"))}
        problem={problem}
        footer={m(
          msg(
            "Hosted providers receive response text through your selected environment, use API billing, and share keys with dictation. A local model runs on that environment. Playback stops when you leave the thread.",
          ),
        )}
      >
        <ValueRow
          label={m(msg("Speech provider"))}
          value={
            provider === "off"
              ? m(msg({ context: "read aloud disabled" })`Off`)
              : provider === "system"
                ? m(msg("System voices"))
                : provider === "local"
                  ? (environment ?? m(msg("Unavailable environment")))
                  : m(
                      msg`${{ provider: READ_ALOUD_LABELS[provider] }} via ${{ environment: environment ?? m(msg("unavailable environment")) }}`,
                    )
          }
          chevron="right"
          onPress={() => navigation.push("ReadAloudProvider")}
        />
        {onEnvironment && catalog.supportsModelSelection && catalog.models.length > 0 ? (
          <ValueRow
            label={m(msg({ context: "text-to-speech model setting" })`Model`)}
            value={speech.model?.name || settings.model || m(msg("Choose a model"))}
            chevron="right"
            onPress={() => navigation.push("ReadAloudChoice", { kind: "model" })}
          />
        ) : null}
        {provider === "system" ||
        (onEnvironment && catalog.supportsVoiceSelection && catalog.models.length > 0) ? (
          <ValueRow
            label={m(msg({ context: "the speaker voice used to read text aloud" })`Voice`)}
            value={
              voices.find(({ id }) => id === settings.voice)?.name ||
              settings.voice ||
              m(msg({ context: "default voice" })`Default`)
            }
            chevron="right"
            onPress={() => navigation.push("ReadAloudChoice", { kind: "voice" })}
          />
        ) : null}
        {provider === "off" ? null : (
          <>
            <ChoiceMenuRow
              label={m(msg("Speed"))}
              options={READ_ALOUD_SPEEDS.map((speed) => ({
                id: String(speed),
                title: m(msg`${{ speed: speeds.format(speed) }}×`),
              }))}
              selected={String(settings.speed)}
              unselected={m(msg`${{ speed: speeds.format(settings.speed) }}×`)}
              onSelect={(speed) => changeReadAloud({ speed: Number(speed) })}
            />
            <ToggleRow
              title={m(msg("Background playback"))}
              value={settings.backgroundPlayback}
              onChange={(backgroundPlayback) => changeReadAloud({ backgroundPlayback })}
            />
            <ToggleRow
              title={m(msg("Skip code blocks"))}
              value={settings.skipCodeBlocks}
              onChange={(skipCodeBlocks) => changeReadAloud({ skipCodeBlocks })}
            />
            <ActionRow
              icon={previewing ? "stop.fill" : "play.fill"}
              title={previewing ? m(msg("Stop preview")) : m(msg("Play preview"))}
              onPress={() => {
                if (previewing) return readAloudController.stop();
                void readAloudController.start(
                  PREVIEW_ID,
                  m(
                    msg`This is ${{ product: "T3 Code" }}. Your agent’s response is ready to read aloud.`,
                  ),
                  settings,
                );
              }}
            />
          </>
        )}
      </GroupedSection>
      {onEnvironment && settings.environmentId !== null ? (
        <EnvironmentSpeechSections
          key={`${settings.environmentId}:${provider}`}
          environmentId={settings.environmentId}
          environment={environment ?? m(msg("This environment"))}
          local={provider === "local"}
          speech={speech}
        />
      ) : null}
    </>
  );
}

const isDownloading = (install: SpeechSynthesisModelInstall | undefined) =>
  install?.state === "downloading" || install?.state === "verifying";

/** The models that an environment downloads for reading aloud, and its key for a hosted provider. */
function EnvironmentSpeechSections(props: {
  readonly environmentId: EnvironmentId;
  readonly environment: string;
  readonly local: boolean;
  readonly speech: ReturnType<typeof useSpeechCatalog>;
}) {
  const { environment, speech } = props;
  const { catalog, model, refresh, waiting } = speech;
  const m = useMessages();
  const prepared = Option.getOrNull(
    useAtomValue(environmentSession.preparedConnectionValueAtom(props.environmentId)),
  );
  const canManage = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const [installing, setInstalling] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ readonly about: string; readonly text: string } | null>(
    null,
  );
  const downloading =
    (props.local && isDownloading(model?.install)) || isDownloading(catalog.wordTimingModel);
  // Polls the environment's download progress while it runs; the request in flight is waited for.
  useEffect(() => {
    if ((!downloading && installing === null) || waiting) return;
    const timer = setTimeout(refresh, 1_000);
    return () => clearTimeout(timer);
  }, [downloading, installing, waiting, refresh]);
  if (prepared === null) return null;

  const changeInstall = (action: "download" | "cancel" | "remove", id: string) => {
    if (action === "download") setInstalling(id);
    setProblem(null);
    void runSpeech(
      action === "download"
        ? downloadSpeechSynthesisModel(prepared, id)
        : action === "cancel"
          ? cancelSpeechSynthesisModelDownload(prepared, id)
          : removeSpeechSynthesisModel(prepared, id),
    )
      .catch((cause) =>
        setProblem({
          about: id,
          text: isSpeechModelBusyError(cause)
            ? m(
                msg(
                  "Only one model can be downloaded or changed at a time. Wait for the current one to finish, then try again.",
                ),
              )
            : action === "download"
              ? (speechModelDownloadErrorDetail(cause) ??
                m(
                  msg(
                    "Could not download the model. Check the environment’s connection and disk space.",
                  ),
                ))
              : m(msg("Could not change the model. Try again.")),
        }),
      )
      .finally(() => {
        setInstalling((current) => (current === id ? null : current));
        refresh();
      });
  };

  const installRow = (id: string, install: SpeechSynthesisModelInstall, name: string) => {
    if (installing === id || isDownloading(install)) {
      const percent = Math.round(((install.downloaded ?? 0) / install.size) * 100);
      return (
        <ActionRow
          icon="xmark.circle"
          title={m(msg`Cancel ${{ name }} download`)}
          line={
            install.state === "verifying"
              ? m(msg("Verifying…"))
              : m(msg`${{ percent }}% downloaded`)
          }
          disabled={!canManage}
          onPress={() => changeInstall("cancel", id)}
        />
      );
    }
    return install.state === "installed" ? (
      <ActionRow
        icon="trash"
        title={m(msg`Remove ${{ name }}`)}
        line={m(msg("Installed"))}
        destructive
        disabled={!canManage}
        onPress={() => changeInstall("remove", id)}
      />
    ) : (
      <ActionRow
        icon="arrow.down.circle"
        title={m(msg`Download ${{ name }}`)}
        line={m(msg`${{ size: Math.round(install.size / 1024 / 1024) }} MB`)}
        disabled={!canManage}
        onPress={() => changeInstall("download", id)}
      />
    );
  };
  const problemOf = (about: string) => (problem?.about === about ? problem.text : undefined);

  const keyProvider = catalog.apiKeyProvider;
  const company = keyProvider === null ? "" : CLOUD_SPEECH_PROVIDER_NAMES[keyProvider];
  const keySaved = keyProvider === null ? undefined : speech.keys?.[keyProvider];
  const saveKey = (key: string | null) => {
    if (keyProvider === null) return;
    setProblem(null);
    void runSpeech(setCloudSpeechKey(prepared, keyProvider, key)).then(refresh, () =>
      setProblem({
        about: "key",
        text:
          key === null
            ? m(msg("Could not remove the API key."))
            : m(msg("Could not save the API key.")),
      }),
    );
  };

  return (
    <>
      {props.local && model?.install ? (
        <GroupedSection
          title={m(msg("Local model"))}
          problem={problemOf(model.id)}
          footer={m(
            msg("Runs on the selected environment, so replies are read without leaving it."),
          )}
        >
          {installRow(model.id, model.install, model.name)}
        </GroupedSection>
      ) : null}
      {catalog.wordTimingModel ? (
        <GroupedSection
          title={m(msg("Word timing"))}
          problem={problemOf(WORD_TIMING_MODEL_ID)}
          footer={m(
            msg(
              "Follows each spoken word exactly and starts reading right at the word you pick. Without it, the highlight is estimated. The model is for non-commercial use only.",
            ),
          )}
        >
          {installRow(
            WORD_TIMING_MODEL_ID,
            catalog.wordTimingModel,
            m(msg("the word timing model")),
          )}
        </GroupedSection>
      ) : null}
      {keyProvider !== null && canManage ? (
        <>
          {keyProvider === "openrouter" ? (
            <OpenRouterSignIn prepared={prepared} disabled={false} onSignedIn={refresh} />
          ) : null}
          <GroupedSection
            title={m(msg("Speech API key"))}
            problem={
              problemOf("key") ??
              (keySaved === false
                ? m(msg`${{ environment }} has no ${{ company }} API key yet.`)
                : undefined)
            }
          >
            <ActionRow
              icon="key"
              title={keySaved ? m(msg("Replace saved API key")) : m(msg("Enter API key"))}
              onPress={() =>
                void promptSecret({
                  title: m(msg`${{ provider: company }} API key`),
                  message: m(msg`Saved on ${{ environment }} and shared with dictation.`),
                  placeholder: m(msg("API key")),
                  confirmText: m(msg("Save key")),
                }).then((key) => {
                  if (key?.trim()) saveKey(key.trim());
                })
              }
            />
            {keySaved ? (
              <ActionRow
                icon="trash"
                title={m(msg("Remove shared API key"))}
                destructive
                onPress={() =>
                  void confirmAlert({
                    title: m(msg`Remove the ${{ company }} key?`),
                    message: m(
                      msg`Everyone using ${{ company }} for dictation or read aloud on ${{ environment }} will lose access.`,
                    ),
                    confirmTitle: m(msg("Remove key")),
                    destructive: true,
                  }).then((confirmed) => {
                    if (confirmed) saveKey(null);
                  })
                }
              />
            ) : null}
          </GroupedSection>
        </>
      ) : null}
      {keyProvider !== null && !canManage && keySaved === false ? (
        <Note tone="danger">
          {m(
            msg`${{ environment }} has no ${{ company }} API key. Ask an administrator there to add one.`,
          )}
        </Note>
      ) : null}
    </>
  );
}

/** Who reads: nobody, this iPhone, an environment's own model, or a hosted service. */
export function ReadAloudProviderScreen() {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const settings = useReadAloudSettings();
  const environments = [...useAtomValue(environmentPresentations.presentationsAtom).values()].map(
    ({ entry, serverConfig }) => ({
      id: entry.target.environmentId,
      label: entry.target.label,
      icon: MACHINE_SYMBOLS[resolveEnvironmentMachineKind(serverConfig ?? null)],
    }),
  );
  const choose = (
    provider: ReadAloudSettings["provider"],
    environmentId: EnvironmentId | null = null,
  ) => {
    if (settings.provider !== provider || settings.environmentId !== environmentId) {
      changeReadAloud({ provider, environmentId, model: "", voice: "" });
    }
    navigation.goBack();
  };
  const chooseCloud = async (
    provider: CloudSpeechSynthesisProvider,
    environmentId: EnvironmentId,
    environment: string,
  ) => {
    const same = settings.provider === provider && settings.environmentId === environmentId;
    const name = READ_ALOUD_LABELS[provider];
    const confirmed =
      same ||
      (await confirmAlert({
        title: m(msg`Read replies aloud with ${{ name }}?`),
        message: m(
          msg`Replies you play are sent to ${{ company: CLOUD_SPEECH_PROVIDER_NAMES[provider] }} through ${{ environment }}, which bills its API key. The key is shared with dictation.`,
        ),
        confirmTitle: m(msg`Use ${{ provider: name }}`),
      }));
    if (confirmed) choose(provider, environmentId);
  };
  return (
    <SettingsPage>
      <GroupedSection>
        <ChoiceRow
          title={m(msg({ context: "read aloud disabled" })`Off`)}
          selected={settings.provider === "off"}
          onPress={() => choose("off")}
        />
        <ChoiceRow
          title={m(msg("System voices"))}
          selected={settings.provider === "system"}
          onPress={() => choose("system")}
        />
      </GroupedSection>
      {environments.length === 0 ? null : (
        <GroupedSection title={m(msg("On an environment"))}>
          {environments.map(({ id, label, icon }) => (
            <ChoiceRow
              key={id}
              icon={icon}
              title={label}
              selected={settings.provider === "local" && settings.environmentId === id}
              onPress={() => choose("local", id)}
            />
          ))}
        </GroupedSection>
      )}
      {environments.map(({ id, label }) => (
        <GroupedSection key={id} title={m(msg`Cloud via ${{ environment: label }}`)}>
          {CloudSpeechSynthesisProvider.literals.map((provider) => (
            <ChoiceRow
              key={provider}
              title={READ_ALOUD_LABELS[provider]}
              selected={settings.provider === provider && settings.environmentId === id}
              onPress={() => void chooseCloud(provider, id, label)}
            />
          ))}
        </GroupedSection>
      ))}
    </SettingsPage>
  );
}

/** Holds a voice being typed for the provider it was opened for. */
function createVoiceField({ provider, environmentId }: ReadAloudSettings) {
  let typed: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(timer);
    const voice = typed?.trim();
    typed = null;
    const now = readPreferences().readAloud;
    if (voice === undefined || voice === now.voice) return;
    if (now.provider === provider && now.environmentId === environmentId) {
      changeReadAloud({ voice });
    }
  };
  return {
    save,
    discard: () => {
      clearTimeout(timer);
      typed = null;
    },
    type: (text: string) => {
      typed = text;
      clearTimeout(timer);
      timer = setTimeout(save, 400);
    },
  };
}

/** A provider's models or voices, by name or id. */
export function ReadAloudChoiceScreen() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { kind } = useRoute().params as SettingsRoutes["ReadAloudChoice"];
  const settings = useReadAloudSettings();
  const { catalog, model } = useSpeechCatalog(settings);
  const voices = useVoiceChoices(settings, model);
  const [query, setQuery] = useState("");
  const defaultVoice = { id: "", name: m(msg({ context: "default voice" })`Default`) };
  // Such a provider takes any voice by its name.
  const typed = kind === "voice" && settings.provider !== "system" && voices.length === 0;
  // Saved after a pause in typing, or when the page closes: each save stops what is read.
  const [voiceField] = useState(() => createVoiceField(settings));
  useEffect(() => voiceField.save, [voiceField]);
  const choices: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly detail?: string;
  }> =
    kind === "voice"
      ? [defaultVoice, ...voices]
      : catalog.models.map(({ id, name, install, recommended }) => ({
          id,
          name,
          ...(install === undefined
            ? { detail: id }
            : recommended === true
              ? { detail: m(msg("Recommended")) }
              : {}),
        }));
  const selected = kind === "voice" ? settings.voice : (model?.id ?? settings.model);
  const needle = foldSearchText(query.trim());
  const shown = choices.filter(({ id, name, detail }) =>
    foldSearchText(`${name} ${id} ${detail ?? ""}`).includes(needle),
  );
  const title =
    kind === "voice"
      ? m(msg({ context: "the speaker voice used to read text aloud" })`Voice`)
      : m(msg({ context: "text-to-speech model setting" })`Model`);
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        title={{ text: title }}
        {...(typed
          ? {}
          : {
              search: {
                placeholder:
                  kind === "voice" ? m(msg("Search voices")) : m(msg("Search speech models")),
                onChange: setQuery,
              },
            })}
      />
      <SettingsPage lazy gap={0}>
        {typed ? (
          <View key="typed" layout={{ paddingBottom: 12 }}>
            <GroupedSection>
              <View layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 6, paddingBottom: 6 }}>
                <TextInput
                  defaultValue={settings.voice}
                  placeholder={m(msg("Default voice"))}
                  onTextChanged={(change) => voiceField.type(change.text)}
                  layout={{ height: 40 }}
                />
              </View>
            </GroupedSection>
          </View>
        ) : null}
        {shown.length > 0 ? null : (
          <Note key="empty">
            {kind === "voice" ? m(msg("No voice matches.")) : m(msg("No speech model matches."))}
          </Note>
        )}
        {/* One List cell per row, so a long catalog only mounts the rows on screen. */}
        {shown.map(({ id, name, detail }, index) => (
          <View
            key={`choice:${id}`}
            layout={{ overflow: "hidden" }}
            style={{
              background: theme.groupedCard,
              cornerRadius: index === 0 || index === shown.length - 1 ? 24 : 0,
              maskedCorners: [
                ...(index === 0 ? (["topLeft", "topRight"] as const) : []),
                ...(index === shown.length - 1 ? (["bottomLeft", "bottomRight"] as const) : []),
              ],
            }}
          >
            <ChoiceRow
              title={name}
              {...(detail === undefined || detail === name ? {} : { description: detail })}
              selected={id === selected}
              onPress={() => {
                voiceField.discard();
                changeReadAloud(kind === "voice" ? { voice: id } : { model: id, voice: "" });
                navigation.goBack();
              }}
            />
          </View>
        ))}
      </SettingsPage>
    </View>
  );
}
