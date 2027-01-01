import { WorkingDotsView } from "app-t3uikit";
import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";

interface NativeProps extends SharedViewProps {
  color?: string;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    WorkingDotsView: { view: WorkingDotsView; props: NativeProps };
  }
}

const NativeWorkingDots = registerView("WorkingDotsView", () => new WorkingDotsView(), {
  ...viewPropsSetters,
  color: (view, value) => {
    view.color = value ?? "";
  },
});

const LAYOUT = { width: 28, height: 4 } as const;

/** apps/mobile's WorkingDots, moved by native code alone. */
export function WorkingDots(props: { readonly color: string }) {
  return <NativeWorkingDots color={props.color} layout={LAYOUT} />;
}
