<script setup>
import { ref } from "vue";
import { useRouter } from "vue-router";
import { useUserStore } from "../store/user.js";
import { usePromptStore } from "../store/prompt.js";
import PageShell from "../components/ui/PageShell.vue";

const router = useRouter();
const userStore = useUserStore();
const promptStore = usePromptStore();

const draft = ref("");

const chips = [
  { label: "Write",      icon: "i-lucide-pen-line" },
  { label: "Learn",      icon: "i-lucide-star" },
  { label: "Code",       icon: "i-lucide-code" },
  { label: "Life stuff", icon: "i-lucide-house" },
  { label: "From Drive", icon: "i-lucide-hard-drive" },
];

function submit() {
  const text = draft.value.trim();
  if (!text) return;
  promptStore.set(text);
  router.push("/chat");
}

function pickChip(label) {
  draft.value = label;
  submit();
}
</script>

<template>
  <PageShell title="Home" icon="i-lucide-house">
    <template #body>
      <div
        class="mx-auto flex min-h-full w-full max-w-2xl flex-col items-center justify-center gap-6 px-4 py-10"
      >
        <!-- 8-point asterisk accent mark, in the brand yellow -->
        <div class="text-5xl leading-none text-(--accent)" aria-hidden="true">✳</div>
        <h1 class="home-greeting font-(family-name:--font-serif) text-center text-2xl font-semibold text-highlighted sm:text-3xl">
          Hey there, {{ userStore.displayName }}
        </h1>
        <form class="relative w-full" @submit.prevent="submit">
          <UTextarea
            v-model="draft"
            class="w-full"
            size="xl"
            placeholder="How can I help you today?"
            aria-label="Message"
            :rows="3"
            autoresize
            :maxrows="10"
            :ui="{ base: 'pe-14' }"
            @keydown.enter.exact.prevent="submit"
          />
          <UButton
            type="submit"
            icon="i-lucide-send"
            aria-label="Send"
            class="absolute end-2.5 bottom-2.5"
          />
        </form>
        <div class="flex flex-wrap justify-center gap-2" role="list">
          <span v-for="chip in chips" :key="chip.label" role="listitem">
            <UButton
              class="chip rounded-full"
              color="neutral"
              variant="outline"
              :icon="chip.icon"
              :label="chip.label"
              @click="pickChip(chip.label)"
            />
          </span>
        </div>
      </div>
    </template>
  </PageShell>
</template>
