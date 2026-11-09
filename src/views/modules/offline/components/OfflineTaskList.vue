<script setup lang="ts">
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import "dayjs/locale/zh-cn";
import { Layers, MapPinned } from "lucide-vue-next";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { DownloadTaskRow } from "@/lib/map/download/types";

dayjs.extend(relativeTime);

/**
 * 离线地图页左栏：下载成功（completed）的任务列表，纯展示组件。
 * 列表数据与选中项由上层从 useDownloadStore 取（previewTaskId 为选中源），
 * 点击项仅向上 emit，具体加载由右侧地图面板监听选中变化完成。
 */
const props = defineProps<{
  tasks: DownloadTaskRow[];
  selectedId: string | null;
}>();

const emit = defineEmits<{
  select: [id: string];
}>();

/** dayjs 相对时间（中文） */
function fromNow(ts: number): string {
  return dayjs(ts).locale("zh-cn").fromNow();
}
</script>

<template>
  <div
    class="flex h-full min-h-0 w-[320px] shrink-0 flex-col overflow-hidden rounded-lg border bg-card text-card-foreground"
  >
    <!-- 顶部标题栏 -->
    <div class="flex h-11 shrink-0 items-center gap-2 border-b bg-muted/50 px-3">
      <MapPinned class="size-4 shrink-0 text-muted-foreground" />
      <span class="text-sm font-medium text-foreground">下载成功</span>
      <span class="ml-auto text-xs tabular-nums text-muted-foreground">{{ props.tasks.length }}</span>
    </div>

    <ScrollArea class="min-h-0 flex-1">
      <div class="flex flex-col gap-1 p-2">
        <button
          v-for="task in props.tasks"
          :key="task.id"
          :class="cn(
            'flex w-full cursor-pointer flex-col gap-1.5 rounded-md border p-3 text-left text-sm transition-colors hover:bg-accent',
            props.selectedId === task.id && 'border-primary/50 bg-accent',
          )"
          @click="emit('select', task.id)"
        >
          <span class="truncate font-medium leading-tight">{{ task.name }}</span>
          <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span class="inline-flex items-center gap-1 truncate">
              <Layers class="size-3.5 shrink-0" />
              {{ task.levels }} 级 · {{ task.mapSource }}
            </span>
            <span class="shrink-0">{{ fromNow(task.createdAt) }}</span>
          </div>
        </button>

        <!-- 空状态 -->
        <div v-if="!props.tasks.length" class="flex flex-col items-center gap-1 py-10 text-muted-foreground">
          <span class="text-sm">暂无下载成功的任务</span>
          <span class="text-xs">完成下载后可在此离线预览</span>
        </div>
      </div>
    </ScrollArea>
  </div>
</template>
