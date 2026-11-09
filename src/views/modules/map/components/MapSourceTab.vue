<script setup lang="ts">
import { reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { layerList, type MapLayer } from "@/config/layerList";
import { isTdt } from "@/lib/map/utils/Utils";
import { useMapStore } from "@/stores/map";
import { useSettingsStore } from "@/stores/settings";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import MapSourceTree from "./MapSourceTree.vue";

/**
 * 左栏「地图源」Tab：以 tree 形式展示各厂商瓦片源。
 * 分组展开状态为本地 UI 状态；图层选中统一走 useMapStore，供右栏标题等跨组件共享。
 * 切换到天地图须先配置开发密钥，否则瓦片无法加载，故选中前做密钥校验并提示前往设置。
 */
const mapStore = useMapStore();
const settings = useSettingsStore();
const router = useRouter();

// 默认展开所有厂商分组，便于直接看到可选源
const expanded = reactive<Record<string, boolean>>(
  Object.fromEntries(layerList.map((g) => [g.id, true])),
);

function toggle(id: string) {
  expanded[id] = !expanded[id];
}

/** 天地图缺少密钥时的提示弹窗 */
const missingKeyOpen = ref(false);

function onSelectLayer(layer: MapLayer) {
  // 天地图依赖用户配置的开发密钥，未配置时不切换，提示先去「设置 - 地图配置」填写
  if (isTdt(layer.mapType) && !settings.tiandituKey.trim()) {
    missingKeyOpen.value = true;
    return;
  }
  mapStore.selectLayer(layer);
}

/** 确认前往地图配置页填写密钥 */
function goToMapSettings() {
  missingKeyOpen.value = false;
  void router.push({ name: "settings-map" });
}
</script>

<template>
  <div class="h-full min-h-0 overflow-auto p-2">
    <MapSourceTree
      :nodes="layerList"
      :expanded="expanded"
      :selected-id="mapStore.selectedLayerId"
      @toggle="toggle"
      @select="onSelectLayer"
    />

    <!-- 天地图密钥缺失提示：确认后跳转「设置 - 地图配置」填写 -->
    <AlertDialog v-model:open="missingKeyOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>尚未配置天地图密钥</AlertDialogTitle>
          <AlertDialogDescription>
            使用天地图前，请先在「设置 - 地图配置」中填写天地图开发密钥，配置完成后即可切换。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction @click="goToMapSettings">前往设置</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
