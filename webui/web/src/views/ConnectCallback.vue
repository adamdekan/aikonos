<script setup>
import { ref, onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";

import { completeConnectorAuth } from "../api/connectors.js";

const route = useRoute();
const router = useRouter();

const status = ref("pending"); // pending | success | error
const errorMsg = ref("");
const connectorId = ref("");
const back = [{ label: "Back to Connections", to: "/connections", color: "neutral", variant: "outline" }];

onMounted(async () => {
  const code  = route.query.code  ?? "";
  const state = route.query.state ?? "";
  // I-05: the code and state leave the URL (history, tab restore) at once.
  router.replace({ path: route.path });
  try {
    const data = await completeConnectorAuth(code, state);
    connectorId.value = data.connectorId ?? "";
    status.value = "success";
  } catch (e) {
    errorMsg.value = e.message || "OAuth exchange failed";
    status.value = "error";
  }
});
</script>

<template>
  <div class="flex h-svh items-center justify-center p-4">
    <UEmpty
      v-if="status === 'pending'"
      icon="i-lucide-loader-circle"
      title="Completing connection…"
      :ui="{ avatar: 'animate-spin' }"
    />
    <UEmpty
      v-else-if="status === 'success'"
      data-testid="callback-success"
      icon="i-lucide-circle-check"
      title="Connected successfully."
      :actions="back"
    />
    <UEmpty
      v-else
      data-testid="callback-error"
      icon="i-lucide-circle-alert"
      title="Connection failed"
      :description="errorMsg"
      :actions="back"
    />
  </div>
</template>
