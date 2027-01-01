import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { createContext, useContext, useState } from "react";
import { createStackNavigator, NavigationContainer } from "nitro-ui-navigation";

import { useMessages } from "../../i18n/messages.ts";
import { PresentedGroup } from "../../navigation/createSheetStackNavigator.tsx";
import { activeNavigationRouteAtom } from "../../navigation/rootNavigation.ts";
import { environmentCatalog } from "../../state/environmentCatalog.ts";
import { Button } from "../../ui/Button.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { PersonalPairingCard } from "./PersonalPairingCard.tsx";
import { personalPairing } from "./personalPairing.ts";

const Stack = createStackNavigator<{ FirstPairing: undefined }>();

const CloseContext = createContext<() => void>(() => undefined);

/** Undefined until the saved machines are read and the app shows a page. */
const startsWithoutMachineAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  const route = get(activeNavigationRouteAtom).name;
  if (!catalog.isReady || route === null) return undefined;
  return catalog.entries.size === 0 && route !== "AddEnvironment";
});

function FirstPairingPage() {
  const m = useMessages();
  const theme = useTheme();
  const close = useContext(CloseContext);
  return (
    <ScrollPage
      gap={16}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={16}
      background={theme.screen}
    >
      <PersonalPairingCard key="card" onComplete={close} />
      <Button key="later" fullWidth tone="text" label={m(msg("Not now"))} onPress={close} />
    </ScrollPage>
  );
}

/**
 * The first start of a build that knows its machines: one page, one button. It is decided once,
 * so the first machine to connect does not close the page under the others.
 */
export function FirstPairing() {
  const m = useMessages();
  const startsWithoutMachine = useAtomValue(startsWithoutMachineAtom);
  const [open, setOpen] = useState<boolean>();
  if (open === undefined && startsWithoutMachine !== undefined) setOpen(startsWithoutMachine);
  if (!open || personalPairing === null) return null;
  const close = () => setOpen(false);

  return (
    <PresentedGroup presentation="fullScreenModal" detents={[]} onDismiss={close}>
      <CloseContext.Provider value={close}>
        <NavigationContainer>
          <Stack.Navigator initialRouteName="FirstPairing">
            <Stack.Screen
              name="FirstPairing"
              component={FirstPairingPage}
              options={{ title: m(msg("Connect your machines")) }}
            />
          </Stack.Navigator>
        </NavigationContainer>
      </CloseContext.Provider>
    </PresentedGroup>
  );
}
