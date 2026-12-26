<script setup>
// Sidebar-gear settings modal: Account (read-only identity + sign out),
// Appearance (theme mode), Chat (persistence prefs — frontend-only Pinia +
// localStorage, CP4; plus the broker-side default agent, AG-01), Memory.
import SelectField from "./ui/SelectField.vue";
import { ref, watch } from "vue";
import Modal from "./ui/Modal.vue";
import FormField from "./ui/FormField.vue";
import TabNav from "./ui/TabNav.vue";
import MemorySettings from "./MemorySettings.vue";
import FormSection from "../views/admin/FormSection.vue";
import { useUserStore } from "../store/user.js";
import { useThemeStore } from "../store/theme.js";
import { usePrefsStore, MAX_CHAT_INSTRUCTIONS_CHARS } from "../store/prefs.js";
import { logout } from "../auth/oidc.js";
import { stopRuns } from "../api/chatRuns.js";
import { listMyAgents, getDefaultAgent, setDefaultAgent } from "../api/agents.js";
import { useToast } from "./ui/useToast.js";

defineProps({
  open: { type: Boolean, required: true },
});

const emit = defineEmits(["close"]);

const CATEGORIES = [
  { key: "account", label: "Account", icon: "i-lucide-user" },
  { key: "appearance", label: "Appearance", icon: "i-lucide-palette" },
  { key: "chat", label: "Chat", icon: "i-lucide-message-square" },
  { key: "memory", label: "Memory", icon: "i-lucide-brain" },
];

const THEMES = [
  { label: "Dark", value: "dark" },
  { label: "Light", value: "light" },
  { label: "System", value: "system" },
];
const activeCategory = ref("account");

const userStore = useUserStore();
const themeStore = useThemeStore();
const prefsStore = usePrefsStore();

// AG-01: the agent chats and schedules run as when none is picked. Only agents
// the user can_use are offered ("" = the organisation's default agent); the
// broker re-checks can_use on save and on every run.
const { push: toast } = useToast();
const myAgents = ref([]);
const defaultAgentId = ref("");
const defaultAgentLoaded = ref(false);

async function loadDefaultAgent() {
  try {
    const [list, current] = await Promise.all([listMyAgents(), getDefaultAgent()]);
    myAgents.value = list.forbidden ? [] : (list.agents ?? []);
    defaultAgentId.value = current.forbidden ? "" : (current.agentId ?? "");
    defaultAgentLoaded.value = true;
  } catch (e) {
    toast("error", e.message);
  }
}

async function changeDefaultAgent(id) {
  const prev = defaultAgentId.value;
  defaultAgentId.value = id;
  try {
    const res = await setDefaultAgent(id);
    if (res.forbidden) {
      defaultAgentId.value = prev;
      toast("error", res.error || "You may not use that agent.");
      return;
    }
    defaultAgentId.value = res.agentId ?? "";
    toast("ok", "Default agent saved");
  } catch (e) {
    defaultAgentId.value = prev;
    toast("error", e.message);
  }
}

watch(activeCategory, (cat) => {
  if (cat === "chat" && !defaultAgentLoaded.value) loadDefaultAgent();
});

