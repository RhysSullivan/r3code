import { isScratchProject } from "./state/projects.ts";
import { ProjectIconColor, type ProjectIconOverride } from "@t3tools/contracts/project";
import { isProjectFaviconFallbackUrl } from "@t3tools/shared/projectFavicon";
import { projectMonogram } from "@t3tools/shared/projectMonogram";

export type ProjectIconGlyph =
  | { readonly kind: "emoji"; readonly emoji: string }
  | { readonly kind: "monogram"; readonly text: string; readonly color: ProjectIconColor };

/** Hermes lacks Intl.Segmenter; fold combining marks into base characters instead. */
export function countGlyphs(text: string): number {
  return Array.from(text.replace(/\p{M}/gu, "")).length;
}

function projectMonogramColor(projectName: string): ProjectIconColor {
  // Same mapping as en-US, but Hermes on Android routes the locale-aware call through Java (~5 ms each).
  const seed = projectName.normalize("NFKC").trim().toLowerCase() || "project";
  let index = 0;
  for (const glyph of seed) {
    index = (index * 31 + (glyph.codePointAt(0) ?? 0)) % ProjectIconColor.literals.length;
  }
  return ProjectIconColor.literals[index] ?? "blue";
}

export function projectAutoMonogram(projectTitle: string): ProjectIconGlyph | null {
  if (!projectTitle.trim()) return null;
  return {
    kind: "monogram",
    text: projectMonogram(projectTitle),
    color: projectMonogramColor(projectTitle),
  };
}

export function resolveProjectIconGlyph(
  projectIcon: ProjectIconOverride | null | undefined,
  projectTitle: string,
): ProjectIconGlyph | null {
  switch (projectIcon?.kind) {
    case "emoji":
      return { kind: "emoji", emoji: projectIcon.emoji };
    case "monogram":
      return { kind: "monogram", text: projectIcon.text, color: projectIcon.color };
    case "lucide":
      return { kind: "monogram", text: projectMonogram(projectTitle), color: projectIcon.color };
    case undefined:
      return null;
  }
}

export type ProjectChipIcon = { readonly kind: "favicon"; readonly uri: string } | ProjectIconGlyph;

interface ProjectChipIconSource {
  readonly title: string;
  readonly workspaceRoot: string;
  readonly projectIcon?: ProjectIconOverride | null | undefined;
}

export function resolveProjectChipIcon<Project extends ProjectChipIconSource>(
  project: Project,
  scratchWorkspaceRoot: string | null | undefined,
  faviconUrl: (source: Project) => string | null,
  fallbacks: ReadonlyArray<Project> = [],
): ProjectChipIcon | null {
  if (isScratchProject(project, scratchWorkspaceRoot)) return null;
  for (const source of [project, ...fallbacks]) {
    const glyph = resolveProjectIconGlyph(source.projectIcon, project.title);
    if (glyph) return glyph;
    const url = faviconUrl(source);
    if (url && !isProjectFaviconFallbackUrl(url)) return { kind: "favicon", uri: url };
  }
  return projectAutoMonogram(project.title);
}
