<script setup>
import { ref, computed, onMounted, onUnmounted } from "vue";
import { useRoute } from "vue-router";
import { useSessionsStore } from "../store/sessions.js";
import SessionItem from "./SessionItem.vue";
import NavSectionLabel from "./NavSectionLabel.vue";
import { readCollapsed, writeCollapsed } from "../lib/collapsePref.js";

const SESSIONS_KEY = "aikonos.sidebar.sessionsCollapsed";

const sessionsCollapsed = ref(readCollapsed(SESSIONS_KEY));

function toggleSessions() {
  sessionsCollapsed.value = !sessionsCollapsed.value;
  writeCollapsed(SESSIONS_KEY, sessionsCollapsed.value);
}

const sessionsStore = useSessionsStore();
const route = useRoute();

const scheduledOnly = ref(false);
const titleFilter = ref("");

function matchesTitleFilter(s) {
  const q = titleFilter.value.trim().toLowerCase();
  if (!q) return true;
  return (s.title ?? "").toLowerCase().includes(q);
}

const hasTitleFilter = computed(() => titleFilter.value.trim().length > 0);

// Interplay decision (F63): scheduledOnly and the title filter both scan the
// full in-memory list (sessionsStore.sessions), not the cursor-paged slice —
// a cursor-limited page could hide a match that hasn't been paged into view
// yet. They compose (AND). Empty filter + scheduledOnly off falls back to
// sessionsStore.visible, reproducing today's exact paged/pinned rendering.
const visibleSessions = computed(() => {
  if (!scheduledOnly.value && !hasTitleFilter.value) return sessionsStore.visible;
  let base = sessionsStore.sessions;
  if (scheduledOnly.value) base = base.filter((s) => s.source === "schedule");
  if (hasTitleFilter.value) base = base.filter(matchesTitleFilter);
  return base;
});

const sentinel = ref(null);
let observer = null;

onMounted(() => {
  sessionsStore.load().catch((e) => { console.error("sessions load failed", e); });

  if (typeof IntersectionObserver !== "undefined") {
    observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && sessionsStore.hasMore && !sessionsStore.loading) {
          sessionsStore.fetchMore();
        }
      },
      { threshold: 0 }
    );
    if (sentinel.value) observer.observe(sentinel.value);
  }
});

onUnmounted(() => {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
});

function activeSessionId() {
  return route.query.session || null;
}
</script>

<template>
  <div class="flex flex-col gap-0.5">
    <NavSectionLabel label="Sessions" collapsible :closed="sessionsCollapsed" @toggle="toggleSessions" />
    <template v-if="!sessionsCollapsed">
      <div class="flex items-center gap-1 px-1 pb-1">
        <UInput
          v-model="titleFilter"
          size="xs"
          icon="i-lucide-search"
          class="min-w-0 flex-1"
          data-testid="session-filter-input"
          placeholder="Filter sessions…"
          aria-label="Filter sessions by title"
        />
        <UButton
          size="xs"
          icon="i-lucide-clock"
          class="sched-filter"
          :color="scheduledOnly ? 'primary' : 'neutral'"
          :variant="scheduledOnly ? 'solid' : 'outline'"
          :aria-pressed="scheduledOnly"
          aria-label="Scheduled only"
          title="Scheduled only"
          @click="scheduledOnly = !scheduledOnly"
        />
      </div>
      <p v-if="sessionsStore.loaded && visibleSessions.length === 0" class="px-2.5 py-1 text-xs text-muted">
        No conversations yet
      </p>
      <SessionItem
        v-for="s in visibleSessions"
        :key="s.id"
        :session="s"
        :active="s.id === activeSessionId()"
      />
      <!-- IntersectionObserver sentinel for lazy loading — hidden while a filter is active -->
      <div v-if="!scheduledOnly && !hasTitleFilter" ref="sentinel" class="h-px" aria-hidden="true" />
    </template>
  </div>
</template>
