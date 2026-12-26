<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import TabNav from "../../components/ui/TabNav.vue";
import { ref, onMounted, provide } from "vue";
import AdvancedTuples from "./AdvancedTuples.vue";
import Provisioning from "./Provisioning.vue";
import Members from "./Members.vue";
import UsersTab from "./UsersTab.vue";
import GroupsTab from "./GroupsTab.vue";
import ToolsTab from "./ToolsTab.vue";
import AgentsTab from "./AgentsTab.vue";
import { useAccessControl, ACCESS_CTX } from "./useAccessControl.js";

// ── tab-local selection refs declared first so the composable can close over them ──

const selectedUser  = ref(null);   // principal object
const selectedGroup = ref(null);   // group object from derivedGroups
const selectedAgent = ref(null);

// ── shared composable — instantiated once, provided to future tab children ────

const ctx = useAccessControl({ selectedUser, selectedGroup, selectedAgent });
provide(ACCESS_CTX, ctx);

const {
  fgaEnabled, warnings, forbidden,
  error, mutError,
  load,
} = ctx;

// ── tabs ──────────────────────────────────────────────────────────────────────

const TABS = ["Members", "Users", "Groups", "Tools", "Agents", "Provisioning", "Advanced"];
const activeTab = ref("Members");

onMounted(load);

// Reset selection when tab changes — selectedUser/Group/Agent are shell refs
// injected by tab children; they survive unmount so must be cleared explicitly.
function setTab(tab) {
  activeTab.value     = tab;
  selectedUser.value  = null;
  selectedGroup.value = null;
  selectedAgent.value = null;
}

</script>

<template>
  <PageShell title="Access Control" icon="i-lucide-users" tabbed>
    <template v-if="!forbidden" #toolbar>
      <TabNav
        data-testid="tab-strip"
        label="Access Control sections"
        :items="TABS.map((t) => ({ key: t, label: t }))"
        :model-value="activeTab"
        @update:model-value="setTab"
      />
    </template>
    <!-- not-an-admin empty-state -->
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <!-- dev allow-all banner -->
      <UAlert
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        v-if="!fgaEnabled"
        data-testid="fga-disabled-banner"
      >
        <template #description>
          OpenFGA is disabled — dev allow-all mode. Role assignments are not enforced.
        </template>
      </UAlert>
      <!-- warnings -->
      <UAlert
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        v-for="(w, i) in warnings"
        :key="i"
      >
        <template #description>{{ w }}</template>
      </UAlert>
      <!-- load error -->
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        v-if="error"
        data-testid="error-banner"
      >
        <template #description>{{ error }}</template>
      </UAlert>
      <!-- mutation error -->
      <UAlert color="error" variant="subtle" icon="i-lucide-circle-alert" v-if="mutError">
        <template #description>{{ mutError }}</template>
      </UAlert>
      <div v-if="activeTab === 'Members'" data-testid="pane-Members">
        <Members />
      </div>
      <UsersTab v-else-if="activeTab === 'Users'" />
      <GroupsTab v-else-if="activeTab === 'Groups'" />
      <ToolsTab v-else-if="activeTab === 'Tools'" />
      <AgentsTab v-else-if="activeTab === 'Agents'" />
      <Provisioning v-else-if="activeTab === 'Provisioning'" />
      <AdvancedTuples v-else-if="activeTab === 'Advanced'" />
    </template>
  </PageShell>
</template>
