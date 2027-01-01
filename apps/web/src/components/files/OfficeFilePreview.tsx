import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { T } from "gt-react";
import { useState } from "react";

import { lazyPanel } from "~/lib/lazyPanel";
import { FileSurfaceLoading } from "./fileSurfaceChrome";

const OfficeViewer = lazyPanel(() => import("./OfficeViewer"), <FileSurfaceLoading />);
// VITE_WITHOUT_OFFICE_VIEWER leaves this viewer out of a build. Agents still read the text of attached Office files.
const OpenXmlOfficeViewer =
  import.meta.env.VITE_WITHOUT_OFFICE_VIEWER === "1"
    ? null
    : lazyPanel(() => import("./OpenXmlOfficeViewer"), <FileSurfaceLoading />);

export function OfficeFilePreview(props: {
  readonly src: string;
  readonly name: string;
  readonly kind: OfficePreviewKind;
  readonly sizeBytes?: number;
  readonly isLocalFile?: boolean;
  readonly onLoad?: () => void;
}) {
  const [loadAnyway, setLoadAnyway] = useState(false);
  const allowLargeFile = props.isLocalFile === true || loadAnyway;
  const key = JSON.stringify([props.src, props.kind, props.sizeBytes, allowLargeFile]);
  const source = { ...props, allowLargeFile, onLoadAnyway: () => setLoadAnyway(true) };
  return props.kind === "docx" || props.kind === "xlsx" || props.kind === "pptx" ? (
    OpenXmlOfficeViewer ? (
      <OpenXmlOfficeViewer key={key} {...source} kind={props.kind} />
    ) : (
      <div
        role="status"
        className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-sm font-medium"
      >
        <T>No preview for this file</T>
      </div>
    )
  ) : (
    <OfficeViewer key={key} {...source} kind={props.kind} />
  );
}
