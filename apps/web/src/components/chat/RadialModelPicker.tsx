import { radialModels } from "@t3tools/client-runtime/radial-models";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react";
import { ArrowUpIcon, CheckIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useEnvironmentModelPreferences } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { registerModelPickerContent } from "../../modelPickerVisibility";
import { isProviderInstancePickerReady } from "../../providerInstances";
import type { ProviderModelPicker } from "./ProviderModelPicker";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "./providerIconUtils";

const directions = [
  { key: "ArrowUp", glyph: "↑", angle: 0, cell: "col-start-2 row-start-1" },
  { key: "ArrowLeft", glyph: "←", angle: -90, cell: "col-start-1 row-start-2" },
  { key: "ArrowRight", glyph: "→", angle: 90, cell: "col-start-3 row-start-2" },
  { key: "ArrowDown", glyph: "↓", angle: 180, cell: "col-start-2 row-start-3" },
] as const;

type Props = Pick<
  React.ComponentProps<typeof ProviderModelPicker>,
  | "environmentId"
  | "instanceEntries"
  | "modelOptionsByInstance"
  | "lockedProvider"
  | "lockedContinuationGroupKey"
  | "getModelDisabledReason"
> & {
  anchor: DOMRect;
  current: ModelSelection;
  defaultModel: ModelSelection | null;
  onCancel: () => void;
  onSend: (instance: ProviderInstanceId, model: string) => void;
};

