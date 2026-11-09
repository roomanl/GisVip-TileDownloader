<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useRouter } from "vue-router";
import TaskListPanel from "./components/TaskListPanel.vue";
import TaskDetailPanel from "./components/TaskDetailPanel.vue";
import { useDownloadStore } from "@/stores/download";

/**
 * 下载管理页（独立一级模块，2 栏布局：栏一 + 本页）：
 * 左栏 = 任务列表（下载中 / 已完成 Tabs），右栏 = 选中任务详情。
 * 数据来自 useDownloadStore（SQLite 持久化），runner 与状态迁移由 store 内部完成；
 * 本页只负责两栏布局与选中项联动。
 * 菜单配置 bleed: true 使壳层内容区无内边距，本页 h-full 直接铺满可用高度。
 */
const download = useDownloadStore();
const router = useRouter();

onMounted(() => {
  void download.init();
});

/** 离线预览：记下任务并跳转离线地图页加载本地瓦片 */
function onPreview(id: string) {
  download.preview(id);
  void router.push({ name: "offline-map" });
}

const selectedTask = computed(
  () => download.tasks.find((t) => t.id === download.selectedId) ?? null,
);

/** 选中任务的内存日志：selectedId 变化重取，任务跑动时 store 内数组 push 驱动抽屉实时刷新 */
const selectedLogs = computed(() =>
  download.selectedId ? download.getLogs(download.selectedId) : [],
);

/** 选中任务是否正在扫描已下载瓦片（驱动详情页「开始下载」按钮 loading） */
const selectedScanning = computed(() => download.isScanning(download.selectedId));

function onSelect(id: string) {
  download.selectedId = id;
}
</script>

<template>
  <div class="flex h-full gap-2 p-2">
    <!-- 左栏：任务列表 -->
    <TaskListPanel
      :tasks="download.tasks"
      :selected-id="download.selectedId"
      @select="onSelect"
    />
    <!-- 右栏：任务详情 -->
    <TaskDetailPanel
      :task="selectedTask"
      :logs="selectedLogs"
      :scanning="selectedScanning"
      :scan-tile-details="download.scanTileDetails"
      @start="download.start"
      @pause="download.pause"
      @open-folder="download.openFolder"
      @preview="onPreview"
      @delete="download.remove"
    />
  </div>
</template>
