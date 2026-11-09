<script setup lang="ts">
import { computed, onMounted } from "vue";
import OfflineTaskList from "./components/OfflineTaskList.vue";
import OfflineMapPanel from "./components/OfflineMapPanel.vue";
import { isCompletedTask } from "@/lib/map/download/types";
import { useDownloadStore } from "@/stores/download";

/**
 * 离线地图页（独立一级模块，2 栏布局：栏一 + 本页）：
 * 左栏 = 下载成功的任务列表，右栏 = 以本地瓦片渲染的离线地图。
 * 数据来自 useDownloadStore（SQLite 任务行），选中项以 previewTaskId 为单一数据源：
 * 从下载管理「离线预览」跳转而来时已置该 id，本页直接加载；进入本页若无选中则默认首个成功任务。
 * 菜单配置 bleed: true 使壳层内容区无内边距，本页 h-full 直接铺满可用高度。
 */
const download = useDownloadStore();

/** 下载成功的任务列表（completed 状态） */
const completedTasks = computed(() => download.tasks.filter(isCompletedTask));

onMounted(async () => {
  await download.init();
  // 无有效选中（直接进入本页）时默认选中首个成功任务
  const valid = completedTasks.value.some((t) => t.id === download.previewTaskId);
  if (!valid) download.previewTaskId = completedTasks.value[0]?.id ?? null;
});

function onSelect(id: string) {
  download.previewTaskId = id;
}
</script>

<template>
  <div class="flex h-full gap-2 p-2">
    <!-- 左栏：下载成功列表 -->
    <OfflineTaskList
      :tasks="completedTasks"
      :selected-id="download.previewTaskId"
      @select="onSelect"
    />
    <!-- 右栏：离线地图（仅坐标/比例尺/缩放/层级滑块） -->
    <OfflineMapPanel />
  </div>
</template>
