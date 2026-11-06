<script setup lang="ts">
import { computed, onMounted } from "vue";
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

onMounted(() => {
  void download.init();
});

const selectedTask = computed(
  () => download.tasks.find((t) => t.id === download.selectedId) ?? null,
);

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
      @start="download.start"
      @pause="download.pause"
      @open-folder="download.openFolder"
      @preview="download.preview"
      @delete="download.remove"
    />
  </div>
</template>
