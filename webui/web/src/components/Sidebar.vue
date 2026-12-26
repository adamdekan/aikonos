<script setup>
import { ref, computed, onMounted, onUnmounted } from "vue";
import { useRoute } from "vue-router";
import wordmark from "../assets/aikonos-wordmark.svg";
import UserSwitcher from "./UserSwitcher.vue";
import SessionsNav from "./SessionsNav.vue";
import NavItem from "./NavItem.vue";
import NavSectionLabel from "./NavSectionLabel.vue";

import { useUserStore } from "../store/user.js";
import { useInboxStore } from "../store/inbox.js";
import { useAgentsStore } from "../store/agents.js";
import { refreshAdminStatus } from "../api/adminStatus.js";
import { listConnectorProviders } from "../api/connectors.js";
import { listUserSkills } from "../api/admin.js";
import { readCollapsed, writeCollapsed } from "../lib/collapsePref.js";
import { ICONS } from "../lib/icons.js";

const ADMIN_KEY = "aikonos.sidebar.adminCollapsed";

// The rail state is persisted by UDashboardSidebar; this mirrors it.
const rail = ref(false);
const adminCollapsed = ref(readCollapsed(ADMIN_KEY));
// Connections is shown only when the deployment has at least one connector
// provider configured (OAuth creds present). No configured provider → the nav
// item is hidden, since nothing can be connected.
const hasConnectorProviders = ref(false);

// Skill-gated feature nav (Schedules, Workflows, …) is hidden until the user's
// granted skills are known, and stays hidden when the grant is absent —
// deny-by-default, matching the broker. Purely cosmetic: every RPC is still
// FGA-gated server-side.
const grantedSkills = ref([]);

function toggleAdmin() {
  adminCollapsed.value = !adminCollapsed.value;
  writeCollapsed(ADMIN_KEY, adminCollapsed.value);
}
const route = useRoute();
const userStore = useUserStore();
const inboxStore = useInboxStore();
const agentsStore = useAgentsStore();

// Every inbox check is a database read and an audit event, so a tab nobody looks
// at does not ask; it catches up when it is shown again.
const INBOX_POLL_MS = 30_000;
let pollTimer = null;
let checkedAt = 0;

function checkInbox() {
  if (document.hidden) return;
  checkedAt = Date.now();
  inboxStore.refresh();
}
function onVisibilityChange() {
  if (Date.now() - checkedAt >= INBOX_POLL_MS) checkInbox();
}

onMounted(() => {
  refreshAdminStatus();
  checkInbox();
  agentsStore.refresh();
  listConnectorProviders()
    .then((data) => {
      hasConnectorProviders.value = (data.providers ?? []).length > 0;
    })
    .catch(() => {
      hasConnectorProviders.value = false;
    });
  listUserSkills()
    .then((data) => {
      grantedSkills.value = data.skills ?? [];
    })
    .catch(() => {
      grantedSkills.value = [];
    });
  pollTimer = setInterval(checkInbox, INBOX_POLL_MS);
  document.addEventListener("visibilitychange", onVisibilityChange);
});

onUnmounted(() => {
  document.removeEventListener("visibilitychange", onVisibilityChange);
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
});

// requiredSkill gates a nav item on an FGA capability-skill grant. New
// skill-gated features add their entry here with the matching skill id.
const workspaceItems = computed(() =>
  [
    { label: "Chat", to: "/chat", icon: ICONS.chat },
    { label: "Files", to: "/files", icon: ICONS.files },
    ...(hasConnectorProviders.value
      ? [{ label: "Connections", to: "/connections", icon: ICONS.connections }]
      : []),
    { label: "Schedules", to: "/schedules", icon: ICONS.schedules, requiredSkill: "scheduler" },
    { label: "Workflows", to: "/workflows", icon: ICONS.workflows, requiredSkill: "workflows" },
    // No requiredSkill: the nav entry stays present even when the caller lacks
    // skill:personal-skills — Skills.vue renders
    // its own no-access panel on a 403 instead of the item disappearing.
    { label: "My Skills", to: "/skills", icon: ICONS.book },
    { label: "Inbox", to: "/inbox", icon: ICONS.inbox },
  ].filter((item) => !item.requiredSkill || grantedSkills.value.includes(item.requiredSkill)),
);

