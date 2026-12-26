import { describe, it, expect } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import Modal from "../components/ui/Modal.vue";

describe("Modal.vue", () => {
  it("does not render body content when open=false", async () => {
    const w = mount(Modal, {
      props: { open: false, title: "Test" },
      slots: { default: "<p>body text</p>" },
      attachTo: document.body,
    });
    await flushPromises();
    expect(document.querySelector("[role='dialog']")).toBeNull();
    expect(document.body.textContent).not.toContain("body text");
    w.unmount();
  });

  it("renders title and body when open=true", async () => {
    const w = mount(Modal, {
      props: { open: true, title: "My Dialog" },
      slots: { default: "<p>body text</p>" },
      attachTo: document.body,
    });
    await flushPromises();
    expect(document.body.textContent).toContain("My Dialog");
    expect(document.body.textContent).toContain("body text");
    w.unmount();
  });

  it("emits close on Escape keydown", async () => {
    const w = mount(Modal, {
      props: { open: true, title: "Escape test" },
      attachTo: document.body,
    });
    await flushPromises();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(w.emitted("close")).toBeTruthy();
    w.unmount();
  });

  it("emits close on overlay click", async () => {
    const w = mount(Modal, {
      props: { open: true, title: "Overlay test" },
      attachTo: document.body,
    });
    await flushPromises();
    // The overlay is teleported to body; query it directly. Outside presses are
    // listened for from the next task on.
    await new Promise((r) => setTimeout(r));
    const overlay = document.querySelector("[data-slot='overlay']");
    expect(overlay).not.toBeNull();
    overlay.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    await w.vm.$nextTick();
    expect(w.emitted("close")).toBeTruthy();
    w.unmount();
  });

  it("ignores Escape while dismissible=false", async () => {
    const w = mount(Modal, {
      props: { open: true, title: "Busy", dismissible: false },
      attachTo: document.body,
    });
    await flushPromises();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(w.emitted("close")).toBeFalsy();
    w.unmount();
  });

  it("cleans up the keydown listener after unmount", async () => {
    const w = mount(Modal, {
      props: { open: true, title: "Cleanup test" },
      attachTo: document.body,
    });
    await flushPromises();
    w.unmount();
    // dispatch after unmount — should not throw, close should not be emitted
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(w.emitted("close")).toBeFalsy();
  });
});
