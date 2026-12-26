// Test helpers for Nuxt UI controls whose DOM differs from the native element
// they replaced: a select is a button plus a teleported list, a checkbox or
// switch is a button with aria-checked.
import { config } from "@vue/test-utils";
import { nextTick } from "vue";
import SelectField from "../components/ui/SelectField.vue";

const InPlace = {
  inheritAttrs: false,
  setup: (_props, { slots }) => () => slots.default?.(),
};

// Render dialogs and menus in place, so `wrapper.find` reaches their content.
// It appears one tick after they open.
export function inlineTeleports() {
  config.global.stubs = { ...config.global.stubs, teleport: InPlace };
}

const toElement = (t) =>
  typeof t === "string" ? document.querySelector(`[data-testid='${t}']`) : (t.element ?? t);

// The SelectField that rendered `target` (a wrapper, an element, or the
// data-testid of something in the document).
function selectField(target) {
  let i = toElement(target)?.__vueParentComponent;
  while (i && i.type !== SelectField) i = i.parent;
  if (!i) throw new Error(`no SelectField at ${typeof target === "string" ? target : "target"}`);
  return i;
}

const isOption = (i) => i.type !== "label" && i.type !== "separator";

export const selectOptions = (target) => selectField(target).props.items.flat().filter(isOption);
export const selectGroups = (target) =>
  selectField(target).props.items.flat().filter((i) => i.type === "label").map((i) => i.label);
export const selectValue = (target) => selectField(target).props.modelValue;

// Pick an option by value. Fails when a user could not pick it.
export async function choose(target, value) {
  const field = selectField(target);
  const item = selectOptions(target).find((i) => i.value === value);
  if (!item) throw new Error(`no option ${JSON.stringify(value)}`);
  if (item.disabled || field.props.disabled) throw new Error(`option ${JSON.stringify(value)} is disabled`);
  field.emit("update:modelValue", value);
  await nextTick();
}

export const isChecked = (target) => toElement(target).getAttribute("aria-checked") === "true";

export async function setChecked(target, on) {
  if (isChecked(target) !== on) toElement(target).click();
  await nextTick();
}
