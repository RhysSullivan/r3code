import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  linkBatchBlockLabel,
  linkBatchCandidates,
  linkBatchFailureLabel,
  type LinkBatchOutcome,
  linkBatchSummary,
  linkListState,
  runLinkBatch,
} from "@t3tools/client-runtime/link-batch";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { MACHINE_SYMBOLS } from "@t3tools/client-runtime/machine-symbols";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope, type AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Result from "effect/Result";
import { msg, n, part, plural } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import {
  mintPairingCodeOn,
  peerLinkEnvironment,
  useLinkableMachines,
} from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentsWithScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { LINK_ACCESS_CHOICES } from "../thread/LinkRequestCard.tsx";
import { ActionRow, ChoiceRow, Note, SettingsPage } from "./controls.tsx";

const NO_MACHINES: ReadonlySet<EnvironmentId> = new Set();
const NO_OUTCOMES: ReadonlyMap<EnvironmentId, LinkBatchOutcome> = new Map();

/** Offers a batch link from `environmentId` once this app has two other machines saved. */
export function LinkSeveralAction(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly machineCount: number;
}) {
  const m = useMessages();
  const { environmentId } = props;
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const offered = useAtomValue(environmentPresentations.presentationAtom(environmentId), (entry) =>
    offersLinkedEnvironments(entry?.serverConfig),
  );
  const canLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(environmentId));
  if (!canLink || !offered || props.machineCount < 3) return null;
  return (
    <Button
      label={m(msg`Link several machines to ${{ environment: props.environmentLabel }}…`)}
      onPress={() => navigation.push("LinkSeveral", { environmentId })}
      fullWidth
    />
  );
}

/**
 * apps/mobile's LinkSeveralSheet. Each pairing code is minted on its machine and passed straight
 * to the linking environment; none is ever held in state, shown, or logged.
 */
