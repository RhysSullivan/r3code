import { use, useEffect, useRef, useState } from "react";
import { useNavigation, useNavigationState } from "@react-navigation/native";
import { BackHandler, Keyboard, type TextInputInstance } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import { NativeWorkspaceTabActivityContext } from "../../../native/v5-workspace-context";
import { useHardwareKeyboardCommand } from "../../keyboard/hardwareKeyboardCommands";
import { WorkspaceBrandTitle } from "./WorkspaceBrandTitle";
import { useRememberThreadSearch } from "../../home/useThreadSearchHistory";
import type { WorkspaceListHeaderProps } from "./WorkspaceListHeader.types";

export function WorkspaceListHeader(props: WorkspaceListHeaderProps) {
  const navigation = useNavigation();
  // Every page of Home has a header of its own.
  const pane = use(NativeWorkspaceTabActivityContext);
  const isPaneActive = pane?.isActive;
  const homeFocused = useNavigationState((state) => state.routes[state.index]?.name === "Home");
  const listFocused = homeFocused && pane?.active !== false;
  const { search, sidebar } = props;
  const onSearchQueryChange = search.onChangeText;
  const searchInputRef = useRef<TextInputInstance>(null);
  const rememberSearch = useRememberThreadSearch();
  const [searchOpen, setSearchOpen] = useState(() => search.value.length > 0);
  const searching = searchOpen || search.value.length > 0;
  const openSearch = () => {
    sidebar?.onRequestVisibility();
    setSearchOpen(true);
    search.onActiveChange?.(true);
    return true;
  };
  useHardwareKeyboardCommand("focusSearch", openSearch);

  const closeSearch = () => {
    rememberSearch(search.value);
    onSearchQueryChange("");
    setSearchOpen(false);
    search.onActiveChange?.(false);
    Keyboard.dismiss();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to BackHandler while searching to close search on Android back
  useEffect(() => {
    if (!searching || !listFocused) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      // Frozen Home screens can keep effects alive after a detail route opens.
      const state = navigation.getState();
      if (!state || state.routes[state.index]?.name !== "Home" || isPaneActive?.() === false)
        return false;
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else closeSearch();
      return true;
    });
    return () => subscription.remove();
  }, [closeSearch, searching, listFocused, navigation, isPaneActive]);

  return (
    <AppBar
      title="T3 Code"
      titleContent={
        <WorkspaceBrandTitle
          accessibilityLabel={props.accessibilityLabel}
          onOpenEnvironments={props.onOpenEnvironments}
        />
      }
      search={{
        inputRef: searchInputRef,
        value: search.value,
        onChangeText: (value) => {
          if (searching && !searchOpen) {
            setSearchOpen(true);
            search.onActiveChange?.(true);
          }
          onSearchQueryChange(value);
        },
        placeholder: search.placeholder,
        accessibilityLabel: search.accessibilityLabel,
        active: searching,
        onOpen: openSearch,
        onClose: closeSearch,
        onSubmit: () => rememberSearch(search.value),
        onClear: () => {
          rememberSearch(search.value);
          setSearchOpen(true);
          search.onActiveChange?.(true);
        },
      }}
    />
  );
}
