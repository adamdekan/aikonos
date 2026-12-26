// App-wide Nuxt UI theme. Read at build time by vite.config.js.
//
// The brand yellow is a fill with black on it. In light mode the same yellow is
// unreadable as text, so --ui-primary is the darker --accent-text there, and
// every solid primary fill is pinned to --accent here instead.
const PRIMARY_FILL =
  "bg-(--accent) text-(--text-on-accent) hover:bg-(--accent-hover) active:bg-(--accent-hover) disabled:bg-(--accent) aria-disabled:bg-(--accent) focus-visible:outline-(--accent-text)";

export const uiTheme = {
  colors: { primary: "brand", neutral: "neutral", success: "green", error: "red", warning: "amber", info: "blue" },
  button: {
    slots: { base: "justify-center" },
    compoundVariants: [{ color: "primary", variant: "solid", class: PRIMARY_FILL }],
  },
  badge: {
    slots: { base: "font-medium" },
    compoundVariants: [{ color: "primary", variant: "solid", class: "bg-(--accent) text-(--text-on-accent)" }],
    defaultVariants: { color: "neutral", variant: "soft", size: "sm" },
  },
  // Fields fill their form row; toolbars set a width per control.
  input: { slots: { root: "w-full" } },
  textarea: { slots: { root: "w-full" } },
  switch: {
    slots: { thumb: "data-[state=unchecked]:bg-(--text-muted) data-[state=checked]:bg-(--text-on-accent)" },
    variants: { color: { primary: { base: "data-[state=checked]:bg-(--accent)" } } },
  },
  checkbox: {
    variants: { color: { primary: { indicator: "bg-(--accent) text-(--text-on-accent)" } } },
  },
  progress: {
    variants: { color: { primary: { indicator: "bg-(--accent)" } } },
  },
  modal: {
    slots: { content: "bg-(--bg-elevated)", footer: "justify-end flex-wrap" },
  },
  empty: {
    defaultVariants: { variant: "naked", size: "md" },
  },
  card: {
    slots: { root: "bg-(--bg-elevated)" },
  },
  formField: {
    slots: { root: "w-full" },
  },
  dashboardSidebar: {
    slots: {
      root: "bg-(--bg-sidebar) data-[collapsed=true]:min-w-0",
      content: "bg-(--bg-sidebar)",
      header: "px-3",
      body: "gap-0 overflow-hidden p-0 sm:px-0",
      footer: "border-t border-default px-2",
    },
  },
  // The panel sits in <main> under a possible banner, so it takes the space left.
  dashboardPanel: {
    slots: { root: "min-h-0" },
  },
};
