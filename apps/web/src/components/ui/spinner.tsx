import { useGT } from "gt-react";
import { LoaderCircleIcon } from "lucide-react";
import { cva, type VariantProps } from "class-variance-authority";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";

// No default size: inside a Button the parent's svg rule sizes the glyph.
const spinnerVariants = cva("motion-safe:visible-animate-spin", {
  variants: {
    size: {
      xs: "size-3",
      sm: "size-3.5",
      md: "size-4",
      lg: "size-5",
    },
    tone: {
      current: "",
      muted: "text-muted-foreground",
    },
    // `brief` turns at first and then rests, for work that can take hours.
    motion: {
      endless: "",
      brief: "[animation-iteration-count:3]!",
    },
  },
  defaultVariants: { tone: "current", motion: "endless" },
});

function Spinner({
  className,
  size,
  tone,
  motion,
  ...props
}: React.ComponentPropsWithoutRef<typeof LoaderCircleIcon> & VariantProps<typeof spinnerVariants>) {
  const gt = useGT();
  return (
    <LoaderCircleIcon
      aria-label={gt`Loading`}
      ref={observeVisibleAnimation}
      className={cn(spinnerVariants({ size, tone, motion }), className)}
      role="status"
      {...props}
    />
  );
}

export { Spinner };
