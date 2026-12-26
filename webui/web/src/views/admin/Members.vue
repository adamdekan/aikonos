<script setup>
import FormField from "../../components/ui/FormField.vue";
import PageShell from "../../components/ui/PageShell.vue";
import { ref, computed, onMounted } from "vue";
import { listMembers, setUserBlocked, revokeUserSessions } from "../../api/admin.js";
import DataTable from "../../components/ui/DataTable.vue";
import Modal from "../../components/ui/Modal.vue";
import { useToast } from "../../components/ui/useToast.js";
import { csvEscape } from "./auditExport.js";

const { push: toast } = useToast();

const members = ref([]);
const forbidden = ref(false);
const loading = ref(false);
const error = ref("");
const filter = ref("");

async function load() {
  loading.value = true;
  error.value = "";
  forbidden.value = false;
  try {
    const data = await listMembers();
    if (data.forbidden) { forbidden.value = true; return; }
    members.value = data.members ?? [];
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

// Case-insensitive substring filter over name/email/subject (matches the
// filter convention used elsewhere in the webui).
const filtered = computed(() => {
  const q = filter.value.trim().toLowerCase();
  if (!q) return members.value;
  return members.value.filter((m) =>
    [m.name, m.email, m.subject].some((v) => (v ?? "").toLowerCase().includes(q)),
  );
});

function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return isNaN(d) ? iso : d.toLocaleString();
}

function exportCsv() {
  const header = ["subject", "email", "name", "role", "origin", "status", "last_seen", "provisioned_at"];
  const lines = [header.join(",")];
  for (const m of filtered.value) {
    lines.push([
      m.subject,
      m.email,
      m.name,
      m.isAdmin ? "admin" : "user",
      m.provisioned ? "provisioned" : "manual",
      m.blocked ? "blocked" : "active",
      m.lastSeen ?? "",
      m.provisionedAt ?? "",
    ].map(csvEscape).join(","));
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "aikonos-members.csv";
  a.click();
  URL.revokeObjectURL(url);
  toast("ok", `Exported ${filtered.value.length} member(s).`);
}

// ── AG-06: block / unblock / revoke all sessions ─────────────────────────────
// One reason dialog serves all three actions; the broker requires a reason and
// audits it with the acting admin.
const ACTIONS = {
  block:   { title: "Block user", verb: "Block", run: (m, r) => setUserBlocked(m.subject, true, r),
             done: "User blocked. Their sessions stop within a minute." },
  unblock: { title: "Unblock user", verb: "Unblock", run: (m, r) => setUserBlocked(m.subject, false, r),
             done: "User unblocked." },
  revoke:  { title: "Revoke all sessions", verb: "Revoke sessions", run: (m, r) => revokeUserSessions(m.subject, r),
             done: "Sessions revoked. The user must sign in again." },
};
const pending = ref(null); // { kind, member }
const reason = ref("");
const actionError = ref("");
const acting = ref(false);

function ask(kind, member) {
  pending.value = { kind, member };
  reason.value = "";
  actionError.value = "";
}

async function confirmAction() {
  const { kind, member } = pending.value;
  if (!reason.value.trim()) { actionError.value = "A reason is required."; return; }
  acting.value = true;
  try {
    await ACTIONS[kind].run(member, reason.value.trim());
    toast("ok", ACTIONS[kind].done);
    pending.value = null;
    await load();
  } catch (e) {
    actionError.value = e.message;
  } finally {
    acting.value = false;
  }
}

const TABLE_COLS = [
  { key: "name", label: "Name" },
  { key: "role", label: "Role", width: "90px" },
  { key: "origin", label: "Origin", width: "120px" },
  { key: "status", label: "Status", width: "110px" },
  { key: "lastSeen", label: "Last seen", width: "180px" },
  { key: "_actions", label: "", width: "220px" },
];
</script>

<template>
  <PageShell title="Members" icon="i-lucide-users">
    <template #actions>
      <UButton
        color="neutral"
        variant="outline"
        icon="i-lucide-download"
        v-if="!forbidden"
        data-testid="export-csv"
        :disabled="loading || filtered.length === 0"
        @click="exportCsv"
      >
        Export CSV
      </UButton>
    </template>
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <p class="max-w-prose text-sm text-muted">
        Everyone who has signed in to this organization. Role and group management live in Access Control;
        this roster is the consolidated directory with sign-in recency and provisioning origin.
      </p>
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        v-if="error"
        data-testid="error-banner"
      >
        <template #description>{{ error }}</template>
      </UAlert>
      <UInput
        v-model="filter"
        class="w-full sm:w-64"
        placeholder="Filter by name, email, or subject…"
        data-testid="member-filter"
      />
      <DataTable
        :columns="TABLE_COLS"
        :rows="filtered"
        :loading="loading"
        empty-text="No members have signed in yet."
        :row-attrs="{ 'data-testid': 'member-row' }"
      >
        <template #name="{ row }">
          <div class="text-sm text-highlighted">{{ row.name || row.email || row.subject }}</div>
          <div class="text-xs text-muted font-mono wrap-break-word">{{ row.email || row.subject }}</div>
        </template>
        <template #role="{ row }">
          <UBadge :color="row.isAdmin ? 'primary' : 'neutral'">
            {{ row.isAdmin ? "admin" : "user" }}
          </UBadge>
        </template>
        <template #origin="{ row }">
          <UBadge :color="row.provisioned ? 'success' : 'neutral'">
            {{ row.provisioned ? "provisioned" : "manual" }}
          </UBadge>
        </template>
        <template #status="{ row }">
          <UBadge
            :color="row.blocked ? 'error' : 'success'"
            :data-testid="`member-status-${row.subject}`"
            :title="
              row.blocked
                ? `Blocked by ${row.blockedBy} on ${fmtDate(row.blockedAt)}: ${row.blockReason}`
                : ''
            "
          >
            {{ row.blocked ? "blocked" : "active" }}
          </UBadge>
          <div
            v-if="row.sessionsRevokedAt"
            class="text-xs text-muted"
            :data-testid="`member-revoked-at-${row.subject}`"
          >
            sessions revoked {{ fmtDate(row.sessionsRevokedAt) }}
          </div>
        </template>
        <template #lastSeen="{ row }">
          <div class="text-muted">{{ fmtDate(row.lastSeen) }}</div>
        </template>
        <template #_actions="{ row }">
          <div class="flex flex-wrap items-center justify-end gap-2">
            <UButton
              color="error"
              variant="soft"
              size="sm"
              v-if="!row.blocked"
              :data-testid="`member-block-${row.subject}`"
              @click="ask('block', row)"
            >
              Block
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              v-else
              :data-testid="`member-unblock-${row.subject}`"
              @click="ask('unblock', row)"
            >
              Unblock
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :data-testid="`member-revoke-sessions-${row.subject}`"
              @click="ask('revoke', row)"
            >
              Revoke sessions
            </UButton>
          </div>
        </template>
      </DataTable>
    </template>
    <Modal
      :open="!!pending"
      :title="pending ? ACTIONS[pending.kind].title : ''"
      @close="pending = null"
    >
      <template v-if="pending">
        <p class="max-w-prose text-sm text-muted">
          {{ pending.member.name || pending.member.email || pending.member.subject }}
        </p>
        <FormField label="Reason (recorded in the audit log)">
          <UTextarea
            v-model="reason"
            class="w-full"
            :rows="3"
            maxlength="500"
            data-testid="revocation-reason"
          />
        </FormField>
        <UAlert
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          v-if="actionError"
          data-testid="revocation-error"
        >
          <template #description>{{ actionError }}</template>
        </UAlert>
      </template>
      <template #footer>
        <UButton
          color="neutral"
          variant="outline"
          data-testid="revocation-cancel"
          @click="pending = null"
        >
          Cancel
        </UButton>
        <UButton
          color="error"
          data-testid="revocation-confirm"
          :disabled="acting || !reason.trim()"
          @click="confirmAction"
        >
          {{ pending ? ACTIONS[pending.kind].verb : "" }}
        </UButton>
      </template>
    </Modal>
  </PageShell>
</template>
