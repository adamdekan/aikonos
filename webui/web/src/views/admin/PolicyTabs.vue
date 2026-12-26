<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import TabNav from "../../components/ui/TabNav.vue";
import { computed, markRaw, onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import Audit from "./Audit.vue";
import AuditHistory from "./AuditHistory.vue";
import DecisionTrace from "./DecisionTrace.vue";
import PolicySimulator from "./PolicySimulator.vue";
import Alerts from "./Alerts.vue";
import { authedEventSource } from "../../api/auditStream.js";

const ESF = authedEventSource;

const TABS = Object.freeze([
  { key: "audit",      label: "Audit",         comp: markRaw(Audit) },
  { key: "history",    label: "Audit History",  comp: markRaw(AuditHistory) },
  { key: "decisions",  label: "Decisions",      comp: markRaw(DecisionTrace) },
  { key: "simulator",  label: "Simulator",      comp: markRaw(PolicySimulator) },
  { key: "alerts",     label: "Alerts",         comp: markRaw(Alerts) },
]);

const KEYS = TABS.map((t) => t.key);

const route  = useRoute();
const router = useRouter();

const activeKey = computed(() =>
  KEYS.includes(route.query.tab) ? route.query.tab : "audit"
);

const activeComponent = computed(
  () => TABS.find((t) => t.key === activeKey.value).comp
);

onMounted(() => {
  if (!KEYS.includes(route.query.tab)) {
    router.replace("/admin/policy?tab=audit");
  }
});

function selectTab(key) {
  router.push("/admin/policy?tab=" + key);
}
</script>

<template>
  <PageShell title="Policy" icon="i-lucide-scale" width="wide" tabbed>
    <template #toolbar>
      <TabNav
        label="Policy sections"
        testid-prefix="policy-tab-"
        :items="TABS"
        :model-value="activeKey"
        @update:model-value="selectTab"
      />
    </template>
    <component :is="activeComponent" v-bind="activeKey === 'audit' ? { eventSourceFactory: ESF } : {}" />
  </PageShell>
</template>