// Org Instructions / Automation Controls / Workflow Governance / Capabilities
// now live as categories inside Settings (see Settings.vue tab strip), so they
// are intentionally absent from this top-level Admin nav.
// Members lives as the first tab inside Access Control; Connector Allowlist,
// Microsoft 365, Network Access, Rate Limits and Spend Caps as categories
// inside Settings — none get a top-level item.
const adminItems = [
  { label: "Access Control", to: "/admin/roles",         icon: ICONS.users },
  { label: "Tools",          to: "/admin/skills",        icon: ICONS.tool },
  { label: "Skills",         to: "/admin/skill-bundles", icon: ICONS.book },
  { label: "MCP",            to: "/admin/mcp",           icon: ICONS.server },
  { label: "Agents",         to: "/admin/agents",        icon: ICONS.bot },
  { label: "LLM Providers",  to: "/admin/providers",     icon: ICONS.cpu },
  { label: "Runs",           to: "/admin/runs",          icon: ICONS.workflows },
  { label: "Policy",         to: "/admin/policy",        icon: ICONS.scale },
  { label: "Settings",       to: "/admin/settings",      icon: ICONS.settings },
];

function isActive(path) {
  if (path === "/") return route.path === "/";
  return route.path === path || route.path.startsWith(path + "/");
}
</script>

<template>
  <UDashboardSidebar
    id="main"
    v-model:collapsed="rail"
    collapsible
    :default-size="15"
    :collapsed-size="4"
    :class="['sidebar', { rail }]"
  >
    <template #header="{ collapsed, collapse }">
      <img v-if="!collapsed" class="block h-9 w-auto" :src="wordmark" alt="Aikonos" width="93" height="36" />
      <UButton
        icon="i-lucide-panel-left"
        color="neutral"
        variant="ghost"
        :class="['hidden text-muted lg:inline-flex', collapsed ? 'mx-auto' : 'ms-auto']"
        data-testid="sidebar-toggle"
        :aria-label="collapsed ? 'Expand sidebar' : 'Collapse sidebar'"
        :title="collapsed ? 'Expand sidebar' : 'Collapse sidebar'"
        @click="collapse(!collapsed)"
      />
    </template>
    <template #default="{ collapsed }">
      <div
        class="sidebar-scroll scroll-min flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pb-3"
        v-autoscroll
      >
        <nav class="nav-section flex flex-col gap-0.5" aria-label="Workspace">
          <NavSectionLabel v-if="!collapsed" label="Workspace" />
          <NavItem
            v-for="item in workspaceItems"
            :key="item.to"
            :to="item.to"
            :label="item.label"
            :icon="item.icon"
            :active="isActive(item.to)"
            :collapsed="collapsed"
          >
            <UBadge
              v-if="item.to === '/inbox' && inboxStore.count > 0"
              color="primary"
              variant="solid"
              size="sm"
              :class="[
                'justify-center rounded-full',
                collapsed ? 'absolute -end-1 -top-1 px-1 py-0' : 'ms-auto',
              ]"
              data-testid="inbox-badge"
            >
              {{ inboxStore.count }}
            </UBadge>
          </NavItem>
          <NavItem
            v-for="a in agentsStore.assigned"
            :key="a.id"
            :to="`/chat?agent=${a.id}`"
            :label="a.name"
            :icon="ICONS.bot"
            :active="route.fullPath === `/chat?agent=${a.id}`"
            :collapsed="collapsed"
            data-testid="assigned-agent"
          />
        </nav>
        <SessionsNav v-if="!collapsed" />
        <nav v-if="userStore.isAdmin" class="nav-section flex flex-col gap-0.5" aria-label="Admin">
          <NavSectionLabel
            v-if="!collapsed"
            label="Admin"
            collapsible
            :closed="adminCollapsed"
            @toggle="toggleAdmin"
          />
          <template v-if="collapsed || !adminCollapsed">
            <NavItem
              v-for="item in adminItems"
              :key="item.to"
              :to="item.to"
              :label="item.label"
              :icon="item.icon"
              :active="isActive(item.to)"
              :collapsed="collapsed"
            />
          </template>
        </nav>
      </div>
    </template>
    <template #footer="{ collapsed }">
      <UserSwitcher :collapsed="collapsed" />
    </template>
  </UDashboardSidebar>
</template>
