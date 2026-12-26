// The app's toast call, `push("ok" | "error", message)`, on Nuxt UI's queue.
// UApp renders the toasts.
import { useToast as useUiToast } from "@nuxt/ui/composables";

const LOOK = {
  ok: { color: "success", icon: "i-lucide-circle-check" },
  error: { color: "error", icon: "i-lucide-circle-alert" },
};

// The queue is module state in Nuxt UI, so one handle serves every caller,
// including the stores that call this outside a component.
let queue;

export function useToast() {
  const { toasts, add, remove } = (queue ??= useUiToast());
  return {
    toasts,
    push: (type, msg) => add({ title: msg, duration: 4000, ...(LOOK[type] ?? LOOK.ok) }).id,
    dismiss: remove,
  };
}
