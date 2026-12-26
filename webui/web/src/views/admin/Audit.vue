<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref, computed, onMounted, onUnmounted, watch } from "vue";

import DecisionBadge from "../../components/audit/DecisionBadge.vue";
import EventDetail from "../../components/audit/EventDetail.vue";
import { fmtTimeLive, actor, detail, decision, chain } from "../../components/audit/audit-format.js";
import { toJson, toCsv } from "./auditExport.js";

// eventSourceFactory is injectable for tests: pass a function () => EventSource-like.
// When null/undefined, the view renders a "not configured" empty-state.
const props = defineProps({
  eventSourceFactory: {
    type: Function,
    default: null,
  },
});

const events           = ref([]);
const connected        = ref(false);
const notConfigured    = ref(false);   // factory absent, or a probe of /audit/stream returned 501
const reconnecting     = ref(false);   // transient failure — retrying with backoff
const disconnected     = ref(false);   // retries exhausted — manual Reconnect available
const filter           = ref("");
const tenantFilter     = ref("");      // "" = All tenants
const agentFilter      = ref("");      // "" = any actor agent (AG-12)
const subjectFilter    = ref("");      // "" = any subject (AG-12)
const expanded         = ref(new Set()); // _id values of expanded rows
const MAX              = 1000;

// Live-stream affordances
const paused   = ref(false);
const pending  = ref([]);  // buffer while paused
const atTop    = ref(true); // whether scroll position is at top (tail-lock)
const scrollEl = ref(null); // template ref for scroll container

let es               = null;
let retryTimer       = null;
let retryAttempt     = 0;
let probeController  = null;
let destroyed        = false;
// Bumped on every connect() so a slow classifyAndHandleFailure() probe that
// resolves after a newer connection has already started (e.g. a tenant-filter
// change) can detect it's stale and no-op instead of disrupting the fresh
// connection.
let generation       = 0;

const MAX_RETRIES    = 5;
const BASE_DELAY_MS  = 1000;
const MAX_DELAY_MS   = 30000;

function add(ev) {
  ev._id = (ev.event_id || "") + ":" + Date.now() + Math.random();
  events.value.unshift(ev);
  if (events.value.length > MAX) events.value.pop();
}

function clearRetryTimer() {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
}

function closeStream() {
  if (es) {
    es.onopen = null; es.onerror = null; es.onmessage = null;
    es.close();
    es = null;
  }
}

function scheduleRetry() {
  if (retryAttempt >= MAX_RETRIES) {
    reconnecting.value = false;
    disconnected.value = true;
    return;
  }
  reconnecting.value = true;
  disconnected.value = false;
  const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** retryAttempt);
  retryAttempt += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connect();
  }, delay);
}

// Classify a connection failure: probe /audit/stream and abort right after the
// response headers arrive. HTTP 501 = the proxy has no OBSERVABILITY_URL configured
// (terminal, no point retrying). Anything else — network error, 5xx, aborted probe —
// is treated as transient and retried with capped exponential backoff.
async function classifyAndHandleFailure() {
  const gen = generation;
  closeStream();
  connected.value = false;

  probeController = new AbortController();
  let status = null;
  try {
    const resp = await fetch("/audit/stream", { signal: probeController.signal });
    status = resp.status;
  } catch {
    status = null;
  } finally {
    probeController?.abort();
    probeController = null;
  }

  if (destroyed) return;
  // A newer connect() (e.g. a tenant-filter change) already superseded this
  // probe — don't let a stale resolution flip state on the fresh connection.
  if (gen !== generation) return;

  if (status === 501) {
    notConfigured.value = true;
    reconnecting.value  = false;
    disconnected.value  = false;
    clearRetryTimer();
    return;
  }

  scheduleRetry();
}

