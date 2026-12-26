<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref } from "vue";
import { get, download } from "../../api/client.js";
import DataTable from "../../components/ui/DataTable.vue";
import FormField from "../../components/ui/FormField.vue";
import DecisionBadge from "../../components/audit/DecisionBadge.vue";
import EventDetail from "../../components/audit/EventDetail.vue";
import { fmtTimeHistory, actor, normalizeEvent } from "../../components/audit/audit-format.js";
import { toJson, toCsv } from "./auditExport.js";

// ── Search form state ─────────────────────────────────────────────────────────
const filterStart     = ref("");
const filterEnd       = ref("");
const filterActor     = ref("");
const filterEventType = ref("");
const filterDecision  = ref("");

// ── Result state ──────────────────────────────────────────────────────────────
const events     = ref([]);
const nextCursor = ref("");
const loading    = ref(false);
const forbidden  = ref(false);

// ── Verify state ──────────────────────────────────────────────────────────────
const verifyResult  = ref(null);   // VerifyAuditChainResponse shape or null
const verifyLoading = ref(false);

// ── Side inspector ────────────────────────────────────────────────────────────
const selectedEvent = ref(null);

// Decision records can be exported with the archived policy they name and
// re-checked offline (scripts/replay-decision.sh, docs/15-decision-replay.md).
const DECISION_EVENT   = "aikonos.broker.policy.decision";
const evidenceLoading  = ref(false);
const evidenceError    = ref("");

// The last filter params used for the initial search — reused on "Load more".
let lastParams = null;

function buildParams(cursor = "") {
  const p = new URLSearchParams();
  if (filterStart.value)     p.set("start",      filterStart.value);
  if (filterEnd.value)       p.set("end",        filterEnd.value);
  if (filterActor.value)     p.set("actor",      filterActor.value);
  if (filterEventType.value) p.set("event_type", filterEventType.value);
  if (filterDecision.value)  p.set("decision",   filterDecision.value);
  if (cursor)                p.set("cursor",     cursor);
  return p.toString();
}

async function search() {
  forbidden.value = false;
  loading.value   = true;
  events.value    = [];
  nextCursor.value = "";
  verifyResult.value = null;
  selectedEvent.value = null;
  lastParams = buildParams();
  try {
    const qs   = lastParams ? `?${lastParams}` : "";
    const resp = await get(`/admin/audit/query${qs}`);
    if (resp.forbidden) { forbidden.value = true; return; }
    events.value     = (resp.events ?? []).map(normalizeEvent);
    nextCursor.value = resp.nextCursor ?? "";
  } finally {
    loading.value = false;
  }
}

async function loadMore() {
  if (!nextCursor.value) return;
  loading.value = true;
  try {
    const base   = lastParams ? `${lastParams}&` : "";
    const qs     = `?${base}cursor=${encodeURIComponent(nextCursor.value)}`;
    const resp   = await get(`/admin/audit/query${qs}`);
    if (resp.forbidden) { forbidden.value = true; return; }
    events.value     = [...events.value, ...(resp.events ?? []).map(normalizeEvent)];
    nextCursor.value = resp.nextCursor ?? "";
  } finally {
    loading.value = false;
  }
}

async function verify() {
  forbidden.value    = false;
  verifyResult.value = null;
  verifyLoading.value = true;
  try {
    const resp = await get("/admin/audit/verify");
    if (resp.forbidden) { forbidden.value = true; return; }
    verifyResult.value = resp;
  } finally {
    verifyLoading.value = false;
  }
}

function selectRow(ev) {
  selectedEvent.value = selectedEvent.value?.event_id === ev.event_id ? null : ev;
  evidenceError.value = "";
}

async function downloadEvidence(ev) {
  evidenceLoading.value = true;
  evidenceError.value   = "";
  try {
    const res = await download(`/admin/audit/evidence/${ev.event_id}`);
    if (res.forbidden) {
      evidenceError.value = "Exporting evidence requires a tenant admin.";
      return;
    }
    downloadBlob(res.text, `aikonos-evidence-${ev.event_id}.json`, "application/json");
  } catch (e) {
    evidenceError.value = e.message;
  } finally {
    evidenceLoading.value = false;
  }
}

function closeInspector() {
  selectedEvent.value = null;
}

