<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import { listAlerts } from "../../api/admin.js";
import DataTable from "../../components/ui/DataTable.vue";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const alerts    = ref([]);
const forbidden = ref(false);
const loading   = ref(false);

async function load() {
  loading.value   = true;
  forbidden.value = false;
  try {
    const data = await listAlerts();
    if (data.forbidden) { forbidden.value = true; return; }
    alerts.value = data.alerts ?? [];
  } catch (e) {
    toast("err", e.message);
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function severityColor(s) {
  return { critical: "error", warning: "warning", info: "info" }[String(s).toLowerCase()] ?? "info";
}

function fmtTime(t) {
  if (!t) return "";
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? String(t) : d.toLocaleString();
}

function fmtSummary(s) {
  if (s == null) return "";
  if (typeof s === "string") return s;
  return JSON.stringify(s);
}

const TABLE_COLS = [
  { key: "firedAt",  label: "Time",     width: "180px" },
  { key: "rule",     label: "Rule" },
  { key: "severity", label: "Severity", width: "100px" },
  { key: "summary",  label: "Detail" },
];
</script>

<template>
  <PageShell title="Alerts" icon="i-lucide-scroll-text">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <DataTable
        :columns="TABLE_COLS"
        :rows="alerts"
        :loading="loading"
        empty-text="No alerts. Alerting rules fire only when configured (escalation, unusual actor/host, off-hours destructive, deny-rate)."
        :row-attrs="{ 'data-testid': 'alert-row' }"
      >
        <template #firedAt="{ row }">
          <div class="font-mono text-xs wrap-break-word text-muted">{{ fmtTime(row.firedAt) }}</div>
        </template>
        <template #rule="{ row }">
          <div class="font-mono text-xs wrap-break-word">{{ row.rule }}</div>
        </template>
        <template #severity="{ row }">
          <UBadge :color="severityColor(row.severity)">{{ row.severity }}</UBadge>
        </template>
        <template #summary="{ row }">
          <div class="text-muted break-words">{{ fmtSummary(row.summary) }}</div>
        </template>
      </DataTable>
    </template>
  </PageShell>
</template>
