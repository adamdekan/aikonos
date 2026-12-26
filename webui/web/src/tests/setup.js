// Browser APIs jsdom lacks and Nuxt UI (Reka UI) calls.
import { afterEach } from "vitest";
import { enableAutoUnmount } from "@vue/test-utils";

enableAutoUnmount(afterEach);

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= Observer;
globalThis.requestIdleCallback ??= (cb) => setTimeout(cb, 0);
globalThis.cancelIdleCallback ??= clearTimeout;
globalThis.PointerEvent ??= class PointerEvent extends MouseEvent {};
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
