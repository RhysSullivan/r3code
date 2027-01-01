import {
  TOPIC_PROJECT_SHAPE_MAX_CHARS,
  parseTopicProjectShapeIcon,
  topicProjectShapeIcon,
} from "@t3tools/contracts/topicProject";

/** What says nothing about how a shape looks. */
const HARMLESS =
  /^(?:xmlns(?::\w+)?|xml:space|version|id|class|role|focusable|(?:data|aria)-[\w-]+)$/;
const NUMBER = /^[\d.]+(?:px)?$/;

/**
 * The plain shapes of an SVG in one color, or what is wrong with it. Only a view box and path data
 * are taken from the file. All that could change how they look is refused rather than left out,
 * so that a logo is never drawn wrong.
 */
export function topicProjectIconSvg(
  svg: string,
): { readonly icon: string } | { readonly problem: string } {
  const refuse = (problem: string) => ({ problem });
  if (svg.length > 8 * TOPIC_PROJECT_SHAPE_MAX_CHARS) return refuse("it is over 64 KB");
  const text = svg.replace(/^\uFEFF?\s*(?:<\?xml[^>]*\?>)?/u, "").replace(/<!--[\s\S]*?-->/gu, "");
  const paths: Array<{ d: string; fillRule: "nonzero" | "evenodd" }> = [];
  const colors = new Set<string>();
  /** What each open element hands down. */
  const open: Array<{ tag: string; fill: string; fillRule: string }> = [];
  let viewBox: string | undefined;
  let rest = text.trim();
  while (rest !== "") {
    const token =
      /^<(\/)?([A-Za-z]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/)?>|^[^<]+/u.exec(rest);
    if (token === null) return refuse("it is not a plain SVG");
    rest = rest.slice(token[0].length);
    const [, closes, tag, list = "", closesItself] = token;
    const parent = open.at(-1);
    if (tag === undefined) {
      if (token[0].trim() !== "" && parent?.tag !== "title") return refuse("it holds text");
      continue;
    }
    if (closes !== undefined) {
      if (parent?.tag !== tag) return refuse("it is not a plain SVG");
      open.pop();
      if (open.length === 0 && rest.trim() !== "") return refuse("it is not a plain SVG");
      continue;
    }
    if (
      !["svg", "g", "path", "title"].includes(tag) ||
      (tag === "svg") !== (parent === undefined)
    ) {
      return refuse(`it has a <${tag}>, and only <path> shapes can be used`);
    }
    const own = new Map(
      [...list.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)].map((match) => [
        match[1]!,
        (match[2] ?? match[3] ?? "").trim(),
      ]),
    );
    const fill = own.get("fill") ?? parent?.fill ?? "black";
    const fillRule = own.get("fill-rule") ?? parent?.fillRule ?? "nonzero";
    for (const [name, value] of own) {
      const isKnown =
        HARMLESS.test(name) ||
        name === "fill" ||
        name === "fill-rule" ||
        (tag === "path" && name === "d") ||
        (tag === "svg" &&
          (name === "viewBox" || ((name === "width" || name === "height") && value !== "")));
      if (!isKnown) return refuse(`its ${name} attribute cannot be used`);
    }
    if (tag === "svg") {
      const [width = "", height = ""] = [own.get("width"), own.get("height")];
      viewBox =
        own
          .get("viewBox")
          ?.split(/[\s,]+/u)
          .join(" ") ??
        (NUMBER.test(width) && NUMBER.test(height)
          ? `0 0 ${Number.parseFloat(width)} ${Number.parseFloat(height)}`
          : undefined);
    }
    if (tag === "path") {
      if (fill === "none") return refuse("it has a <path> without a fill");
      if (fillRule !== "nonzero" && fillRule !== "evenodd") return refuse("it is not a plain SVG");
      colors.add(fill.toLowerCase());
      // A first `m` counts from zero, and the points right after it from there.
      const d = (own.get("d") ?? "").replace(/\s+/gu, " ");
      paths.push({ d: d.startsWith("m") ? `M0 0${d}` : d, fillRule });
    }
    if (closesItself === undefined) open.push({ tag, fill, fillRule });
  }
  if (open.length > 0 || viewBox === undefined) return refuse("it is not a complete SVG");
  if (paths.length === 0) return refuse("it has no <path>");
  if (colors.size > 1) return refuse("it has several colors, so it has to be a PNG");
  const icon = topicProjectShapeIcon({ viewBox, paths });
  if (icon.length > TOPIC_PROJECT_SHAPE_MAX_CHARS) {
    return refuse("its shapes take over 8 KB, so it needs fewer points or decimals");
  }
  return parseTopicProjectShapeIcon(icon)?.paths.length === paths.length
    ? { icon }
    : refuse("its shapes are damaged");
}
