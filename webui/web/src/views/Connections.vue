<script setup>
import PageShell from "../components/ui/PageShell.vue";
import { ref, computed, onMounted } from "vue";
import ErrorBanner from "../components/ui/ErrorBanner.vue";
import { listConnectors, listConnectorProviders, beginConnectorAuth, revokeConnector } from "../api/connectors.js";

const connectors = ref([]);
// Providers the deployment has OAuth credentials for; fetched from the broker so
// unconfigured providers are never offered. Empty → the "Add connection" section
// is hidden entirely.
const providers = ref([]);
const error = ref("");
const busy = ref(false);

function providerLabel(c) {
  // Proto enum: 1 = GOOGLE_DRIVE, 2 = ONEDRIVE; anything else (an MCP server
  // whose connection was since removed) carries its own display name.
  if (c.provider === 1) return "Google Drive";
  if (c.provider === 2) return "OneDrive";
  return c.displayName || String(c.provider);
}

// AG-09: oauth MCP connections are offered as providers keyed "mcp:<id>"; each
// gets its own row with the user's connected state.
const mcpServers = computed(() => providers.value.filter((p) => p.key.startsWith("mcp:")));
const driveProviders = computed(() => providers.value.filter((p) => !p.key.startsWith("mcp:")));
const accounts = computed(() => {
  const mcpIds = new Set(mcpServers.value.map((p) => p.connectorId));
  return connectors.value.filter((c) => !mcpIds.has(c.connectorId));
});
function mcpConnector(p) {
  return connectors.value.find((c) => c.connectorId === p.connectorId);
}
function mcpId(p) {
  return p.key.slice("mcp:".length);
}

function statusColor(status) {
  // Broker writes 'connected' (healthy) and 'reconnect_needed' (F13); older
  // 'active' kept for back-compat.
  if (status === "connected" || status === "active") return "success";
  if (status === "reconnect_needed") return "warning";
  return "neutral";
}

async function load() {
  error.value = "";
  try {
    const [conn, provs] = await Promise.all([listConnectors(), listConnectorProviders()]);
    connectors.value = conn.connectors ?? [];
    providers.value = provs.providers ?? [];
  } catch (e) {
    error.value = e.message || "Failed to load connectors";
  }
}

async function connect(providerKey) {
  error.value = "";
  try {
    const data = await beginConnectorAuth(providerKey);
    window.location.assign(data.authorizeUrl);
  } catch (e) {
    error.value = e.message || "Failed to start OAuth";
  }
}

async function revoke(id) {
  error.value = "";
  try {
    await revokeConnector(id);
    await load();
  } catch (e) {
    error.value = e.message || "Failed to revoke connector";
  }
}

onMounted(load);
</script>

<template>
  <PageShell title="Connections" icon="i-lucide-link">
    <ErrorBanner v-if="error" :message="error" />
    <section class="flex flex-col gap-3">
      <h3 class="text-sm font-semibold text-highlighted">Connected accounts</h3>
      <UEmpty
        v-if="accounts.length === 0 && !error"
        icon="i-lucide-link"
        description="No connected accounts."
      />
      <ul class="flex flex-col gap-2">
        <li
          v-for="c in accounts"
          :key="c.connectorId"
          class="flex flex-wrap items-center gap-3 px-4 py-3 rounded-lg border border-default bg-(--bg-elevated)"
          data-testid="connector-row"
        >
          <UIcon name="i-lucide-hard-drive" class="size-4 text-muted" />
          <span class="min-w-0 flex-1 text-sm font-medium">{{ providerLabel(c) }}</span>
          <UBadge :color="statusColor(c.status)">
            {{ c.status }}
          </UBadge>
          <UBadge v-if="c.managed" data-testid="managed-badge">Managed by your organization</UBadge>
          <UButton
            color="error"
            variant="soft"
            size="sm"
            icon="i-lucide-trash-2"
            v-else
            :data-testid="`revoke-${c.connectorId}`"
            @click="revoke(c.connectorId)"
          >
            Revoke
          </UButton>
        </li>
      </ul>
    </section>
    <section v-if="mcpServers.length > 0" class="flex flex-col gap-3" data-testid="mcp-servers">
      <h3 class="text-sm font-semibold text-highlighted">MCP servers</h3>
      <p class="text-xs text-muted">
        Agents call these servers as you. Connect your own account on each one you use.
      </p>
      <ul class="flex flex-col gap-2">
        <li
          v-for="p in mcpServers"
          :key="p.key"
          class="flex flex-wrap items-center gap-3 px-4 py-3 rounded-lg border border-default bg-(--bg-elevated)"
          :data-testid="`mcp-row-${mcpId(p)}`"
        >
          <UIcon name="i-lucide-server" class="size-4 text-muted" />
          <span class="min-w-0 flex-1 text-sm font-medium">{{ p.displayName }}</span>
          <UBadge :color="statusColor(mcpConnector(p)?.status)" :data-testid="`mcp-status-${mcpId(p)}`">
            {{ mcpConnector(p)?.status ?? "not connected" }}
          </UBadge>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            v-if="mcpConnector(p)?.status !== 'connected'"
            :data-testid="`mcp-connect-${mcpId(p)}`"
            @click="connect(p.key)"
          >
            {{ mcpConnector(p) ? "Reconnect" : "Connect" }}
          </UButton>
          <UButton
            color="error"
            variant="soft"
            size="sm"
            v-if="mcpConnector(p)"
            :data-testid="`mcp-disconnect-${mcpId(p)}`"
            @click="revoke(p.connectorId)"
          >
            Disconnect
          </UButton>
        </li>
      </ul>
    </section>
    <section v-if="driveProviders.length > 0" class="flex flex-col gap-3">
      <h3 class="text-sm font-semibold text-highlighted">Add connection</h3>
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          color="neutral"
          variant="outline"
          icon="i-lucide-hard-drive"
          v-for="p in driveProviders"
          :key="p.key"
          :data-testid="`connect-${p.key}`"
          @click="connect(p.key)"
        >
          Connect {{ p.displayName }}
        </UButton>
      </div>
    </section>
  </PageShell>
</template>
