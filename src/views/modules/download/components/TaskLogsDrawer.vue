<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import dayjs from "dayjs";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import type { LogEntry, LogLevel } from "@/lib/map/download/types";

/**
 * 下载日志抽屉：从右侧弹出，展示当次会话的内存日志（不持久化）。
 * 开关状态由父组件经 v-model:open 控制；日志数组由 store 经父组件注入。
 */
const open = defineModel<boolean>("open", { required: true });

const props = defineProps<{
  /** 任务名称（抽屉副标题） */
  taskName: string;
  /** 当前任务的内存日志 */
  logs?: LogEntry[];
}>();

/** 日志滚动容器：新日志到达时自动吸底 */
const logListRef = ref<HTMLDivElement>();

/** 日志级别→颜色映射 */
const LOG_LEVEL_CLASS: Record<LogLevel, string> = {
  info: "text-foreground",
  warn: "text-amber-600 dark:text-amber-400",
  error: "text-destructive",
};

/** 当前日志数组（未传时回退空数组） */
const logEntries = computed(() => props.logs ?? []);

/** 日志时间戳格式化（HH:mm:ss） */
function formatLogTime(time: number): string {
  return dayjs(time).format("HH:mm:ss");
}

/** 滚动到底部（nextTick 等 DOM 渲染完成） */
async function scrollToBottom() {
  await nextTick();
  const el = logListRef.value;
  if (el) el.scrollTop = el.scrollHeight;
}

// 抽屉开启且日志增量时自动滚到底部
watch(
  () => logEntries.value.length,
  () => {
    if (open.value) void scrollToBottom();
  },
);

// 开启后立即对齐到底部（需等抽屉动画挂载 DOM）
watch(open, (value) => {
  if (value) void scrollToBottom();
});
</script>

<template>
  <Drawer v-model:open="open" swipeDirection="right">
    <DrawerContent class="inset-y-0 right-0 flex h-full w-full max-w-xl flex-col border-l">
      <DrawerHeader class="border-b text-left">
        <DrawerTitle class="truncate">下载日志</DrawerTitle>
        <DrawerDescription class="truncate text-xs">
          {{ taskName }}
        </DrawerDescription>
      </DrawerHeader>

      <!-- 日志主体：等宽字体、自动吸底滚动 -->
      <div
        ref="logListRef"
        class="min-h-0 flex-1 overflow-auto bg-muted/30 px-4 py-3"
      >
        <p
          v-if="logEntries.length === 0"
          class="flex h-full items-center justify-center text-sm text-muted-foreground"
        >
          暂无日志，任务开始后实时输出
        </p>
        <ol v-else class="space-y-1 font-mono text-xs leading-relaxed">
          <li
            v-for="(entry, i) in logEntries"
            :key="i"
            class="flex gap-2"
            :class="LOG_LEVEL_CLASS[entry.level]"
          >
            <span class="shrink-0 tabular-nums text-muted-foreground">
              {{ formatLogTime(entry.time) }}
            </span>
            <span class="break-all">{{ entry.message }}</span>
          </li>
        </ol>
      </div>

      <DrawerFooter class="border-t">
        <DrawerClose as-child>
          <Button variant="outline" class="w-full">关闭</Button>
        </DrawerClose>
      </DrawerFooter>
    </DrawerContent>
  </Drawer>
</template>
