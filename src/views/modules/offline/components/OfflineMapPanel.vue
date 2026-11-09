<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { MapPinned } from "lucide-vue-next";
import { toast } from "vue-sonner";
import "ol/ol.css";
import OlMap, { MAX_ZOOM, MIN_ZOOM } from "@/lib/map/OlMap";
import { MapZoomSlider, MapCoordinate, TileDebug } from "@/components/map";
import { isTauri } from "@/lib/env";
import { useDownloadStore } from "@/stores/download";

/**
 * 离线地图页右栏：以本地已下载瓦片为数据源的地图展示区。
 * 与地图下载页画布不同，这里只保留坐标展示、比例尺、放大缩小与层级滑块，
 * 不含悬浮工具栏/经纬网格/总览图；瓦片由 OlMap.loadOfflineBaseMap 经 setTileLoadFunction 读盘。
 * 选中的离线任务来自 useDownloadStore.previewTaskId，变化即重新加载底图并聚焦下载范围。
 */
const download = useDownloadStore();

const containerRef = ref<HTMLDivElement>();
const olMap = shallowRef<OlMap | null>(null);

/** 当前层级：滑块与视图双向同步的单一数据源（视图层级取整后写入） */
const zoomLevel = ref(MIN_ZOOM);
/** 视图层级回写中标记：区分变化来自视图自身还是用户拖滑块，避免回灌打断定位动画 */
let viewSyncingZoom = false;
/** 鼠标经纬度(WGS84)：坐标展示组件数据源，由地图鼠标事件回填 */
const coordinate = ref<[number, number] | null>(null);
const coordMode = ref<"move" | "click">("move");
/** 比例尺容器：把 OL ScaleLine 控件渲染到坐标组件右侧 */
const scaleLineRef = ref<HTMLDivElement>();
/** 瓦片调试图层开关：开启后叠加 OL TileDebug，在每块瓦片上绘制 z/x/y 便于排查网格归属 */
const debugActive = ref(false);
let resizeObserver: ResizeObserver | null = null;

/** 当前选中的离线任务（previewTaskId → 任务行），无则 null */
const selectedRow = computed(
  () => download.tasks.find((t) => t.id === download.previewTaskId) ?? null,
);

/** 解析层级串（"5-10"）为下载层级区间，单级（"8-8"）也可解析；非法时返回 null */
function parseLevelRange(levels: string): { min: number; max: number } | null {
  const parts = levels.split("-").map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
  return { min: parts[0], max: parts[parts.length - 1] };
}

/** 当前任务的层级区间：滑块与视图可缩放区间共用，无任务/无法解析时取全局上下限 */
const zoomRange = computed(() =>
  parseLevelRange(selectedRow.value?.levels ?? "") ?? { min: MIN_ZOOM, max: MAX_ZOOM },
);

/**
 * 加载选中任务的本地瓦片并聚焦下载范围。
 * 可缩放区间收窄到下载层级（如 5-10 级只能在 5~10 之间缩放）：区间外本地无瓦片，
 * 缩出去是空白、放大进来会残留父级瓦片。
 * 初始层级 = 最大下载级数 - 1（如下载 5-10 级则默认展示 9 级）：
 * 满分辨率且周边层级有瓦片可垫；单级下载时被区间夹取到本级，无层级信息时回退适配范围。
 */
function loadSelected() {
  const instance = olMap.value;
  const row = selectedRow.value;
  if (!instance || !row) return;
  instance.loadOfflineBaseMap({
    basePath: row.outputPath,
    tileFormat: row.tileFormat,
    layerType: row.layerType,
  });
  const range = parseLevelRange(row.levels);
  instance.setZoomLimits(range?.min ?? MIN_ZOOM, range?.max ?? MAX_ZOOM);
  const extent = row.extent.split(",").map(Number);
  instance.focusRegion(extent, range ? range.max - 1 : undefined);
  if (!isTauri) toast.warning("浏览器预览环境无法读取本地瓦片，请在桌面端使用离线预览");
}

/** 坐标模式切换：实时跟随鼠标 / 仅点击获取 */
function onToggleCoordMode() {
  coordMode.value = coordMode.value === "move" ? "click" : "move";
}

/** 瓦片调试开关：调试图层独立于底图，切换任务（clearLayer）不会将其移除 */
function onToggleDebug() {
  const instance = olMap.value;
  if (!instance) return;
  debugActive.value = !debugActive.value;
  if (debugActive.value) instance.addDebugLayer();
  else instance.removeDebugLayer();
}

