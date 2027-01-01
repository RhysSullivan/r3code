import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "./atom-registry";

export {
  questionAttachmentDraftKey,
  questionAttachmentDraftPrefix,
} from "@t3tools/client-runtime/state/question-attachment-draft-key";

export const questionAttachmentPreparationAtom = Atom.make<Record<string, number>>({}).pipe(
  Atom.keepAlive,
);
export function changeQuestionAttachmentPreparation(key: string, delta: number): void {
  const counts = appAtomRegistry.get(questionAttachmentPreparationAtom);
  if (delta < 0 && !(key in counts)) return;
  appAtomRegistry.set(questionAttachmentPreparationAtom, {
    ...counts,
    [key]: Math.max(0, (counts[key] ?? 0) + delta),
  });
}