function downloadBlob(content, filename, mime) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a   = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportJson() {
  downloadBlob(toJson(events.value), "audit-history.json", "application/json");
}

function exportCsv() {
  downloadBlob(toCsv(events.value), "audit-history.csv", "text/csv");
}

// clipboard copy for verify card chips
const copiedId = ref(null);
function copyId(id) {
  navigator.clipboard?.writeText(id).then(() => {
    copiedId.value = id;
    setTimeout(() => { copiedId.value = null; }, 1000);
  }).catch(() => {});
}

const TABLE_COLS = [
  { key: "time",     label: "Time",     width: "180px" },
  { key: "event",    label: "Event",    width: "220px" },
  { key: "actor",    label: "Actor",    width: "160px" },
  { key: "resource", label: "Resource" },
  { key: "decision", label: "Decision", width: "90px" },
];
</script>

<template>
  <PageShell title="Audit History" icon="i-lucide-scroll-text">
    <!-- ── Header ─────────────────────────────────────────────────────── -->
    <!-- ── Not-an-admin empty-state ──────────────────────────────────── -->
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <!-- ── Toolbar (filter bar) ───────────────────────────────────── -->
      <div class="flex flex-col gap-3">
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <FormField label="Start">
            <UInput
              data-testid="filter-start"
              type="datetime-local"
              v-model="filterStart"
              class="w-full"
            />
          </FormField>
          <FormField label="End">
            <UInput data-testid="filter-end" type="datetime-local" v-model="filterEnd" class="w-full" />
          </FormField>
          <FormField label="Actor">
            <UInput
              data-testid="filter-actor"
              type="text"
              v-model="filterActor"
              placeholder="user@example.com"
              class="w-full"
            />
          </FormField>
          <FormField label="Event type">
            <UInput
              data-testid="filter-event-type"
              type="text"
              v-model="filterEventType"
              placeholder="aikonos.broker.…"
              class="w-full"
            />
          </FormField>
          <FormField label="Decision">
            <SelectField
              data-testid="filter-decision"
              v-model="filterDecision"
              :items="[
                { label: 'All', value: '' },
                { label: 'ALLOW', value: '1' },
                { label: 'DENY', value: '2' },
                { label: 'APPROVAL', value: '3' },
                { label: 'STEP-UP', value: '4' },
              ]"
              class="w-full"
            />
          </FormField>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            icon="i-lucide-search"
            data-testid="search-btn"
            :disabled="loading"
            @click="search"
          >
            Search
          </UButton>
          <UButton
            color="neutral"
            variant="ghost"
            :loading="verifyLoading"
            data-testid="verify-btn"
            :disabled="verifyLoading"
            @click="verify"
          >
            Verify integrity
          </UButton>
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-download"
            @click="exportJson"
            title="Export loaded events as JSON"
          >
            JSON
          </UButton>
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-download"
            @click="exportCsv"
            title="Export loaded events as CSV"
          >
            CSV
          </UButton>
        </div>
      </div>
      <!-- ── Verify result card ─────────────────────────────────────── -->
      <div
        v-if="verifyResult"
        data-testid="verify-result"
        :class="[
          'flex flex-col gap-2 rounded-lg border p-3 text-sm',
          verifyResult.ok ? 'ok border-success/40 bg-success/10' : 'fail border-error/40 bg-error/10',
        ]"
      >
        <div class="flex flex-wrap items-center gap-1.5">
          <UIcon
            :name="verifyResult.ok ? 'i-lucide-circle-check' : 'i-lucide-circle-x'"
            :class="['size-4', verifyResult.ok ? 'text-success' : 'text-error']"
          />
          <template v-if="verifyResult.ok">
            Chain intact · {{ verifyResult.total }} events
            <span v-if="verifyResult.signed"> · signatures verified</span>
          </template>
          <template v-else-if="verifyResult.verdict === 'incomplete'">
            Verification incomplete · {{ verifyResult.total }} events checked
            <span v-if="verifyResult.truncated"> · newest events not reached</span>
            <span v-if="verifyResult.skipped"> · {{ verifyResult.skipped }} unreadable object(s)</span>
          </template>
          <template v-else>
            Chain NOT intact · {{ verifyResult.total }} events ·
            {{ verifyResult.breaks?.length ?? 0 }} break(s) ·
            {{ verifyResult.signatureFailures?.length ?? 0 }} sig failure(s)
          </template>
        </div>
        <template v-if="!verifyResult.ok">
          <div v-if="verifyResult.breaks?.length" class="flex flex-wrap items-center gap-1.5">
            <span class="text-xs text-muted">Breaks:</span>
            <UButton
              v-for="b in verifyResult.breaks"
              :key="b.eventId"
              size="xs"
              color="neutral"
              variant="outline"
              class="event-id-chip font-mono"
              title="Copy"
              :icon="copiedId === b.eventId ? 'i-lucide-check' : 'i-lucide-copy'"
              :label="b.eventId"
              @click="copyId(b.eventId)"
            />
          </div>
          <div v-if="verifyResult.signatureFailures?.length" class="flex flex-wrap items-center gap-1.5">
            <span class="text-xs text-muted">Sig failures:</span>
            <UButton
              v-for="f in verifyResult.signatureFailures"
              :key="f.eventId"
              size="xs"
              color="neutral"
              variant="outline"
              class="event-id-chip font-mono"
              title="Copy"
              :icon="copiedId === f.eventId ? 'i-lucide-check' : 'i-lucide-copy'"
              :label="f.eventId"
              @click="copyId(f.eventId)"
            />
          </div>
        </template>
      </div>
      <!-- ── Table + side inspector ──────────────────────────────────── -->
      <div class="flex flex-col gap-4 xl:flex-row">
        <div class="flex min-w-0 flex-1 flex-col items-center gap-3">
          <DataTable
            :columns="TABLE_COLS"
            :rows="events"
            :loading="loading"
            empty-text="No events loaded. Set filters and search."
            :row-attrs="{ 'data-testid': 'audit-history-row' }"
            :on-row-select="selectRow"
          >
            <template #time="{ row: ev }">
              <div
                class="text-muted font-mono text-xs wrap-break-word whitespace-nowrap"
                data-testid="audit-history-time"
              >
                {{ fmtTimeHistory(ev) }}
              </div>
            </template>
            <template #event="{ row: ev }">
              <div class="text-primary font-mono text-xs wrap-break-word">{{ ev.event_type }}</div>
            </template>
            <template #actor="{ row: ev }">
              <div class="font-mono text-xs wrap-break-word max-w-64 truncate" :title="actor(ev)">
                {{ actor(ev) }}
              </div>
            </template>
            <template #resource="{ row: ev }">
              <div class="text-muted max-w-64 truncate" :title="ev.resource_ref">
                {{ ev.resource_ref }}
              </div>
            </template>
            <template #decision="{ row: ev }"><DecisionBadge :decision="ev.decision" /></template>
          </DataTable>
          <!-- Load more -->
          <UButton
            color="neutral"
            variant="ghost"
            :loading="loading"
            v-if="nextCursor && !loading"
            data-testid="load-more-btn"
            @click="loadMore"
          >
            Load more
          </UButton>
        </div>
        <!-- Side inspector -->
        <div
          v-if="selectedEvent"
          class="w-full shrink-0 self-start p-4 xl:w-96 rounded-lg border border-default bg-(--bg-elevated)"
        >
          <div class="mb-2 flex items-center justify-between">
            <span class="text-sm font-semibold">Event</span>
            <UButton
              color="neutral"
              variant="ghost"
              icon="i-lucide-x"
              @click="closeInspector"
              title="Close"
            ></UButton>
          </div>
          <EventDetail :ev="selectedEvent" />
          <div
            v-if="selectedEvent.event_type === DECISION_EVENT"
            class="mt-4 flex flex-col items-start gap-2"
            data-testid="evidence-panel"
          >
            <UButton
              color="neutral"
              variant="ghost"
              :loading="evidenceLoading"
              icon="i-lucide-download"
              data-testid="evidence-btn"
              :disabled="evidenceLoading"
              @click="downloadEvidence(selectedEvent)"
            >
              Download evidence
            </UButton>
            <p class="text-xs text-muted">
              The decision with the archived policy that made it.
              <code>scripts/replay-decision.sh</code> re-runs it offline and names the rule that decided.
            </p>
            <p v-if="evidenceError" class="text-xs text-error" data-testid="evidence-error">
              {{ evidenceError }}
            </p>
          </div>
        </div>
      </div>
    </template>
  </PageShell>
</template>