export function RadialModelPicker(props: Props) {
  const gt = useGT();
  const { favorites } = useEnvironmentModelPreferences(props.environmentId);
  const dialog = useRef<HTMLDialogElement>(null);
  const options = props.instanceEntries.flatMap((entry) => {
    if (
      !isProviderInstancePickerReady(entry) ||
      (props.lockedProvider !== null &&
        (entry.driverKind !== props.lockedProvider ||
          (props.lockedContinuationGroupKey &&
            props.lockedContinuationGroupKey !== entry.continuationGroupKey)))
    )
      return [];
    return (props.modelOptionsByInstance.get(entry.instanceId) ?? [])
      .filter(
        (model) =>
          !model.isUnavailable &&
          !(entry.driverKind === "antigravity" && model.slug === ANTIGRAVITY_DEFAULT_MODEL) &&
          !props.getModelDisabledReason?.(entry.instanceId, model.slug),
      )
      .map((model) => ({
        entry,
        slug: model.slug,
        name: model.name,
        label: getTriggerDisplayModelName(model, entry.driverKind),
        selection: { instanceId: entry.instanceId, model: model.slug },
      }));
  });
  const slots = radialModels(
    options,
    props.instanceEntries.map((e) => e.snapshot),
    favorites,
    props.defaultModel,
    props.current,
  );
  const [pick, setPick] = useState(props.current);
  const [previous, setPrevious] = useState<ModelSelection | null>(null);
  const browsing = previous !== null;
  const back = () => {
    if (previous) setPick(previous);
    setPrevious(null);
  };
  const selected = options.find(
    (o) => o.entry.instanceId === pick.instanceId && o.slug === pick.model,
  );
  const models = options.filter((o) => o.entry.instanceId === pick.instanceId);
  const direction =
    selected && slots.includes(selected)
      ? slots.indexOf(selected)
      : slots.findIndex((o) => o.entry.instanceId === pick.instanceId);
  const select = (index: number) => {
    const target = slots[index];
    if (!target) return;
    if (index === direction && models.length > 1) setPrevious(pick);
    else {
      setPick(target.selection);
      dialog.current?.querySelector("button")?.focus({ preventScroll: true });
    }
  };
  const confirm = () => {
    if (browsing) setPrevious(null);
    else if (selected) props.onSend(selected.entry.instanceId, selected.slug);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the modal top layer traps keyboard focus and restores it to the editor on close
  useLayoutEffect(() => {
    const element = dialog.current!;
    const unregister = registerModelPickerContent(element.ownerDocument);
    element.showModal();
    return () => {
      element.close();
      unregister();
    };
  }, [dialog]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore keyboard focus when the submenu replaces the wheel and vice versa
  useLayoutEffect(() => {
    const target = dialog.current?.querySelector<HTMLElement>(
      browsing ? `[data-model="${CSS.escape(pick.model)}"]` : "button:enabled",
    );
    target?.focus({ preventScroll: true });
  }, [browsing, dialog, pick.model]);
  const anchor = props.anchor;
  const width = browsing ? 300 : 424;
  const height = browsing ? 280 : slots.length < 4 ? 140 : 204;
  const icon = (o: (typeof options)[number]) => (
    <ProviderInstanceIcon
      driverKind={o.entry.driverKind}
      displayName={o.entry.displayName}
      accentColor={o.entry.accentColor}
      acpRegistryAgentId={o.entry.acpRegistryAgentId}
      acpRegistryIconUrl={o.entry.acpRegistryIconUrl}
      className="size-5 shrink-0"
      iconClassName="size-5"
    />
  );
  return (
    <dialog
      ref={dialog}
      data-keybinding-capture=""
      aria-label={gt`Choose model`}
      className="fixed inset-auto m-0 max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] overflow-auto border-0 bg-transparent p-2 text-foreground outline-none backdrop:bg-black/15"
      style={{
        width,
        left: `clamp(8px, ${anchor.right - 32 - width / 2}px, 100vw - ${width + 8}px)`,
        top: `clamp(8px, ${anchor.y - height - 6}px, 100dvh - ${height + 8}px)`,
      }}
      onCancel={(e) => {
        e.preventDefault();
        props.onCancel();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onCancel();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        const index = directions.findIndex((d) => d.key === e.key);
        if (index < 0 && e.key !== "Enter" && e.key !== "Escape") return;
        if (e.key === "Enter" && !e.repeat && e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        if (e.repeat && (!browsing || index < 0)) return;
        if (e.key === "Escape") {
          if (browsing) back();
          else props.onCancel();
          return;
        }
        if (e.key === "Enter") {
          confirm();
          return;
        }
        if (!browsing) {
          select(index);
          return;
        }
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          back();
          return;
        }
        const next =
          models[
            (models.findIndex((o) => o === selected) + (index === 0 ? -1 : 1) + models.length) %
              models.length
          ];
        if (next) setPick(next.selection);
      }}
    >
      {browsing ? (
        <div className="max-h-64 overflow-auto rounded-2xl border bg-popover p-1.5 shadow-xl">
          <button
            type="button"
            className="sticky top-0 flex w-full gap-2 bg-popover px-3 py-2 text-xs text-muted-foreground"
            onClick={back}
          >
            ‹ {selected?.entry.displayName} <span className="ml-auto">Esc</span>
          </button>
          {models.map((o) => (
            <button
              type="button"
              key={o.slug}
              data-model={o.slug}
              ref={o === selected ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              aria-pressed={o === selected}
              className="flex w-full items-center gap-2 rounded-lg p-2 text-left text-sm hover:bg-muted aria-pressed:bg-accent"
              onClick={() => {
                setPick(o.selection);
                setPrevious(null);
              }}
            >
              {icon(o)}
              <span className="flex-1 truncate">{o.name}</span>
              {o === selected ? <CheckIcon className="size-4" /> : null}
            </button>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-[1fr_54px_1fr] auto-rows-[56px] items-center gap-y-2">
          <button
            type="button"
            aria-label={selected ? gt`Send with ${{ model: selected.name }}` : gt`Choose model`}
            disabled={!selected}
            className="col-start-2 row-start-2 flex size-10 items-center justify-center justify-self-center rounded-full bg-foreground text-background shadow-lg ring-4 ring-foreground/10 focus-visible:outline-2 disabled:opacity-50"
            onClick={confirm}
          >
            <ArrowUpIcon
              className="size-5 motion-safe:transition-transform motion-safe:duration-150"
              style={{ transform: `rotate(${directions[direction]?.angle ?? 0}deg)` }}
            />
          </button>
          {slots.map((slot, i) => {
            const d = directions[i]!;
            const active = i === direction;
            const option = active && selected ? selected : slot;
            const alternate = options.some((o) => o.entry === option.entry && o !== option);
            return (
              <button
                key={d.key}
                type="button"
                aria-pressed={active}
                aria-label={option.name}
                className={cn(
                  "flex h-14 min-w-0 items-center gap-2 rounded-2xl border border-border bg-popover px-2.5 text-left text-popover-foreground shadow-lg motion-safe:transition-colors hover:border-foreground/50 aria-pressed:border-foreground/70 aria-pressed:bg-accent",
                  d.cell,
                  (i === 0 || i === 3) && "col-span-3 col-start-1 w-[43%] justify-self-center",
                )}
                onClick={() => select(i)}
              >
                <span aria-hidden className="text-sm text-muted-foreground">
                  {d.glyph}
                </span>
                {icon(option)}
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{option.label}</span>
                  <span className="block truncate font-mono text-3xs text-muted-foreground">
                    {option.entry.displayName}
                    {alternate ? <> · {gt`${{ arrow: d.glyph }} again`}</> : null}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </dialog>
  );
}
