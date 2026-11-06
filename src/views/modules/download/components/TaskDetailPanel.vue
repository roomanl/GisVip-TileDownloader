<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import dayjs from "dayjs";
import {
  CheckCircle2,
  Clock,
  Crosshair,
  Eye,
  FileImage,
  FolderOpen,
  Globe,
  HardDrive,
  Hash,
  Layers,
  MapPin,
  Pause,
  Play,
  RefreshCw,
  Ruler,
  ScrollText,
  Table,
  Tags,
  Trash2,
  XCircle,
  ZoomIn,
} from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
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
import {
  isCompletedTask,
  progressPercent,
  statusText,
  TASK_STATUS_META,
  type DownloadTaskRow,
  type LevelTileDetail,
  type LogEntry,
  type LogLevel,
} from "@/lib/map/download/types";

const props = defineProps<{
  task: DownloadTaskRow | null;
  /** 当前任务的内存日志（由 store 注入，任务无则为空数组） */
  logs?: LogEntry[];
  /** 该任务是否正在扫描已下载瓦片（重启后首次启动耗时较长，UI 需显示 loading 并禁用开始按钮） */
  scanning?: boolean;
  /**
   * 逐级扫描瓦片详情的方法（由 store 注入）：抽屉打开与刷新时调用，每次重新扫描；
   * detail 为 null 表示全量初始化（层级+应有数，已下载置 NaN 占位），否则为单级扫描结果
   */
  scanTileDetails?: (
    id: string,
    onLevel?: (detail: LevelTileDetail | null, initial?: LevelTileDetail[]) => void,
  ) => Promise<LevelTileDetail[]>;
}>();

const emit = defineEmits<{
  start: [id: string];
  pause: [id: string];
  openFolder: [id: string];
  preview: [id: string];
  delete: [id: string];
}>();

/** 已完成任务只展示通用信息 + 完成态操作；进行中任务额外展示下载进度块 */
const done = computed(() => (props.task ? isCompletedTask(props.task) : false));
const percent = computed(() => (props.task ? progressPercent(props.task) : 0));
const stateText = computed(() => (props.task ? statusText(props.task) : ""));
const remaining = computed(() => {
  const t = props.task;
  if (!t) return 0;
  return Math.max(0, t.tileCount - t.successCount - t.failCount);
});

/** 创建时间（详情头部副标题用绝对时间，列表用相对时间） */
const createdText = computed(() =>
  props.task ? dayjs(props.task.createdAt).format("YYYY-MM-DD HH:mm") : "",
);

/** 下载中状态：进度条 & 状态徽章脉冲 */
const isDownloading = computed(() => props.task?.status === "downloading");

/** 通用详情项：扁平字段瓦片网格（不再分组） */
const commonFields = computed(() => {
  const t = props.task;
  if (!t) return [];
  return [
    { label: "地图源", value: t.mapSource, icon: Layers },
    { label: "下载区域", value: t.region, icon: MapPin },
    { label: "下载面积", value: t.area || "—", icon: Ruler },
    { label: "下载层级", value: t.levels, icon: ZoomIn },
    { label: "源坐标系", value: t.projection, icon: Globe },
    { label: "瓦片注记", value: t.annotation, icon: Tags },
    { label: "瓦片格式", value: t.tileFormat.toUpperCase(), icon: FileImage },
    { label: "瓦片数量", value: t.tileCount.toLocaleString(), icon: Hash },
  ];
});

/** 长文本字段：整宽展示（等宽字体） */
const wideFields = computed(() => {
  const t = props.task;
  if (!t) return [];
  return [
    { label: "坐标范围", value: t.extent, icon: Crosshair },
    { label: "下载路径", value: t.outputPath, icon: HardDrive },
  ];
});

/** 进行中任务的瓦片统计三宫格 */
const statTiles = computed(() => {
  const t = props.task;
  if (!t) return [];
  return [
    { label: "总瓦片数", value: t.tileCount.toLocaleString(), icon: Layers, class: "text-foreground" },
    { label: "下载成功", value: t.successCount.toLocaleString(), icon: CheckCircle2, class: "text-emerald-600 dark:text-emerald-400" },
    { label: "失败数", value: t.failCount.toLocaleString(), icon: XCircle, class: t.failCount > 0 ? "text-destructive" : "text-muted-foreground" },
  ];
});