function connect() {
  generation += 1;
  const factory = props.eventSourceFactory;
  if (!factory) { notConfigured.value = true; return; }
  closeStream();
  try {
    const url = tenantFilter.value
      ? `/audit/stream?tenant=${encodeURIComponent(tenantFilter.value)}`
      : "/audit/stream";
    es = factory(url);
    es.onopen  = () => {
      connected.value     = true;
      reconnecting.value  = false;
      disconnected.value  = false;
      notConfigured.value = false;
      retryAttempt        = 0;
    };
    es.onerror = () => { classifyAndHandleFailure(); };
    es.onmessage = (m) => {
      try {
        const ev = JSON.parse(m.data);
        if (paused.value) {
          ev._id = (ev.event_id || "") + ":" + Date.now() + Math.random();
          pending.value.unshift(ev);
          if (pending.value.length > MAX) pending.value.pop();
        } else {
          add(ev);
        }
      } catch { /* ignore parse errors */ }
    };
  } catch {
    classifyAndHandleFailure();
  }
}

// Manual Reconnect: resets backoff state and retries immediately.
function reconnect() {
  retryAttempt        = 0;
  clearRetryTimer();
  disconnected.value  = false;
  notConfigured.value = false;
  reconnecting.value  = false;
  connect();
}

// F44: a tenant-filter change re-establishes the SSE connection scoped to the
// selected tenant (or unfiltered when cleared) via the existing connect path —
// no separate connection state machine.
watch(tenantFilter, () => {
  retryAttempt        = 0;
  clearRetryTimer();
  disconnected.value  = false;
  notConfigured.value = false;
  connect();
});

onMounted(connect);
onUnmounted(() => {
  destroyed = true;
  clearRetryTimer();
  probeController?.abort();
  closeStream();
});

function toggleExpand(id) {
  const s = new Set(expanded.value);
  if (s.has(id)) s.delete(id); else s.add(id);
  expanded.value = s;
}

// Pause / resume
function togglePause() {
  if (paused.value) {
    // flush pending into events (prepend in order — pending is newest-first)
    for (const ev of [...pending.value].reverse()) {
      events.value.unshift(ev);
    }
    if (events.value.length > MAX) events.value.splice(MAX);
    pending.value = [];
    paused.value = false;
  } else {
    paused.value = true;
  }
}

function jumpToLatest() {
  paused.value && togglePause();
  if (scrollEl.value) scrollEl.value.scrollTop = 0;
  atTop.value = true;
}

function onScroll(e) {
  atTop.value = e.target.scrollTop < 40;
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
  downloadBlob(toJson(filtered.value), "audit-events.json", "application/json");
}

function exportCsv() {
  downloadBlob(toCsv(filtered.value), "audit-events.csv", "text/csv");
}

const counts = computed(() => {
  const c = { ALLOW: 0, DENY: 0, APPROVAL: 0 };
  for (const e of events.value) {
    const d = decision(e);
    if (d?.label === "ALLOW") c.ALLOW++;
    else if (d?.label === "DENY") c.DENY++;
    else if (d?.label === "APPROVAL" || d?.label === "STEP-UP") c.APPROVAL++;
  }
  return c;
});

const filtered = computed(() => {
  const q  = filter.value.trim().toLowerCase();
  const tf = tenantFilter.value;
  let result = events.value;
  if (tf) result = result.filter((e) => e.tenant_id === tf);
  if (agentFilter.value)   result = result.filter((e) => chain(e).agent === agentFilter.value);
  if (subjectFilter.value) result = result.filter((e) => chain(e).subject === subjectFilter.value);
  if (!q) return result;
  const terms   = q.split(/\s+/).filter(Boolean);
  const include = terms.filter((t) => !t.startsWith("-"));
  const exclude = terms.filter((t) => t.startsWith("-") && t.length > 1).map((t) => t.slice(1));
  return result.filter((e) => {
    const d = decision(e);
    const c = chain(e);
    const hay = [e.event_type, actor(e), e.resource_ref, detail(e), d?.label ?? "", c.subject, c.agent, c.delegatedBy, c.client]
      .join(" ").toLowerCase();
    if (include.some((t) => !hay.includes(t))) return false;
    if (exclude.some((t) => hay.includes(t)))  return false;
    return true;
  });
});

// Distinct tenant_ids seen in the full buffer for the tenant filter <select>.
const tenantIds = computed(() => {
  const seen = new Set();
  for (const e of events.value) if (e.tenant_id) seen.add(e.tenant_id);
  return [...seen].sort();
});

