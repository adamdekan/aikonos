<script setup>
import { computed, markRaw } from "vue";
import { useRoute, useRouter } from "vue-router";
import PageShell from "../../components/ui/PageShell.vue";
import TabNav from "../../components/ui/TabNav.vue";
import GeneralSettings from "./GeneralSettings.vue";
import OrgInstructions from "./OrgInstructions.vue";
import Automation from "./Automation.vue";
import WorkflowGovernance from "./WorkflowGovernance.vue";
import Capabilities from "./Capabilities.vue";
import Observability from "./Observability.vue";
import InstallAllowlist from "./InstallAllowlist.vue";
import M365Connection from "./M365Connection.vue";
import WebSearchConfig from "./WebSearchConfig.vue";
import Network from "./Network.vue";
import RateLimits from "./RateLimits.vue";
import SpendCaps from "./SpendCaps.vue";
import IdentitySettings from "./IdentitySettings.vue";

// Settings is a category-tabbed shell. "General" holds the raw config table;
// the org-governance pages (previously top-level Admin nav items) are folded in
// here as categories. Each pane component is unchanged — it keeps its own
// explanatory lede, load/save wiring, and forbidden empty-state.
const TABS = Object.freeze([
  { key: "general",             label: "General",             comp: markRaw(GeneralSettings) },
  { key: "org-instructions",    label: "Org Instructions",    comp: markRaw(OrgInstructions) },
  { key: "automation",          label: "Automation Controls", comp: markRaw(Automation) },
  { key: "workflow-governance", label: "Workflow Governance", comp: markRaw(WorkflowGovernance) },
  { key: "capabilities",        label: "Capabilities",        comp: markRaw(Capabilities) },
  { key: "identity",            label: "Identity",            comp: markRaw(IdentitySettings) },
  { key: "network",             label: "Network Access",      comp: markRaw(Network) },
  { key: "rate-limits",         label: "Rate Limits",         comp: markRaw(RateLimits) },
  { key: "spend-caps",          label: "Spend Caps",          comp: markRaw(SpendCaps) },
  { key: "connector-allowlist", label: "Connector Allowlist", comp: markRaw(InstallAllowlist) },
  { key: "m365",                label: "Microsoft 365",       comp: markRaw(M365Connection) },
  { key: "websearch",           label: "Web Search",          comp: markRaw(WebSearchConfig) },
  { key: "observability",       label: "Observability",       comp: markRaw(Observability) },
]);

const KEYS = TABS.map((t) => t.key);

const route  = useRoute();
const router = useRouter();

// Default to General when ?tab is absent or unrecognized — no redirect, so a
// bare /admin/settings renders immediately (the config table mounts on load).
const activeKey = computed(() =>
  KEYS.includes(route.query.tab) ? route.query.tab : "general"
);

const activeComponent = computed(
  () => TABS.find((t) => t.key === activeKey.value).comp
);

function selectTab(key) {
  router.push("/admin/settings?tab=" + key);
}
</script>

<template>
  <PageShell title="Settings" icon="i-lucide-settings" tabbed>
    <template #body>
      <div class="flex min-h-0 flex-1 flex-col lg:flex-row">
        <TabNav
          vertical
          label="Settings sections"
          testid-prefix="settings-tab-"
          :items="TABS"
          :model-value="activeKey"
          @update:model-value="selectTab"
        />
        <div class="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <component :is="activeComponent" />
        </div>
      </div>
    </template>
  </PageShell>
</template>
