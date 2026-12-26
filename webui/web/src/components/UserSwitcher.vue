<script setup>
// Sidebar footer's user block: a compact row (display name + gear button)
// that opens the settings modal. Theme toggle + sign out both moved into
// UserSettingsModal.
import { ref } from "vue";
import UserSettingsModal from "./UserSettingsModal.vue";
import { useUserStore } from "../store/user.js";

defineProps({
  collapsed: { type: Boolean, default: false },
});

const store = useUserStore();
const showSettings = ref(false);
</script>

<template>
  <div :class="['flex w-full min-w-0 items-center gap-2', collapsed ? 'justify-center' : 'px-1']">
    <UAvatar v-if="!collapsed" :alt="store.displayName || store.user" size="xs" />
    <span
      v-if="!collapsed"
      class="user-name min-w-0 flex-1 truncate text-sm text-muted"
      :title="store.user"
      >{{ store.displayName || store.user }}</span
    >
    <UButton
      icon="i-lucide-settings"
      color="neutral"
      variant="ghost"
      class="text-muted"
      aria-label="User settings"
      title="User settings"
      @click="showSettings = true"
    />
    <UserSettingsModal :open="showSettings" @close="showSettings = false" />
  </div>
</template>