// Distinct actor agents / subjects seen, for the chain filters (AG-12).
function distinct(key) {
  const seen = new Set();
  for (const e of events.value) { const v = chain(e)[key]; if (v) seen.add(v); }
  return [...seen].sort();
}
const agentIds = computed(() => distinct("agent"));
const subjects = computed(() => distinct("subject"));

const short = (id) => (id && id.length > 13 ? id.slice(0, 8) + "…" : id || "—");

const pendingCount = computed(() => pending.value.length);
const showJumpPill = computed(() => paused.value ? pendingCount.value > 0 : !atTop.value);
const jumpLabel    = computed(() =>
  paused.value ? `▲ ${pendingCount.value} new` : "▼ Jump to latest"
);
</script>

<template>
  <PageShell title="Audit Stream" icon="i-lucide-scroll-text">
    <!-- ── Header ─────────────────────────────────────────────────────── -->
    <!-- Connection status pill -->
    <template #badge>
      <UBadge
        v-if="!notConfigured && !disconnected"
        class="conn-status gap-1.5"
        :class="{ live: connected }"
        :color="connected ? 'success' : 'warning'"
      >
        <span class="size-1.5 rounded-full bg-current" />
        {{ connected ? "live" : reconnecting ? "reconnecting…" : "connecting…" }}
      </UBadge>
    </template>
    <!-- ── Not-configured empty-state ────────────────────────────────── -->
    <UEmpty
      v-if="notConfigured"
      data-testid="not-configured"
      icon="i-lucide-activity"
      title="Audit stream not configured."
    >
      <template #description>
        Set <code>OBSERVABILITY_URL</code> in <code>server.mjs</code> to connect to the observability service
        SSE feed.
      </template>
      <template #actions>
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          data-testid="reconnect-btn"
          label="Reconnect"
          @click="reconnect"
        />
      </template>
    </UEmpty>
    <template v-else>
      <!-- ── Disconnected banner (retries exhausted) ───────────────── -->
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        v-if="disconnected"
        data-testid="disconnected-banner"
      >
        <template #description>
          Audit stream disconnected. Displayed events are from before the disconnect.
        </template>
        <template #actions>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            data-testid="reconnect-btn"
            label="Reconnect"
            @click="reconnect"
          />
        </template>
      </UAlert>
      <!-- ── Reconnecting banner (transient failure, retrying) ─────── -->
      <UAlert
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        v-else-if="reconnecting"
        data-testid="reconnecting-banner"
      >
        <template #description>Audit stream connection lost — reconnecting…</template>
      </UAlert>
      <!-- ── Toolbar ───────────────────────────────────────────────── -->
      <div class="flex flex-wrap items-center gap-2">
        <!-- Left: decision count chips -->
        <div class="flex flex-wrap items-center gap-1.5">
          <UBadge color="success">{{ counts.ALLOW }} allow</UBadge>
          <UBadge color="warning">{{ counts.APPROVAL }} approval</UBadge>
          <UBadge color="error">{{ counts.DENY }} deny</UBadge>
          <UBadge>{{ events.length }} total</UBadge>
        </div>
        <!-- Center: tenant + regex filter -->
        <div class="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:min-w-0 sm:flex-1">
          <SelectField
            v-model="tenantFilter"
            data-testid="tenant-filter"
            :items="[
              { label: 'All tenants', value: '' },
              ...tenantIds.map((tid) => ({ label: tid, value: tid })),
            ]"
            class="w-full sm:w-44"
          />
          <SelectField
            v-model="agentFilter"
            data-testid="audit-agent-filter"
            title="Filter by actor agent"
            :items="[{ label: 'All agents', value: '' }, ...agentIds.map((id) => ({ label: id, value: id }))]"
            class="w-full sm:w-44"
          />
          <SelectField
            v-model="subjectFilter"
            data-testid="audit-subject-filter"
            title="Filter by subject (the user acted for)"
            :items="[{ label: 'All subjects', value: '' }, ...subjects.map((s) => ({ label: s, value: s }))]"
            class="w-full sm:w-44"
          />
          <UInput
            v-model="filter"
            placeholder="filter events… (-term excludes)"
            class="w-full sm:w-64"
            title="Space-separated terms; prefix with - to exclude"
          />
        </div>
        <!-- Right: pause + export -->
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            :icon="paused ? 'i-lucide-play' : 'i-lucide-pause'"
            @click="togglePause"
            :title="paused ? 'Resume stream' : 'Pause stream'"
          >
            {{ paused ? "Resume" : "Pause" }}
          </UButton>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-download"
            @click="exportJson"
            title="Export JSON"
          >
            JSON
          </UButton>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-download"
            @click="exportCsv"
            title="Export CSV"
          >
            CSV
          </UButton>
        </div>
      </div>
      <!-- ── Table scroll region ───────────────────────────────────── -->
      <div
        ref="scrollEl"
        class="scroll-min relative max-h-[70vh] min-h-60 overflow-auto rounded-lg border border-default"
        @scroll="onScroll"
      >
        <!-- New-events / jump-to-latest pill -->
        <div v-if="showJumpPill" class="sticky top-10 z-20 flex h-0 justify-center">
          <UButton
            size="xs"
            class="h-7 rounded-full shadow-lg"
            aria-live="polite"
            :label="jumpLabel"
            @click="jumpToLatest"
          />
        </div>
        <!-- Empty waiting state -->
        <div v-if="filtered.length === 0" class="py-16 text-center text-sm text-muted">
          Waiting for broker activity…
        </div>
        <table v-else class="w-full min-w-6xl text-left text-xs">
          <thead class="sticky top-0 z-10 bg-muted text-muted">
            <tr class="[&>th]:px-3 [&>th]:py-2.5 [&>th]:font-semibold [&>th]:whitespace-nowrap">
              <th>Time</th>
              <th>Event</th>
              <th>Actor</th>
              <th>Subject</th>
              <th>Agent</th>
              <th>Delegated by</th>
              <th>Client</th>
              <th>Resource</th>
              <th>Decision</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <template v-for="ev in filtered" :key="ev._id">
              <tr
                data-testid="audit-row"
                class="cursor-pointer hover:bg-elevated focus-visible:bg-elevated focus-visible:outline-none [&>td]:px-3 [&>td]:py-2"
                tabindex="0"
                @click="toggleExpand(ev._id)"
                @keydown.enter.prevent="toggleExpand(ev._id)"
                @keydown.space.prevent="toggleExpand(ev._id)"
              >
                <td class="font-mono whitespace-nowrap text-muted">{{ fmtTimeLive(ev) }}</td>
                <td class="font-mono text-primary">{{ ev.event_type }}</td>
                <td class="font-mono">{{ actor(ev) }}</td>
                <td
                  class="max-w-40 truncate font-mono"
                  data-testid="audit-subject"
                  :title="chain(ev).subject"
                >
                  {{ chain(ev).subject || "—" }}
                </td>
                <td class="max-w-40 truncate font-mono" data-testid="audit-agent" :title="chain(ev).agent">
                  {{ short(chain(ev).agent)
                  }}<span v-if="chain(ev).serviceAgent" class="text-primary" title="service agent"> svc</span>
                </td>
                <td
                  class="max-w-40 truncate font-mono"
                  data-testid="audit-delegated-by"
                  :title="chain(ev).delegatedBy"
                >
                  {{ chain(ev).delegatedBy || "—" }}
                </td>
                <td class="max-w-40 truncate font-mono" data-testid="audit-client" :title="chain(ev).client">
                  {{ short(chain(ev).client) }}
                </td>
                <td class="max-w-64 truncate text-muted" :title="ev.resource_ref">{{ ev.resource_ref }}</td>
                <td><DecisionBadge :decision="ev.decision" /></td>
                <td class="max-w-64 truncate text-muted" :title="detail(ev)">{{ detail(ev) }}</td>
              </tr>
              <tr v-if="expanded.has(ev._id)" data-testid="audit-detail" class="bg-muted">
                <td colspan="10" class="p-3">
                  <EventDetail :ev="ev" />
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </template>
  </PageShell>
</template>
