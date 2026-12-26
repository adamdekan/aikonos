<script setup>
import { computed } from "vue";
import { useRoute } from "vue-router";
import Sidebar from "./components/Sidebar.vue";
import ErrorBanner from "./components/ui/ErrorBanner.vue";
import { accountBlocked } from "./api/client.js";
import { useUserStore } from "./store/user";

const userStore = useUserStore();
const route = useRoute();

// Defense in depth: the app shell — the Sidebar (Sign out, New chat, nav) and
// every view — renders ONLY once an authenticated OIDC session has populated
// the user store. The router guard already redirects unauthenticated visitors
// to the IdP, but signinRedirect() is async; without this gate the shell would
// paint during the redirect window (or indefinitely if the redirect stalls).
// Public routes (the OIDC callback) render their bare view because they run
// mid-authentication, before the user store is populated.
const authed = computed(() => !!userStore.user);
const isPublic = computed(() => route.meta.public === true);
</script>

<template>
  <UApp :toaster="{ position: 'bottom-right' }">
    <!-- First, so that signing in does not remount the callback view and run the
         code exchange twice. -->
    <router-view v-if="isPublic" />
    <UDashboardGroup v-else-if="authed" class="app-shell" storage="local" storage-key="aikonos" unit="rem">
      <Sidebar />
      <main class="main-pane flex min-h-0 min-w-0 flex-1 flex-col">
        <div v-if="accountBlocked" class="shrink-0 px-4 pt-3" data-testid="account-blocked-banner">
          <ErrorBanner message="Your account is blocked. Contact an admin to restore access." />
        </div>
        <router-view :key="userStore.user" />
      </main>
    </UDashboardGroup>
    <div
      v-else
      class="flex h-svh items-center justify-center gap-2 text-sm text-muted"
      data-testid="auth-splash"
    >
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
      <p>Authenticating…</p>
    </div>
  </UApp>
</template>
