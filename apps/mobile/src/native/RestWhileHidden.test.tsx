import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { RestWhileHidden } from "./RestWhileHidden";
import { useSourceRegistry } from "./useSourceRegistry";

it("draws nothing while hidden, and what is current once it shows again", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const registry = AtomRegistry.make();
  const chatAtom = Atom.make(0);
  const draws = { first: 0, second: 0 };
  const forCommands = new Set<AtomRegistry.AtomRegistry>();
  function Chat({ tab }: { readonly tab: keyof typeof draws }) {
    draws[tab] += 1;
    forCommands.add(useSourceRegistry());
    return <p>{`${tab}:${useAtomValue(chatAtom)}`}</p>;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  const first = <Chat tab="first" />;
  const second = <Chat tab="second" />;
  const show = (shown: keyof typeof draws) =>
    act(async () =>
      root.render(
        <RegistryContext value={registry}>
          <RestWhileHidden isHidden={shown !== "first"}>{first}</RestWhileHidden>
          <RestWhileHidden isHidden={shown !== "second"}>{second}</RestWhileHidden>
        </RegistryContext>,
      ),
    );

  // The hidden tab reads the atom first, which must not make it rest for the one on screen.
  await show("second");
  const hidden = draws.first;
  for (let change = 1; change <= 20; change += 1) {
    await act(async () => registry.set(chatAtom, change));
  }
  expect(container.textContent).toBe("first:0second:20");
  expect(draws.first).toBe(hidden);

  await show("first");
  expect(container.textContent).toBe("first:20second:20");
  expect(draws.first).toBe(hidden + 1);

  await act(async () => registry.set(chatAtom, 21));
  expect(container.textContent).toBe("first:21second:20");
  // Commands of all pages wait for each other, and go on while their page is hidden.
  expect([...forCommands]).toEqual([registry]);
  await act(async () => root.unmount());
});
