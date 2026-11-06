<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RefreshCw } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import type { DownloadTaskRow, LevelTileDetail } from "@/lib/map/download/types";

/**
 * 瓦片详情抽屉：从右侧弹出，表格逐级展示应有/已下载瓦片数，末行为汇总。
 * 开关状态由父组件经 v-model:open 控制；扫描方法由 store 经父组件注入，
 * 每次打开或点刷新都重新扫描磁盘，结果逐级回调异步填充（渐进式渲染）。
 */
const open = defineModel<boolean>("open", { required: true });

const props = defineProps<{
  /** 当前任务（为空不渲染抽屉内容） */
  task: DownloadTaskRow | null;
  /**
   * 逐级扫描瓦片详情的方法（由 store 注入）：
   * detail 为 null 表示全量初始化（层级+应有数，已下载置 NaN 占位），否则为单级扫描结果
   */
  scanTileDetails?: (
    id: string,
    onLevel?: (detail: LevelTileDetail | null, initial?: LevelTileDetail[]) => void,
  ) => Promise<LevelTileDetail[]>;
}>();

/** 扫描中：驱动刷新按钮 loading 与未扫完层级的占位显示 */
const tilesLoading = ref(false);
/**
 * 逐级瓦片详情。扫描耗时较长，采用渐进式填充：
 * downloaded 为 NaN 表示该级尚未扫完（展示占位 …），扫完一级由 store 增量回调替换。
 */
const tileDetails = ref<LevelTileDetail[]>([]);

/** 汇总行：直接累加已扫完的层级，不重新计算/扫描 */
const tileSummary = computed(() =>
  tileDetails.value.reduce(
    (acc, d) => ({
      total: acc.total + d.total,
      downloaded: acc.downloaded + (Number.isNaN(d.downloaded) ? 0 : d.downloaded),
      pending: acc.pending + (Number.isNaN(d.downloaded) ? 1 : 0),
    }),
    { total: 0, downloaded: 0, pending: 0 },
  ),
);

/** 格式化已下载数：未扫完显示省略号占位 */
function formatDownloaded(value: number): string {
  return Number.isNaN(value) ? "…" : value.toLocaleString();
}

/** 单层进度百分比；未扫完（NaN）或 total 为 0 时回退 0 避免除零 */
function levelPercent(d: LevelTileDetail): number {
  return d.total > 0 && !Number.isNaN(d.downloaded)
    ? Math.round((d.downloaded / d.total) * 100)
    : 0;
}

/** 重新扫描逐级已下载瓦片数：先清空再扫，扫描结果逐级回调异步填充 */
async function refreshTiles() {
  const t = props.task;
  if (!t || !props.scanTileDetails) return;
  const taskId = t.id;
  tilesLoading.value = true;
  tileDetails.value = [];
  try {
    await props.scanTileDetails(taskId, (detail, initial) => {
      // 扫描期间切换了任务：旧任务的回调作废，避免污染当前任务表格
      if (props.task?.id !== taskId) return;
      // store 每次回调全量新数组快照，整体替换 .value 必定触发响应式；
      // detail 非 null 的增量形式仅作兼容保留，同样重建数组避免就地赋值不追踪
      if (detail === null) tileDetails.value = initial ?? [];
      else {
        tileDetails.value = (initial ?? tileDetails.value.slice()).map(
          (d) => (d.zoom === detail.zoom ? detail : d),
        );
      }
    });
  } finally {
    tilesLoading.value = false;
  }
}

// 打开抽屉即发起扫描：先清空上一次数据（同步回调秒填层级行），避免切换任务时闪现旧任务内容
watch(open, (value) => {
  if (value) void refreshTiles();
});
</script>

<template>
  <Drawer v-model:open="open" swipeDirection="right">
    <DrawerContent class="inset-y-0 right-0 flex h-full w-full max-w-xl flex-col border-l">
      <DrawerHeader class="flex flex-row items-center justify-between gap-3 border-b text-left">
        <div class="min-w-0">
          <DrawerTitle class="truncate">瓦片详情</DrawerTitle>
          <DrawerDescription class="truncate text-xs">{{ task?.name }}</DrawerDescription>
        </div>
        <Button
          size="sm"
          variant="outline"
          :disabled="tilesLoading"
          @click="refreshTiles"
        >
          <Spinner v-if="tilesLoading" /><RefreshCw v-else />刷新
        </Button>
      </DrawerHeader>

      <!-- 表格主体 -->
      <div class="min-h-0 flex-1 overflow-auto px-4 py-3">
        <p
          v-if="tileDetails.length === 0"
          class="flex h-full items-center justify-center text-sm text-muted-foreground"
        >
          {{ tilesLoading ? "正在扫描层级…" : "暂无层级数据" }}
        </p>
        <table v-else class="w-full border-collapse text-sm">
          <thead class="sticky top-0 bg-card">
            <tr class="border-b text-center text-muted-foreground">
              <th class="py-2 px-2 font-medium">层级</th>
              <th class="py-2 px-2 font-medium">瓦片数</th>
              <th class="py-2 px-2 font-medium">已下载</th>
              <th class="py-2 px-2 font-medium">进度</th>
            </tr>
          </thead>
          <tbody class="text-center">
            <tr
              v-for="d in tileDetails"
              :key="d.zoom"
              class="border-b last:border-0"
            >
              <td class="py-2 px-2">第 {{ d.zoom }} 级</td>
              <td class="py-2 px-2 tabular-nums">{{ d.total.toLocaleString() }}</td>
              <td class="py-2 px-2 tabular-nums" :class="Number.isNaN(d.downloaded) && 'text-muted-foreground'">
                {{ formatDownloaded(d.downloaded) }}
              </td>
              <td class="py-2 px-2 tabular-nums text-muted-foreground">
                {{ Number.isNaN(d.downloaded) ? "…" : `${levelPercent(d)}%` }}
              </td>
            </tr>
            <!-- 汇总行：直接累加已扫完的层级 -->
            <tr class="font-semibold">
              <td class="py-2 px-2">合计</td>
              <td class="py-2 px-2 tabular-nums">{{ tileSummary.total.toLocaleString() }}</td>
              <td class="py-2 px-2 tabular-nums">{{ tileSummary.downloaded.toLocaleString() }}</td>
              <td class="py-2 px-2 tabular-nums text-muted-foreground">
                {{ tileSummary.pending > 0 ? `…（${tileSummary.pending} 级扫描中）` : tileSummary.total > 0 ? `${Math.round((tileSummary.downloaded / tileSummary.total) * 100)}%` : "0%" }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <DrawerFooter class="border-t">
        <DrawerClose as-child>
          <Button variant="outline" class="w-full">关闭</Button>
        </DrawerClose>
      </DrawerFooter>
    </DrawerContent>
  </Drawer>
</template>