/** 按钮禁用逻辑：
 *  开始下载：downloading/completed 时禁用（重跑失败项由 store.start 内部处理，UI 只关心当前态）
 *  暂停任务：非 downloading 时禁用（未跑或已完成都不能暂停）
 */
const startDisabled = computed(() => {
  const s = props.task?.status;
  return s === "downloading" || s === "completed";
});
const pauseDisabled = computed(() => props.task?.status !== "downloading");

// ===== 下载日志抽屉 =====
/** 抽屉开关（纯 UI 局部态，不影响跨页面的任务数据） */
const logsOpen = ref(false);
/** 日志滚动容器：新日志到达时自动滞到底部 */
const logListRef = ref<HTMLDivElement>();

/** 日志级别→颜色与文本映射 */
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

// 抽屉开启且日志增量时自动滚到底部（nextTick 等 DOM 渲染完成）
watch(
  () => logEntries.value.length,
  async () => {
    if (!logsOpen.value) return;
    await nextTick();
    const el = logListRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  },
);

/** 打开抽屉：开启后立即对齐到底部（需等抽屉动画挂载 DOM） */
async function openLogs() {
  logsOpen.value = true;
  await nextTick();
  const el = logListRef.value;
  if (el) el.scrollTop = el.scrollHeight;
}

// ===== 瓦片详情抽屉 =====
/** 抽屉开关（纯 UI 局部态） */
const tilesOpen = ref(false);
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

/** 打开抽屉：先清空上一次数据并发起扫描（同步回调秒填层级行），再开抽屉，避免切换任务时闪现旧任务内容 */
function openTiles() {
  void refreshTiles();
  tilesOpen.value = true;
}
</script>

