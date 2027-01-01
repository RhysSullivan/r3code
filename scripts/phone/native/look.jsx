import { useState } from "react";
import { createPortal } from "react-dom";
import { Pressable, Text, View } from "react-native";
import { colorScheme, useColorScheme } from "./color-scheme";
export { useColorScheme };
export const isLight = () => colorScheme() === "light";
export const ink = () => (isLight() ? "#111113" : "#f5f5f7");
export const Glass = ({ style, ...p }) => (
  <View
    {...p}
    style={[
      {
        backdropFilter: "blur(16px)",
        backgroundColor: isLight() ? "rgba(250,250,252,.92)" : "rgba(40,40,43,.92)",
        borderWidth: 1,
        borderColor: isLight() ? "rgba(0,0,0,.08)" : "rgba(255,255,255,.13)",
        overflow: "hidden",
      },
      style,
    ]}
  />
);
/** A system menu: a list in the middle of the window, since the web has no UIMenu. */
export function MenuHost({ title, actions, label, onAction, children, style }) {
  const [open, set] = useState(false);
  const flat = (l) =>
    l.flatMap((a) =>
      (a.children ?? a.subactions)?.length && !a.onPress
        ? [
            {
              head: a.title,
              id: a.id + "h",
            },
            ...flat(a.children ?? a.subactions),
          ]
        : [a],
    );
  return (
    <>
      <div
        style={{ display: "contents" }}
        onContextMenu={(event) => {
          event.preventDefault();
          set(true);
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          style={style}
          onPress={() => set(true)}
        >
          {children}
        </Pressable>
      </div>
      {open
        ? createPortal(
            <div
              data-testid="menu"
              onClick={() => set(false)}
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 1e3,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: "rgba(0,0,0,.25)",
              }}
            >
              <Glass
                style={{
                  borderRadius: 16,
                  minWidth: 250,
                  maxHeight: "80%",
                  overflow: "auto",
                  paddingVertical: 6,
                }}
              >
                {title ? (
                  <Text
                    style={{
                      color: "#8e8e93",
                      fontSize: 13,
                      padding: 12,
                    }}
                  >
                    {title}
                  </Text>
                ) : null}
                {flat(actions ?? []).map((a) =>
                  a.head !== undefined ? (
                    <Text
                      key={a.id}
                      style={{
                        color: "#8e8e93",
                        fontSize: 12,
                        paddingHorizontal: 16,
                        paddingTop: 8,
                      }}
                    >
                      {a.head}
                    </Text>
                  ) : (
                    <Pressable
                      key={a.id}
                      accessibilityRole="menuitem"
                      disabled={a.disabled || a.attributes?.disabled}
                      onPress={() => {
                        set(false);
                        if (a.onPress) a.onPress();
                        else onAction?.(a.id);
                      }}
                      style={{
                        paddingHorizontal: 16,
                        paddingVertical: 10,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 16,
                          color: a.destructive || a.attributes?.destructive ? "#ff453a" : ink(),
                        }}
                      >
                        {a.state === "on" ? "✓ " : ""}
                        {a.title}
                      </Text>
                    </Pressable>
                  ),
                )}
              </Glass>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
