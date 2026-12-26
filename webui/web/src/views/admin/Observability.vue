<script setup>
import { ref, onMounted } from "vue";
import { getObservability } from "../../api/admin.js";
import PageShell from "../../components/ui/PageShell.vue";
import ErrorBanner from "../../components/ui/ErrorBanner.vue";

// Read-only telemetry-export state. The OTLP endpoint is AIKONOS_OTEL_ENDPOINT,
// a broker deploy-time env var consumed once at startup to build the
// MeterProvider — it is process-global (not tenant-scoped) and cannot be
// rewired at runtime, so this page displays it and never edits it.
const loading = ref(false);
const error = ref("");
const forbidden = ref(false);
const info = ref(null);

async function load() {
  loading.value = true;
  error.value = "";
  forbidden.value = false;
  try {
    const data = await getObservability();
    if (data.forbidden) { forbidden.value = true; return; }
    info.value = data;
  } catch (e) {
    error.value = e.message || "Failed to load observability info.";
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <PageShell title="Observability" icon="i-lucide-activity">
    <p class="max-w-prose text-sm text-muted">
      Telemetry export from the broker to an OpenTelemetry collector. The endpoint is set at deploy time via
      the <span class="font-mono text-xs break-all">AIKONOS_OTEL_ENDPOINT</span> environment variable and read
      once when the broker starts — it applies to the whole deployment, not a single tenant. Changing it
      requires editing the env and restarting the broker; it cannot be edited here.
    </p>
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <ErrorBanner v-else-if="error" :message="error" data-testid="obs-error">
      <template #action>
        <UButton color="neutral" variant="outline" data-testid="obs-retry" @click="load">Retry</UButton>
      </template>
    </ErrorBanner>
    <div v-if="loading" class="flex justify-center py-8">
      <UIcon
        name="i-lucide-loader-circle"
        class="size-5 animate-spin text-muted"
        aria-label="Loading"
      />
    </div>
    <div
      v-else-if="info"
      class="divide-y divide-default rounded-lg border border-default bg-(--bg-elevated)"
      data-testid="obs-card"
    >
      <div class="grid gap-1 px-4 py-3 sm:grid-cols-[10rem_1fr]">
        <span class="text-sm text-muted">Export status</span>
        <UBadge
          class="justify-self-start"
          :color="info.exportEnabled ? 'success' : 'neutral'"
          data-testid="obs-status"
        >
          {{ info.exportEnabled ? "Enabled" : "Disabled" }}
        </UBadge>
      </div>
      <div class="grid gap-1 px-4 py-3 sm:grid-cols-[10rem_1fr]">
        <span class="text-sm text-muted">OTLP endpoint</span>
        <span class="font-mono text-xs break-all" data-testid="obs-endpoint">
          {{ info.otelEndpoint || "— (not configured)" }}
        </span>
      </div>
      <div class="grid gap-1 px-4 py-3 sm:grid-cols-[10rem_1fr]">
        <span class="text-sm text-muted">Source</span>
        <span class="font-mono text-xs break-all">AIKONOS_OTEL_ENDPOINT</span>
      </div>
      <div class="grid gap-1 px-4 py-3 sm:grid-cols-[10rem_1fr]">
        <span class="text-sm text-muted">Apply a change</span>
        <span class="text-sm">Edit the env var and restart the broker</span>
      </div>
      <div class="grid gap-1 px-4 py-3 sm:grid-cols-[10rem_1fr]">
        <span class="text-sm text-muted">PromQL note</span>
        <span class="text-sm">
          The collector scrape overwrites <span class="font-mono text-xs break-all">job</span> →
          <span class="font-mono text-xs break-all">otel-collector</span>; filter broker series by
          <span class="font-mono text-xs break-all">exported_job="{{ info.exportedJob }}"</span>.
        </span>
      </div>
      <p v-if="!info.exportEnabled" class="px-4 py-3 text-xs text-muted">
        No endpoint configured — set
        <span class="font-mono text-xs break-all">AIKONOS_OTEL_ENDPOINT=otel-collector:4317</span> and bring
        up the <span class="font-mono text-xs break-all">obs</span> profile to wire dashboards.
      </p>
    </div>
  </PageShell>
</template>
