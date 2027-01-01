import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  addableTaskFolderRepositories,
  pinnableThreadRepositories,
  repositorySectionSummary,
  threadChangedRepositories,
  threadRepositorySections,
  type ThreadRepositorySection,
} from "@t3tools/client-runtime/state/thread-repositories";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../../i18n/messages.ts";
import { filesystemEnvironment, useFilesystemReadAccess } from "../../../state/filesystem.ts";
import { commandError, formatQueryError } from "../../../state/forge.ts";
import { useOptionalAtomValue } from "../../../state/optionalAtom.ts";
import { appAtomRegistry } from "../../../state/registry.ts";
import { environmentThreadDetails } from "../../../state/threads.ts";
import { vcsEnvironment } from "../../../state/vcs.ts";
import { GroupedRow, GroupedSection } from "../../../ui/Grouped.tsx";
import { showAlert } from "../../../ui/uikit.ts";
import { pinRepositoryToThread, useThreadRepositoryPins } from "./threadRepositoryPins.ts";

function RepositoryRow(props: {
  readonly environmentId: EnvironmentId;
  readonly section: ThreadRepositorySection;
  readonly onOpen: (section: ThreadRepositorySection) => void;
}) {
  const m = useMessages();
  // Local status only: a remote read for every listed repository would fetch on a timer.
  const result = useAtomValue(
    vcsEnvironment.status({
      environmentId: props.environmentId,
      input: { cwd: props.section.cwd, includeRemote: false },
    }),
  );
  const summary = repositorySectionSummary(AsyncResult.getOrElse(result, () => null));
  const description = () => {
    if (summary === null) {
      return result._tag === "Failure"
        ? (formatQueryError(result.cause) ?? m(msg("Checking status")))
        : m(msg("Checking status"));
    }
    if (!summary.isRepository) return m(msg("Not a Git repository"));
    const branch = summary.branch ?? m(msg("Detached HEAD"));
    return summary.changedFiles === 0 ? m(msg`${{ branch }} · Clean`) : branch;
  };
  return (
    <GroupedRow
      icon="folder"
      title={props.section.name}
      subtitle={description()}
      {...(summary?.isRepository && summary.pullRequest
        ? { detail: `#${summary.pullRequest.number}` }
        : {})}
      chevron
      onPress={() => props.onOpen(props.section)}
    />
  );
}

/**
 * apps/mobile's ThreadRepositoryRows: the tracked repositories a thread changed or the user added,
 * or the worktrees in its task folder, and a picker for the others.
 */
export function ThreadRepositoryRows(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  /** The thread's own folder, which has its own Git controls when it is a repository. */
  readonly threadCwd: string | null;
  /**
   * The thread's task folder. Its repositories are then the only ones listed, each bound to the
   * thread's own worktree of it, and adding one creates that worktree.
   */
  readonly taskFolder: TaskFolder | null;
  /** False when the thread reaches no tracked repository: it lists only what it changed. */
  readonly reachesTracked: boolean;
  readonly onTaskFolderChange: () => void;
  /** Says so when no repository is listed, instead of leaving the section blank. */
  readonly explainsEmpty: boolean;
  readonly onOpen: (section: ThreadRepositorySection) => void;
}) {
  const { threadRef, taskFolder } = props;
  const m = useMessages();
  const projection =
    useAtomValue(environmentThreadDetails.threadOutlineAtom(threadRef))?.projection ?? null;
  const pinned = useThreadRepositoryPins(threadRef);
  const { canReadFiles } = useFilesystemReadAccess(threadRef.environmentId);
  const canAddWorktree = useAtomValue(
    filesystemEnvironment.addTaskFolderRepository.permissionAtom(threadRef.environmentId),
  );
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [addingName, setAddingName] = useState<string | null>(null);
  const offersPicker =
    props.reachesTracked && canReadFiles && (taskFolder === null || canAddWorktree);
  // The folder list is read only when someone asks for it.
  const foldersResult = useOptionalAtomValue(
    offersPicker && isPickerOpen
      ? filesystemEnvironment.listFolders({
          environmentId: threadRef.environmentId,
          input: { projectId: props.projectId },
        })
      : null,
  );
  const folders =
    foldersResult === null ? null : AsyncResult.getOrElse(foldersResult, () => null)?.folders;

  const sections = threadRepositorySections({
    changed: projection === null ? [] : threadChangedRepositories(projection),
    pinned,
    threadCwd: props.threadCwd,
    showAll: true,
    taskFolder,
    reachesTracked: props.reachesTracked,
  });
  const addable =
    folders == null
      ? null
      : taskFolder === null
        ? pinnableThreadRepositories({ folders, sections, threadCwd: props.threadCwd })
        : addableTaskFolderRepositories({ folders, taskFolder });
  const explainsEmpty =
    sections.visible.length === 0 && props.explainsEmpty && props.reachesTracked;
  if (sections.visible.length === 0 && !explainsEmpty && !offersPicker) return null;

  const addWorktree = async (name: string, repositoryPath: string) => {
    if (addingName !== null) return;
    setAddingName(name);
    setIsPickerOpen(false);
    const result = await runAtomCommand(
      appAtomRegistry,
      filesystemEnvironment.addTaskFolderRepository,
      {
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, repositoryPath },
      },
      { reportFailure: false },
    );
    setAddingName(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      void showAlert(m(msg`Could not add ${{ name }}`), commandError(result) ?? "");
      return;
    }
    props.onTaskFolderChange();
  };

  return (
    <GroupedSection
      title={m(msg("Repositories"))}
      {...(explainsEmpty
        ? {
            footer:
              taskFolder === null
                ? m(msg("Repositories appear here once this thread changes them."))
                : m(msg("This thread has no repository worktrees yet.")),
          }
        : {})}
    >
      {sections.visible.map((section) => (
        <RepositoryRow
          key={section.key}
          environmentId={threadRef.environmentId}
          section={section}
          onOpen={props.onOpen}
        />
      ))}
      {offersPicker ? (
        <GroupedRow
          key="other"
          icon="folder.badge.plus"
          title={
            addingName === null
              ? m(msg("Other repositories…"))
              : m(msg`Adding a worktree of ${{ name: addingName }}…`)
          }
          {...(isPickerOpen || addingName !== null
            ? {}
            : {
                subtitle:
                  taskFolder === null
                    ? m(msg("Add a tracked repository to this thread"))
                    : m(msg("Add a worktree of a tracked repository")),
              })}
          disabled={addingName !== null}
          onPress={() => setIsPickerOpen((current) => !current)}
        />
      ) : null}
      {offersPicker && isPickerOpen ? (
        addable === null ? (
          <GroupedRow
            key="loading"
            title={
              (foldersResult?._tag === "Failure" ? formatQueryError(foldersResult.cause) : null) ??
              m(msg("Loading repositories…"))
            }
          />
        ) : addable.length === 0 ? (
          <GroupedRow key="none" title={m(msg("No other repositories"))} />
        ) : (
          addable.map((repository) => (
            <GroupedRow
              key={repository.repositoryPath}
              icon="plus"
              title={repository.name}
              onPress={() => {
                if (taskFolder !== null) {
                  void addWorktree(repository.name, repository.repositoryPath);
                  return;
                }
                pinRepositoryToThread(threadRef, repository);
                setIsPickerOpen(false);
              }}
            />
          ))
        )
      ) : null}
    </GroupedSection>
  );
}
