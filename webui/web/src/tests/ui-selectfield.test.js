// SelectField.vue: the shared select, driven through its real menu.
import { describe, it, expect } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import SelectField from "../components/ui/SelectField.vue";
import { inlineTeleports } from "./ui.js";

inlineTeleports();

const ITEMS = [
  { label: "Any", value: "" },
  { label: "Allow", value: "allow" },
  { label: "Deny", value: "deny", disabled: true },
];

async function openMenu(props) {
  const w = mount(SelectField, { props: { items: ITEMS, ...props }, attachTo: document.body });
  await w.find("button").trigger(props.searchable ? "click" : "keydown", { key: "Enter" });
  await flushPromises();
  const pick = async (label) => {
    const opt = w.findAll("[role='option']").find((o) => o.text() === label);
    if (props.searchable) await opt.trigger("click");
    else await opt.trigger("keydown", { key: "Enter" });
    await flushPromises();
  };
  return { w, pick };
}

describe("SelectField.vue", () => {
  it("shows the label of an empty value", () => {
    const w = mount(SelectField, { props: { items: ITEMS, modelValue: "" } });
    expect(w.find("button").text()).toBe("Any");
  });

  for (const searchable of [false, true]) {
    it(`emits the picked value (searchable=${searchable})`, async () => {
      const { w, pick } = await openMenu({ searchable, modelValue: "" });
      await pick("Allow");
      expect(w.emitted("update:modelValue")).toEqual([["allow"]]);
    });

    it(`emits "" for the empty option (searchable=${searchable})`, async () => {
      const { w, pick } = await openMenu({ searchable, modelValue: "allow" });
      await pick("Any");
      expect(w.emitted("update:modelValue")).toEqual([[""]]);
    });
  }

  it("a searchable field used as an action picker shows its placeholder again after a pick", async () => {
    const { w, pick } = await openMenu({
      searchable: true, modelValue: "", placeholder: "Add…", items: [{ label: "Allow", value: "allow" }],
    });
    await pick("Allow");
    expect(w.emitted("update:modelValue")).toEqual([["allow"]]);
    expect(w.find("button").text()).toContain("Add…"); // the caller kept ""
  });
});
