import type { TopicProjectDocWriteRequest } from "@t3tools/contracts/topicProject";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { isTopicProjectText } from "@t3tools/client-runtime/topic-project-details";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { pickTextFiles } from "../../state/composerAttachments.ts";

/** The server's limit, checked first so a huge file is never read into memory. */
const MAX_FILE_BYTES = 30 * 1024 * 1024;

/** Lets the user pick text files. Files that cannot be used come back as messages to show. */
export async function pickTopicProjectFiles(): Promise<{
  readonly files: ReadonlyArray<TopicProjectDocWriteRequest>;
  readonly errors: ReadonlyArray<string>;
}> {
  let picked: Awaited<ReturnType<typeof pickTextFiles>>;
  try {
    picked = await pickTextFiles(MAX_FILE_BYTES);
  } catch (cause) {
    return {
      files: [],
      errors: [errorDisplayMessage(cause, m) ?? m(msg("Could not open the file picker."))],
    };
  }
  const files: TopicProjectDocWriteRequest[] = [];
  const errors: string[] = [];
  for (const { name, text } of picked) {
    const fileName = name.trim();
    if (text === "too-large") {
      errors.push(`${fileName}: ${m(msg("A document can be at most 30 MB."))}`);
    } else if (text === null || !isTopicProjectText(text.content)) {
      errors.push(`${fileName}: ${m(msg("Only text files can be added to a project."))}`);
    } else {
      files.push({ fileName, content: text.content });
    }
  }
  return { files, errors };
}
