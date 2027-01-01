import { MenuHost } from "./look";
export const MenuView = ({
  children,
  actions,
  onPressAction,
  title,
  style,
  accessibilityLabel,
}) => (
  <MenuHost
    title={title}
    actions={actions}
    label={accessibilityLabel}
    style={style}
    onAction={(id) => onPressAction?.({ nativeEvent: { event: id } })}
  >
    {children}
  </MenuHost>
);