onMounted(() => {
  const container = containerRef.value;
  if (!container) return;

  const instance = new OlMap();
  instance.initMap(container);
  instance.addScaleLine(scaleLineRef.value);
  olMap.value = instance;

  // 层级双向同步：初始取视图层级，后续由视图变化回写（取整）
  zoomLevel.value = Math.round(instance.getZoom());
  instance.onChangeZoom((zoom) => {
    const rounded = Math.round(zoom);
    if (zoomLevel.value === rounded) return;
    viewSyncingZoom = true;
    zoomLevel.value = rounded;
  });

  instance.onPointerMove((lonlat) => {
    if (coordMode.value === "move") coordinate.value = lonlat;
  });
  instance.onPointerClick((lonlat) => {
    if (coordMode.value === "click") coordinate.value = lonlat;
  });

  // 任务数据由页面级 init 异步就绪，就绪后 selectedRow 变化经 watch 触发加载
  loadSelected();

  resizeObserver = new ResizeObserver(() => instance.updateSize());
  resizeObserver.observe(container);
});

// 选中任务变化（含首次数据就绪）：重新加载对应本地瓦片
watch(() => selectedRow.value?.id, () => loadSelected());

// 滑块/键盘调层：地图跟随缩放；视图回写触发的变化在此吞掉，避免打断定位动画
watch(zoomLevel, (level) => {
  if (viewSyncingZoom) {
    viewSyncingZoom = false;
    return;
  }
  olMap.value?.setZoom(level);
});

onActivated(() => olMap.value?.updateSize());

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  olMap.value?.destroy();
  olMap.value = null;
});
</script>

<template>
  <div class="flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card">
    <!-- 顶部标题栏：离线任务名称 + 地图源 + 区域 -->
    <div class="flex h-11 shrink-0 items-center gap-2 border-b bg-muted/50 px-3">
      <MapPinned class="size-4 shrink-0 text-muted-foreground" />
      <span class="truncate text-sm font-medium text-foreground">
        {{ selectedRow?.name ?? "未选择离线任务" }}
      </span>
      <template v-if="selectedRow">
        <div class="h-4 w-px shrink-0 bg-border" />
        <span class="truncate text-sm text-muted-foreground">
          {{ selectedRow.mapSource }} · {{ selectedRow.region }}
        </span>
      </template>
    </div>

    <!-- 地图主体：本地瓦片，右上角缩放按钮+层级滑块，左下角坐标+比例尺 -->
    <div class="relative min-h-0 flex-1 overflow-hidden">
      <div ref="containerRef" class="h-full w-full" />
      <!-- 左上角：瓦片调试开关 -->
      <TileDebug class="absolute left-2 top-2 z-10" :active="debugActive" @toggle="onToggleDebug" />
      <!-- 层级滑块：取值区间即下载层级，紧跟缩放按钮下方 -->
      <MapZoomSlider
        v-model:level="zoomLevel"
        class="map-zoom-slider"
        :min="zoomRange.min"
        :max="zoomRange.max"
      />

      <!-- 左下角：坐标展示 + 比例尺 -->
      <div class="absolute bottom-2 left-2 z-10 flex items-center gap-2">
        <MapCoordinate
          :coordinate="coordinate"
          :mode="coordMode"
          @toggle-mode="onToggleCoordMode"
        />
        <div ref="scaleLineRef" class="flex items-center" />
      </div>
    </div>
  </div>
</template>

<style scoped>
/*
 * 缩放控件外观与 MapZoomSlider 面板对齐：同宽、同圆角、同阴影、同卡片底，置于右上角。
 * 与地图下载页画布同款样式基准（rem），离线页无悬浮工具栏，缩放控件单独占右上角。
 */
:deep(.ol-zoom) {
  top: 0.5rem;
  right: 0.5rem;
  left: auto;
  width: 2.75rem;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.5rem;
  border-radius: 0.5rem;
  border: 1px solid var(--color-border);
  background-color: color-mix(in oklab, var(--color-card) 95%, transparent);
  box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05);
  backdrop-filter: blur(4px);
  button {
    background-color: color-mix(in oklab, var(--color-card) 95%, transparent) !important;
  }
}

:deep(.ol-zoom button) {
  width: 100%;
  height: 1.75rem;
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: normal;
  border-radius: 0.25rem;
  background-color: var(--color-muted);
  color: var(--color-foreground);
}

/* 比例尺渲染到坐标组件右侧容器，取消 OL 默认左下角绝对定位 */
:deep(.ol-scale-line) {
  position: static;
  right: auto;
  bottom: auto;
  left: auto;
}

/* 层级滑块：紧贴在放大/缩小控件下方 */
.map-zoom-slider {
  position: absolute;
  top: 5.625rem;
  right: 0.5rem;
  z-index: 10;
}
</style>
