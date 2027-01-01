import type { TopicProjectDocWriteRequest } from "@t3tools/contracts/topicProject";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { getMessages, msg } from "gt-react-native";

import { removePickerCacheFiles } from "../../lib/composerImages";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { isTopicProjectText } from "./topicProjects";

/** The server's limit, checked first so a huge file is never read into memory. */
const MAX_FILE_BYTES = 30 * 1024 * 1024;

export type PickedTopicProjectFile = TopicProjectDocWriteRequest;

/** Lets the user pick text files. Files that cannot be used come back as messages to show. */
export async function pickTopicProjectFiles(): Promise<{
  readonly files: ReadonlyArray<PickedTopicProjectFile>;
  readonly errors: ReadonlyArray<string>;
}> {
  const m = await getMessages();
  const [{ getDocumentAsync }, { File }] = await Promise.all([
    import("expo-document-picker"),
    import("expo-file-system"),
  ]);
  const endHandoff = beginForegroundHandoff();
  let picked: Awaited<ReturnType<typeof getDocumentAsync>>;
  try {
    picked = await getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  } catch (cause) {
    return {
      files: [],
      errors: [errorDisplayMessage(cause, m) ?? m(msg("Could not open the file picker."))],
    };
  } finally {
    endHandoff();
  }
  if (picked.canceled) return { files: [], errors: [] };
  const files: PickedTopicProjectFile[] = [];
  const errors: string[] = [];
  for (const asset of picked.assets) {
    const fileName = asset.name.trim();
    if ((asset.size ?? 0) > MAX_FILE_BYTES) {
      errors.push(`${fileName}: ${m(msg("A document can be at most 30 MB."))}`);
      continue;
    }
    const content = await new File(asset.uri).text().catch(() => null);
    if (content === null || !isTopicProjectText(content)) {
      errors.push(`${fileName}: ${m(msg("Only text files can be added to a project."))}`);
      continue;
    }
    files.push({ fileName, content });
  }
  await removePickerCacheFiles(picked.assets.map((asset) => asset.uri));
  return { files, errors };
}
