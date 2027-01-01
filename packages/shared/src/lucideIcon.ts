import { type IconNode, icons, type Icons } from "lucide";

const iconsByName: Icons = icons;

export const lucideIconNames = (): ReadonlyArray<string> =>
  Object.keys(icons).map((name) =>
    (name.match(/[A-Z][a-z]*|[0-9]+[a-z]*/g) ?? []).join("-").toLowerCase(),
  );

/** The drawing of `gamepad-2`, or undefined when Lucide has none of that name. */
export function lucideIconNode(name: string): IconNode | undefined {
  const key = name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
  return Object.hasOwn(iconsByName, key) ? iconsByName[key] : undefined;
}

/** `color` is written into the image: a color, or `currentColor`. */
export function lucideIconSvg(nodes: IconNode, color: string): string {
  const body = nodes
    .map(([tag, attrs]) => {
      const attributes = Object.entries(attrs)
        .map(([name, value]) => `${name}="${value}"`)
        .join(" ");
      return `<${tag} ${attributes}/>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body.replaceAll("currentColor", color)}</svg>`;
}