export function LinkSeveralScreen() {
  const m = useMessages();
  const { environmentId } = useRoute().params as SettingsRoutes["LinkSeveral"];
  const navigation = useNavigation();
  const machines = useLinkableMachines(environmentId);
  // The same shared list `useLinkableMachines` reads `linked` from.
  const listAtom = peerLinkEnvironment.list({ environmentId, input: {} });
  const links = useAtomValue(listAtom);
  const linksError =
    links._tag === "Failure"
      ? (errorDisplayMessage(Cause.squash(links.cause), m) ?? String(Cause.squash(links.cause)))
      : null;
  const linksState = linkListState({
    data: AsyncResult.getOrElse(links, () => null),
    error: linksError,
  });
  const writable = useEnvironmentsWithScope(machines, AuthAccessWriteScope);
  const [selected, setSelected] = useState(NO_MACHINES);
  const [access, setAccess] = useState<AuthMcpClientAccess>("approval-required");
  const [outcomes, setOutcomes] = useState(NO_OUTCOMES);
  const [linking, setLinking] = useState(NO_MACHINES);
  // Two taps can both run before a re-render; this guard is synchronous.
  const inFlight = useRef(false);
  const candidates = linkBatchCandidates(machines, writable, linksState);
  const selectable = candidates.flatMap(({ machine, blocked }) =>
    blocked === null && outcomes.get(machine.environmentId)?.kind !== "linked" ? [machine] : [],
  );
  const chosen = selectable.filter((machine) => selected.has(machine.environmentId));
  const busy = linking.size > 0;
  const summary = linkBatchSummary(outcomes);
  const allChosen = selectable.length > 0 && chosen.length === selectable.length;
  const refreshLinks = () => appAtomRegistry.refresh(listAtom);

  const toggle = (id: EnvironmentId) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const submit = async () => {
    if (inFlight.current || chosen.length === 0) return;
    inFlight.current = true;
    setLinking(new Set(chosen.map((machine) => machine.environmentId)));
    const results = await runLinkBatch({
      machines: chosen,
      access,
      mint: mintPairingCodeOn,
      link: async (input) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          peerLinkEnvironment.linkInBatch,
          { environmentId, input },
          // The failure cause holds the request, and with it the code; keep it out of the console.
          { reportFailure: false, reportDefect: false },
        );
        return result._tag === "Success"
          ? Result.succeed(result.value)
          : Result.fail(squashAtomCommandFailure(result));
      },
      refreshLinks,
      onOutcome: (id, outcome) => {
        setOutcomes((current) => new Map(current).set(id, outcome));
        setLinking((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      },
    });
    inFlight.current = false;
    setLinking(NO_MACHINES);
    // What failed stays picked, so linking again retries only those.
    setSelected(new Set(linkBatchSummary(results).failed));
  };

  const statusOf = (id: EnvironmentId, blocked: (typeof candidates)[number]["blocked"]) => {
    const outcome = outcomes.get(id);
    if (linking.has(id)) return m(msg("Linking…"));
    if (outcome?.kind === "linked") {
      return m(msg({ context: "status of a machine that was just linked" })`Linked`);
    }
    if (outcome?.kind === "failed") {
      const failure = linkBatchFailureLabel(outcome.failure, m);
      return outcome.detail === null ? failure : `${failure}: ${outcome.detail}`;
    }
    return blocked === null ? null : linkBatchBlockLabel(blocked, m);
  };

  return (
    <SettingsPage>
      <Note key="intro">
        {m(
          msg(
            "Agents here can then launch, message and wait on threads on each machine you pick. Each appears under Clients in that machine's Sharing & access, where it can be revoked.",
          ),
        )}
      </Note>
      {candidates.length === 0 ? (
        <Note key="none">
          {m(msg("This app knows no other machines. Add them under Environments first."))}
        </Note>
      ) : null}
      {candidates.length === 0 || linksState !== "failed" ? null : (
        <GroupedSection
          key="failed"
          footer={m(
            msg`Could not check which machines are already linked, so none can be picked: ${{ error: linksError ?? "" }}`,
          )}
        >
          <ActionRow
            icon="arrow.clockwise"
            title={m(msg("Retry"))}
            disabled={links.waiting}
            onPress={refreshLinks}
          />
        </GroupedSection>
      )}
      {candidates.length === 0 ? null : (
        <GroupedSection
          key="machines"
          title={m(msg("Machines"))}
          {...(linksState === "loading"
            ? { footer: m(msg("Checking which machines are already linked…")) }
            : {})}
        >
          {candidates.map(({ machine, blocked }) => {
            const id = machine.environmentId;
            const status = statusOf(id, blocked);
            const available = blocked === null && outcomes.get(id)?.kind !== "linked";
            return (
              <ChoiceRow
                key={id}
                icon={MACHINE_SYMBOLS[machine.machine]}
                title={machine.label}
                {...(status === null ? {} : { description: status })}
                multiple
                selected={available && selected.has(id)}
                disabled={busy || !available}
                onPress={() => toggle(id)}
              />
            );
          })}
          <ActionRow
            icon="checkmark.circle"
            title={allChosen ? m(msg("Select none")) : m(msg("Select all"))}
            disabled={busy || selectable.length === 0}
            onPress={() =>
              setSelected(
                allChosen
                  ? NO_MACHINES
                  : new Set(selectable.map((machine) => machine.environmentId)),
              )
            }
          />
        </GroupedSection>
      )}
      <GroupedSection key="access" title={m(msg("What agents here may do there"))}>
        {LINK_ACCESS_CHOICES.map((choice) => (
          <ChoiceRow
            key={choice.access}
            title={m(choice.label)}
            description={m(choice.description)}
            selected={choice.access === access}
            disabled={busy}
            onPress={() => setAccess(choice.access)}
          />
        ))}
      </GroupedSection>
      {outcomes.size === 0 || busy ? null : (
        <Note key="summary">
          {summary.failed.length === 0
            ? m(
                msg`${plural(
                  { linked: summary.linked },
                  { one: part`Linked ${n} machine.`, other: part`Linked ${n} machines.` },
                )}`,
              )
            : m(
                msg`Linked ${{ linked: summary.linked }} of ${{ total: outcomes.size }}. The ones that failed stay selected, so you can try them again.`,
              )}
        </Note>
      )}
      <Button
        key="link"
        label={
          busy
            ? m(msg("Linking…"))
            : m(
                msg`${plural(
                  { count: chosen.length },
                  { one: part`Link ${n} machine`, other: part`Link ${n} machines` },
                )}`,
              )
        }
        disabled={busy || chosen.length === 0}
        onPress={() => void submit()}
        tone="primary"
        fullWidth
      />
      <Button
        key="close"
        label={outcomes.size > 0 ? m(msg("Done")) : m(msg("Cancel"))}
        disabled={busy}
        onPress={() => navigation.goBack()}
        fullWidth
      />
    </SettingsPage>
  );
}
