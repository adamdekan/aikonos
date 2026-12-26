<script setup>
// Page frame: navbar (title, actions, mobile sidebar toggle), optional toolbar
// row, scrolling body. Inside a tabbed page (Settings, Policy, Access Control)
// it renders as a plain section, because the outer page already has the navbar.
import { inject, provide } from "vue";
import { PAGE_EMBEDDED } from "./pageShell.js";

const props = defineProps({
  title: { type: String, required: true },
  icon: { type: String, default: undefined },
  // Content column: "default" for forms and tables, "wide" for dense data.
  width: { type: String, default: "default" },
  // Set by a tabbed page whose children are pages themselves.
  tabbed: { type: Boolean, default: false },
});

const embedded = inject(PAGE_EMBEDDED, false);
if (props.tabbed) provide(PAGE_EMBEDDED, true);

const WIDTHS = { narrow: "max-w-3xl", default: "max-w-6xl", wide: "max-w-none" };
</script>

<template>
  <section v-if="embedded" :class="['flex w-full min-w-0 flex-col gap-4', WIDTHS[width]]">
    <header class="flex flex-wrap items-center gap-2">
      <h2 class="text-base font-semibold text-highlighted">{{ title }}</h2>
      <slot name="badge" />
      <div v-if="$slots.actions" class="ms-auto flex flex-wrap items-center gap-2">
        <slot name="actions" />
      </div>
    </header>
    <slot />
  </section>
  <UDashboardPanel v-else :ui="{ body: 'p-0 sm:p-0 gap-0 sm:gap-0' }">
    <template #header>
      <UDashboardNavbar :title="title" :icon="icon">
        <template #trailing><slot name="badge" /></template>
        <template #right><slot name="actions" /></template>
      </UDashboardNavbar>
      <slot name="toolbar" />
    </template>
    <template #body>
      <slot name="body">
        <div :class="['mx-auto flex w-full min-w-0 flex-col gap-4 p-4 sm:p-6', WIDTHS[width]]">
          <slot />
        </div>
      </slot>
    </template>
  </UDashboardPanel>
</template>