<template>
  <div
    class="flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card text-card-foreground"
  >
    <!-- 未选中任务时的空状态 -->
    <div
      v-if="!task"
      class="flex flex-1 flex-col items-center justify-center gap-3 text-muted-foreground"
    >
      <div class="flex size-14 items-center justify-center rounded-full bg-muted">
        <FolderOpen class="size-6 opacity-50" />
      </div>
      <div class="text-center">
        <p class="text-sm font-medium">未选择任务</p>
        <p class="mt-0.5 text-xs">从左侧列表选择一个任务查看详情</p>
      </div>
    </div>

    <template v-else>
      <!-- 标题栏：任务名 + 状态 + 创建时间 -->
      <div class="flex shrink-0 items-start justify-between gap-3 border-b px-5 py-4">
        <div class="min-w-0 space-y-1.5">
          <h2 class="truncate text-base font-semibold leading-tight">{{ task.name }}</h2>
          <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Clock class="size-3.5" />
            <span>创建于 {{ createdText }}</span>
          </div>
        </div>
        <span
          class="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
          :class="TASK_STATUS_META[task.status].badgeClass"
        >
          <span
            class="size-1.5 rounded-full bg-current opacity-70"
            :class="isDownloading && 'animate-pulse'"
          />
          {{ TASK_STATUS_META[task.status].label }}
        </span>
      </div>

      <ScrollArea class="min-h-0 flex-1">
        <div class="flex flex-col gap-6 p-5">
          <!-- 进行中：下载概览（进度 + 统计） -->
          <section v-if="!done" class="space-y-4">
            <div class="space-y-2">
              <div class="flex items-end justify-between">
                <span class="text-sm text-muted-foreground">下载进度</span>
                <span class="text-2xl font-semibold tabular-nums leading-none">
                  {{ percent }}<span class="text-base">%</span>
                </span>
              </div>
              <Progress :model-value="percent" class="h-2.5" />
              <div class="flex items-center justify-between text-xs text-muted-foreground">
                <span>{{ stateText }}</span>
                <span class="tabular-nums">剩余 {{ remaining.toLocaleString() }} 张</span>
              </div>
            </div>
            <div class="grid grid-cols-3 gap-2.5">
              <div
                v-for="tile in statTiles"
                :key="tile.label"
                class="rounded-lg border bg-muted/40 p-3"
              >
                <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <component :is="tile.icon" class="size-3.5" />
                  {{ tile.label }}
                </div>
                <p class="mt-1 text-lg font-semibold tabular-nums" :class="tile.class">
                  {{ tile.value }}
                </p>
              </div>
            </div>
          </section>

          <!-- 已完成：成功横幅 -->
          <section
            v-else
            class="flex items-center gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4"
          >
            <div class="flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 class="size-5" />
            </div>
            <div>
              <p class="text-sm font-semibold text-emerald-700 dark:text-emerald-400">下载完成</p>
              <p class="mt-0.5 text-xs text-muted-foreground">
                共 {{ task.tileCount.toLocaleString() }} 张瓦片，成功 {{ task.successCount.toLocaleString() }} 张
              </p>
            </div>
          </section>

          <!-- 通用详情：扁平字段瓦片网格 -->
          <section>
            <dl class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div
                v-for="field in commonFields"
                :key="field.label"
                class="rounded-lg border bg-muted/40 p-3"
              >
                <dt class="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <component :is="field.icon" class="size-3.5" />
                  {{ field.label }}
                </dt>
                <dd class="mt-1 truncate text-sm font-medium" :title="field.value">
                  {{ field.value }}
                </dd>
              </div>
            </dl>
          </section>

          <!-- 长文本字段：整宽 -->
          <section class="space-y-2.5">
            <div
              v-for="field in wideFields"
              :key="field.label"
              class="rounded-lg border bg-muted/40 p-3"
            >
              <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
                <component :is="field.icon" class="size-3.5" />
                {{ field.label }}
              </div>
              <p class="mt-1 break-all font-mono text-xs leading-relaxed" :title="field.value">
                {{ field.value }}
              </p>
            </div>
          </section>
        </div>
      </ScrollArea>

      <!-- 操作区：固定在底部，按任务状态区分 -->
      <div class="flex shrink-0 items-center gap-2 border-t bg-muted/30 px-5 py-3">
        <!-- 未下载完成 -->
        <template v-if="!done">
          <Button size="sm" :disabled="startDisabled || props.scanning" @click="emit('start', task.id)">
            <Spinner v-if="props.scanning" /><Play v-else />{{ props.scanning ? "扫描中…" : "开始下载" }}
          </Button>
          <Button size="sm" variant="outline" :disabled="pauseDisabled" @click="emit('pause', task.id)">
            <Pause />暂停任务
          </Button>
          <Button size="sm" variant="outline" @click="openLogs">
            <ScrollText />下载日志
          </Button>
          <Button size="sm" variant="outline" @click="openTiles">
            <Table />瓦片详情
          </Button>
          <Button
            size="sm"
            variant="ghost"
            class="ml-auto text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            @click="emit('delete', task.id)"
          >
            <Trash2 />删除任务
          </Button>
        </template>

        <!-- 已完成 -->
        <template v-else>
          <Button size="sm" @click="emit('openFolder', task.id)">
            <FolderOpen />打开所在文件夹
          </Button>
          <Button size="sm" variant="outline" @click="emit('preview', task.id)">
            <Eye />离线预览
          </Button>
          <Button size="sm" variant="outline" @click="openTiles">
            <Table />瓦片详情
          </Button>
          <Button
            size="sm"
            variant="ghost"
            class="ml-auto text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            @click="emit('delete', task.id)"
          >
            <Trash2 />删除任务
          </Button>
        </template>
      </div>

      <!-- 下载日志抽屉：从右侧弹出，展示当次会话的内存日志（不持久化） -->
      <Drawer v-model:open="logsOpen" swipeDirection="right">
        <DrawerContent class="inset-y-0 right-0 flex h-full w-full max-w-xl flex-col border-l">
          <DrawerHeader class="border-b text-left">
            <DrawerTitle class="truncate">下载日志</DrawerTitle>
            <DrawerDescription class="truncate text-xs">
              {{ task.name }}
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

      <!-- 瓦片详情抽屉：从右侧弹出，表格逐级展示应有/已下载瓦片数，末行为汇总 -->
      <Drawer v-model:open="tilesOpen" swipeDirection="right">
        <DrawerContent class="inset-y-0 right-0 flex h-full w-full max-w-xl flex-col border-l">
          <DrawerHeader class="flex flex-row items-center justify-between gap-3 border-b text-left">
            <div class="min-w-0">
              <DrawerTitle class="truncate">瓦片详情</DrawerTitle>
              <DrawerDescription class="truncate text-xs">{{ task.name }}</DrawerDescription>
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
  </div>
</template>