async function handleSignOut() {
  userStore.clear();
  // Answers no longer end with the page, so sign-out ends them. An unreachable
  // gateway must not hold up the sign-out itself.
  await Promise.race([stopRuns().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
  await logout();
}
</script>

<template>
  <Modal :open="open" size="wide" title="Settings" @close="emit('close')">
    <div class="-mx-4 -mt-4 flex min-h-96 flex-col sm:-mx-6 sm:-mt-6 lg:flex-row">
      <TabNav
        v-model="activeCategory"
        vertical
        class="lg:w-44"
        label="Settings categories"
        testid-prefix="settings-cat-"
        :items="CATEGORIES"
      />
      <div class="min-w-0 flex-1 p-4 sm:px-6">
        <FormSection v-if="activeCategory === 'account'" title="Account">
          <FormField label="Display name">
            <span class="text-sm" data-testid="account-display-name">{{
              userStore.displayName || userStore.user
            }}</span>
          </FormField>
          <FormField label="Email">
            <span class="text-sm" data-testid="account-email">{{ userStore.user }}</span>
          </FormField>
          <FormField label="Debug broker">
            <USwitch
              label="Show broker governance details in chat"
              data-testid="debug-broker-toggle"
              :model-value="prefsStore.debugBroker"
              aria-label="Show broker governance tool chips in chat"
              @update:model-value="prefsStore.setDebugBroker($event)"
            />
          </FormField>
        </FormSection>
        <FormSection v-else-if="activeCategory === 'appearance'" title="Appearance">
          <FormField group label="Theme">
            <URadioGroup
              :model-value="themeStore.mode"
              :items="THEMES"
              aria-label="Theme"
              @update:model-value="themeStore.setMode($event)"
            >
              <template #label="{ item }">
                <span :data-testid="`theme-radio-${item.value}`">{{ item.label }}</span>
              </template>
            </URadioGroup>
          </FormField>
        </FormSection>
        <FormSection v-else-if="activeCategory === 'chat'" title="Chat">
          <FormField label="Default agent">
            <SelectField
              data-testid="default-agent-select"
              :model-value="defaultAgentId"
              :disabled="!defaultAgentLoaded"
              @update:model-value="changeDefaultAgent($event)"
              :items="[
                { label: 'Organisation default', value: '' },
                ...myAgents.map((a) => ({ label: a.name, value: a.id })),
              ]"
              class="w-full sm:w-56"
            />
            <div class="text-xs text-muted">Chats and schedules run as this agent when you pick none.</div>
          </FormField>
          <FormField label="History">
            <USwitch
              label="Persist chat history on this device"
              data-testid="chat-persist-checkbox"
              :model-value="prefsStore.chatPersistEnabled"
              aria-label="Persist chat history on this device"
              @update:model-value="prefsStore.setChatPersistEnabled($event)"
            />
          </FormField>
          <FormField label="Turns to keep">
            <UInput
              type="number"
              min="5"
              max="200"
              data-testid="chat-persist-turns"
              :model-value="prefsStore.chatPersistTurns"
              class="w-28"
              :disabled="!prefsStore.chatPersistEnabled"
              @change="prefsStore.setChatPersistTurns($event.target.value)"
            />
          </FormField>
          <FormField label="Agent instructions">
            <UTextarea
              class="w-full"
              :rows="6"
              :maxlength="MAX_CHAT_INSTRUCTIONS_CHARS"
              placeholder="How should your agents behave? e.g. answer in German, keep replies short, always cite file paths…"
              data-testid="chat-instructions"
              :model-value="prefsStore.chatInstructions"
              @update:model-value="prefsStore.setChatInstructions($event)"
            />
            <div class="text-xs text-dimmed" data-testid="chat-instructions-counter">
              {{ prefsStore.chatInstructions.length }} / {{ MAX_CHAT_INSTRUCTIONS_CHARS }}
            </div>
            <div class="text-xs text-muted">
              Applied to every new chat on this device. Running chats keep the instructions they started with.
            </div>
          </FormField>
        </FormSection>
        <!-- Explicit, not a v-else: a 5th category must render its own pane, never
             fall through to Memory (which then loads bundles nobody asked for). -->
        <FormSection v-else-if="activeCategory === 'memory'" title="Memory">
          <MemorySettings />
        </FormSection>
      </div>
    </div>
    <template #footer>
      <UButton
        color="error"
        variant="soft"
        icon="i-lucide-log-out"
        class="me-auto"
        data-testid="settings-signout-btn"
        @click="handleSignOut"
      >
        Sign out
      </UButton>
      <UButton color="neutral" variant="ghost" data-testid="settings-close-btn" @click="emit('close')">
        Close
      </UButton>
    </template>
  </Modal>
</template>
