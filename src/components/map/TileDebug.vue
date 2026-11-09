<script setup lang="ts">
import { Grid3x3 } from "lucide-vue-next";
import { cn } from "@/lib/utils";

/**
 * 瓦片调试开关：悬浮在地图左上角的单按钮组件，纯受控（props.active + emit toggle），
 * 本组件不持有地图引用。开启后由父级调 OlMap.addDebugLayer 叠加 OL TileDebug 图层，
 * 在每块瓦片上绘制 z/x/y 与层级，用于核对瓦片网格归属（如低层级瓦片是否仍被渲染）。
 */
const props = withDefaults(
  defineProps<{
    /** 调试图层是否开启 */
    active?: boolean;
  }>(),
  { active: false },
);

const emit = defineEmits<{
  (e: "toggle"): void;
}>();
</script>

<template>
  <button
    type="button"
    :class="
      cn(
        'flex size-9 items-center justify-center rounded-lg border bg-card/95 text-muted-foreground shadow-sm backdrop-blur-sm transition-colors hover:bg-muted hover:text-foreground',
        props.active && 'border-primary/50 bg-primary/10 text-primary',
      )
    "
    :title="props.active ? '关闭瓦片调试（显示瓦片 z/x/y 编号）' : '开启瓦片调试（显示瓦片 z/x/y 编号）'"
    :aria-pressed="props.active"
    @click="emit('toggle')"
  >
    <Grid3x3 class="size-4" />
  </button>
</template>
