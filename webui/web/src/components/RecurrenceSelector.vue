<script setup>
import SelectField from "./ui/SelectField.vue";
import { ref, computed, watch } from "vue";
import { buildCron, parseCron, describeCron } from "../lib/cron.js";

const props = defineProps({
  modelValue: { type: String, default: "" },
});

const emit = defineEmits(["update:modelValue"]);

const MINUTE_INTERVALS = [1, 5, 10, 15, 30];
const HOUR_INTERVALS = [1, 2, 3, 4, 6, 12];
const WEEKDAY_PRESET = [1, 2, 3, 4, 5];
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const advanced = ref(false);
const rawCron = ref(props.modelValue);

const freq = ref("daily");
const interval = ref(1);
const hour = ref(9);
const minute = ref(0);
const weekdays = ref([1, 2, 3, 4, 5]);
const dom = ref(1);

// Seed guided controls from the incoming cron string. If it can't be parsed
// and isn't empty, start in Advanced mode so nothing silently changes what
// the user (or a previous session) already set.
function seedFromCron(expr) {
  const r = parseCron(expr);
  if (!r) {
    if (expr) {
      advanced.value = true;
      rawCron.value = expr;
    }
    return;
  }
  freq.value = r.freq;
  if (r.interval !== undefined) interval.value = r.interval;
  if (r.hour !== undefined) hour.value = r.hour;
  if (r.minute !== undefined) minute.value = r.minute;
  if (r.weekdays !== undefined) weekdays.value = r.weekdays;
  if (r.dom !== undefined) dom.value = r.dom;
}

seedFromCron(props.modelValue);

const timeValue = computed({
  get: () => `${String(hour.value).padStart(2, "0")}:${String(minute.value).padStart(2, "0")}`,
  set: (v) => {
    const [h, m] = v.split(":").map(Number);
    hour.value = h;
    minute.value = m;
  },
});

function currentRecurrence() {
  return {
    freq: freq.value,
    interval: interval.value,
    hour: hour.value,
    minute: minute.value,
    weekdays: weekdays.value,
    dom: dom.value,
  };
}

const guidedCron = computed(() => buildCron(currentRecurrence()));

const currentCron = computed(() => (advanced.value ? rawCron.value : guidedCron.value));

watch(currentCron, (v) => emit("update:modelValue", v));

// Emit immediately once on mount so a submit-without-touching-anything still
// carries the guided default (e.g. daily 09:00) rather than the raw prop.
emit("update:modelValue", currentCron.value);

// Re-seed when the prop changes to a value we did NOT just emit ourselves —
// e.g. the parent resets modelValue after submit without remounting this
// instance. Guard against the v-model echo (parent reflecting our own emit
// straight back) so this never re-triggers on our own updates.
watch(
  () => props.modelValue,
  (v) => {
    if (v !== currentCron.value) seedFromCron(v);
  },
);

function toggleWeekday(n) {
  const idx = weekdays.value.indexOf(n);
  if (idx === -1) {
    weekdays.value = [...weekdays.value, n].sort((a, b) => a - b);
  } else {
    weekdays.value = weekdays.value.filter((d) => d !== n);
  }
}

function setWeekdayPreset() {
  weekdays.value = [...WEEKDAY_PRESET];
}

function toggleAdvanced() {
  if (!advanced.value) {
    // Entering advanced: show the current guided cron as the raw starting point.
    rawCron.value = guidedCron.value;
    advanced.value = true;
  } else {
    // Returning to guided: re-derive controls from whatever was typed.
    advanced.value = false;
    seedFromCron(rawCron.value);
  }
}

const description = computed(() => describeCron(currentCron.value));
</script>

<template>
  <div class="flex w-full flex-col gap-2">
    <template v-if="!advanced">
      <div class="flex flex-wrap items-center gap-2">
        <SelectField
          v-model="freq"
          data-testid="recurrence-freq"
          aria-label="Repeats"
          :items="[
            { label: 'Every N minutes', value: 'minutes' },
            { label: 'Hourly', value: 'hourly' },
            { label: 'Daily', value: 'daily' },
            { label: 'Weekly', value: 'weekly' },
            { label: 'Monthly', value: 'monthly' },
          ]"
          class="w-full sm:w-56"
        />
        <SelectField
          v-if="freq === 'minutes'"
          v-model="interval"
          data-testid="cron-interval"
          aria-label="Interval"
          :items="MINUTE_INTERVALS.map((n) => ({ label: `Every ${n} min`, value: n }))"
          class="w-full sm:w-56"
        />
        <template v-if="freq === 'hourly'">
          <SelectField
            v-model="interval"
            data-testid="cron-interval"
            aria-label="Interval"
            :items="HOUR_INTERVALS.map((n) => ({ label: `Every ${n}h`, value: n }))"
            class="w-full sm:w-56"
          />
          <UInput
            v-model.number="minute"
            class="w-28"
            type="number"
            min="0"
            max="59"
            aria-label="Minute"
          />
        </template>
        <UInput
          v-if="freq === 'daily' || freq === 'weekly' || freq === 'monthly'"
          v-model="timeValue"
          class="w-28"
          type="time"
          aria-label="Time"
          data-testid="cron-time"
        />
        <UInput
          v-if="freq === 'monthly'"
          v-model.number="dom"
          class="w-28"
          type="number"
          min="1"
          max="31"
          aria-label="Day of month"
          data-testid="cron-dom"
        />
      </div>
      <div v-if="freq === 'weekly'" class="flex flex-wrap items-center gap-1.5">
        <UButton
          v-for="(label, n) in DAY_LABELS"
          :key="n"
          size="sm"
          :color="weekdays.includes(n) ? 'primary' : 'neutral'"
          :variant="weekdays.includes(n) ? 'solid' : 'outline'"
          :aria-pressed="weekdays.includes(n)"
          :data-testid="`weekday-${n}`"
          :label="label"
          @click="toggleWeekday(n)"
        />
        <UButton size="sm" color="neutral" variant="ghost" label="Weekdays" @click="setWeekdayPreset" />
      </div>
    </template>
    <template v-else>
      <UInput
        v-model="rawCron"
        class="w-full"
        aria-label="Cron expression"
        placeholder="Cron expression (e.g. 0 9 * * *)"
        data-testid="new-cron"
      />
    </template>
    <div class="flex items-center justify-between gap-2">
      <span class="text-sm text-muted" data-testid="cron-description">{{ description }}</span>
      <UButton
        size="xs"
        variant="link"
        data-testid="cron-advanced-toggle"
        :label="advanced ? 'Guided' : 'Advanced'"
        @click="toggleAdvanced"
      />
    </div>
  </div>
</template>
