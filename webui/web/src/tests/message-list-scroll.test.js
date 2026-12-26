// New text follows the end only while the reader is at the end.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick, reactive } from "vue";
import { createPinia, setActivePinia } from "pinia";
import MessageList from "../components/MessageList.vue";
import { autoScrollbar } from "../lib/autoScrollbar.js";

vi.mock("vue-stream-markdown", () => ({
  Markdown: { props: ["content"], template: "<span>{{ content }}</span>" },
}));
vi.mock("vue-stream-markdown/index.css", () => ({}));

describe("MessageList — scrolling", () => {
  let messages, w, el, height;

  beforeEach(async () => {
    setActivePinia(createPinia());
    messages = reactive([{ role: "user", text: "hi" }, { role: "assistant", text: "a", tools: [] }]);
    w = mount(MessageList, { props: { messages }, global: { directives: { autoscroll: autoScrollbar } } });
    el = w.find(".message-list").element;
    height = 1000;
    Object.defineProperty(el, "clientHeight", { get: () => 200 });
    Object.defineProperty(el, "scrollHeight", { get: () => height });
    await grow();
  });

  async function grow() {
    height += 100;
    messages[1].text += " more";
    await nextTick();
    await nextTick();
  }
  async function scrollTo(top) {
    el.scrollTop = top;
    await w.find(".message-list").trigger("scroll");
  }
  const jump = () => w.find("[data-testid='jump-to-latest']");

  it("follows at the end", async () => {
    await scrollTo(height - 200);
    await grow();
    expect(el.scrollTop).toBe(height);
    expect(jump().exists()).toBe(false);
  });

  it("stays put once the reader scrolled up, even by a little", async () => {
    await scrollTo(height - 200);
    await scrollTo(height - 230);
    const top = el.scrollTop;
    await grow();
    expect(el.scrollTop).toBe(top);
    await jump().trigger("click");
    expect(el.scrollTop).toBe(height);
  });

  it("follows again after the reader returns to the end, or sends a message", async () => {
    await scrollTo(height - 200);
    await scrollTo(100);
    await scrollTo(height - 210);
    await grow();
    expect(el.scrollTop).toBe(height);
    await scrollTo(100);
    messages.push({ role: "user", text: "next" });
    await nextTick();
    await nextTick();
    expect(el.scrollTop).toBe(height);
  });

  it("the wheel counts before its scroll event arrives", async () => {
    await scrollTo(height - 200);
    await w.find(".message-list").trigger("wheel", { deltaY: -20 });
    const top = el.scrollTop;
    await grow();
    expect(el.scrollTop).toBe(top);
  });

  it("the jump button names a waiting approval", async () => {
    await scrollTo(height - 200);
    await scrollTo(100);
    await w.setProps({ attention: true });
    expect(jump().text()).toContain("Approval needed");
  });
});
