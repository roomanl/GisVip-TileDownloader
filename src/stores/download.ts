import { defineStore } from "pinia";
import { reactive, ref, shallowRef } from "vue";
import dayjs from "dayjs";
import { toast } from "vue-sonner";
import { openPath } from "@tauri-apps/plugin-opener";
import { isTauri } from "@/lib/env";
import { TaskRunner } from "@/lib/map/download/TaskRunner";
import { scanLevelTileCount } from "@/lib/map/download/BatchProcessor";
import {
    calculateBdTileCount,
    calculateTileCount,
    isBdMap,
} from "@/lib/map/utils/Utils";
import {
    deleteTask,
    initDatabase,
    insertTask,
    listTasks,
    updateTaskProgress,
    updateTaskStatus,
} from "@/lib/map/download/db";
import {
    composeTaskName,
    joinDownloadPath,
    LABEL_NAME_SUFFIX,
    sanitizeTaskName,
} from "@/lib/map/download/types";
import type { DownloadTaskRow, LevelTileDetail, LogEntry, LogLevel, TaskKind, TaskStatus } from "@/lib/map/download/types";
import type { DownloadTask } from "@/stores/map";
import { useSettingsStore } from "@/stores/settings";

/** 生成任务 id：优先浏览器原生 UUID，兜回退到时间戳 + 随机串（防非安全上下文） */
function makeId(): string {
    if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
    return `t-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 单任务日志缓存上限：超出后丢弃最早的条目，避免大任务长时间跑导致内存无界增长 */
const MAX_LOG_ENTRIES = 1000;

/**
 * 下载任务共享状态（下载管理页 & 地图页共用）：
 * - tasks：SQLite 中的全部任务行，倒序展示
 * - runners：正在跑的引擎实例（shallowRef 避免深度响应式对 class 实例造成开销）
 * - createFromSnapshot：把地图页 addDownloadTask 的快照写入 SQLite；勾选注记时同事务再写一条 label 任务
 * - start/pause/remove/openFolder/preview：详情页按钮动作的服务端实现
 */
export const useDownloadStore = defineStore("download", () => {
    const tasks = ref<DownloadTaskRow[]>([]);
    const ready = ref(false);
    const selectedId = ref<string | null>(null);
    /**
     * 离线预览目标任务 id（内存态）：下载管理页「离线预览」写入，离线地图页读取并加载。
     * 作为离线页左侧列表的选中项单一数据源，跨页保留。
     */
    const previewTaskId = ref<string | null>(null);
    /** runner 实例集合：不用响应式，只以 id 索引，避免 Vue 深度跟踪类内部字段 */
    const runners = shallowRef(new Map<string, TaskRunner>());
    /**
     * 下载日志（内存态，不持久化）：以任务 id 为键的响应式 Map。
     * reactive 包装的 Map，get 返回的数组也是响应式代理，push 即可驱动抽屉实时刷新；
     * 重启后为空（仅当次会话的 runner 产出），与“不落库”的需求一致。
     */
    const taskLogs = reactive(new Map<string, LogEntry[]>());

    /**
     * 正在扫描已下载瓦片的任务 id 集合（内存态，仅当次会话）。
     * 重启后首次启动需递归遍历磁盘耗时较长，详情页「开始下载」按钮据此显示 loading 并禁用。
     * reactive 包装的 Set，add/delete 能被模板/计算属性追踪。
     */
    const scanningIds = reactive(new Set<string>());

    /** 首次进入应用/页面时调用：建表 + 读取任务；冷启动时把中断的 downloading 归为 paused */
    async function init(): Promise<void> {
        if (ready.value) return;
        try {
            await initDatabase();
        } catch (err) {
            // 建表/加载失败不再静默走内存，弹 toast 提醒，避免"重启后任务丢失"的隐蔽故障
            const reason = err instanceof Error ? err.message : String(err);
            console.error("SQLite 初始化失败:", err);
            toast.error("下载任务持久化不可用，本次会话结束后将丢失", { description: reason });
            // 标记为已初始化但不允许后续重复尝试；tasks 仍走内存
            ready.value = true;
            return;
        }
        const rows = await listTasks();
        for (const row of rows) {
            // 应用重启后不存在活的 runner，把「下载中」显示回退为「暂停」，避免误导用户
            if (row.status === "downloading") {
                row.status = "paused";
                await updateTaskStatus(row.id, "paused");
            }
        }
        tasks.value = rows;
        selectedId.value = rows[0]?.id ?? null;
        ready.value = true;
    }

    function findRow(id: string): DownloadTaskRow | undefined {
        return tasks.value.find((t) => t.id === id);
    }

    /**
     * 由快照构造一行。name 由上层按命名规则解析（已含去重时间戳），
     * 保存目录统一为「下载路径 / 任务名称」（task.outputPath 此时是基目录）。
     * kind=label 时用 labelLayer 里的 url/subdomain/mapType，并在 name 后追加注记后缀。
     */
    function buildRow(task: DownloadTask, kind: TaskKind, id: string, name: string): DownloadTaskRow | null {
        const layer = kind === "label" ? task.layer.labelLayer : task.layer;
        if (!layer || !layer.url) return null;
        const annotation = task.withDownloadLabel ? "是" : "否";
        const sourceSuffix = kind === "label" ? LABEL_NAME_SUFFIX : "";
        return {
            id,
            name,
            status: "pending",
            kind,
            baseTaskId: null,
            createdAt: task.createdAt + (kind === "label" ? 1 : 0),
            mapSource: `${task.sourceLayerTitle}${sourceSuffix}`,
            region: task.areaName,
            area: task.areaText || "",
            levels: `${task.levelMin}-${task.levelMax}`,
            extent: task.extent,
            projection: task.projection,
            annotation,
            tileFormat: task.tileFormat,
            tileCount: task.tileCount,
            outputPath: joinDownloadPath(task.outputPath, name),
            tileUrl: layer.url,
            subdomains: JSON.stringify(layer.subdomain ?? []),
            mapType: layer.mapType ?? "",
            layerType: layer.layerType ?? "tiles",
            successCount: 0,
            failCount: 0,
        };
    }

    /** 按命名规则生成基础任务名（已做目录名安全化），供 UI 预览与重名校验 */
    function composeBaseName(task: DownloadTask): string {
        return composeTaskName({
            mapSource: task.sourceLayerTitle,
            region: task.areaName,
            projection: task.projection,
        });
    }

    /** 任务名（作为目录名）是否已被现有任务占用 */
    function isNameTaken(name: string): boolean {
        return tasks.value.some((t) => t.name === name);
    }

    /** 重名去重：在当前任务名后拼接时间戳（需在 isNameTaken 为 true 时调用） */
    function withTimestampSuffix(name: string): string {
        return sanitizeTaskName(`${name}_${dayjs().format("YYYYMMDDHHmmss")}`);
    }

    /** 追加一条下载日志（内存）：超过上限后从头部丢弃最早条目 */
    function appendLog(id: string, level: LogLevel, message: string): void {
        let arr = taskLogs.get(id);
        if (!arr) {
            arr = [];
            taskLogs.set(id, arr);
        }
        arr.push({ time: Date.now(), level, message });
        if (arr.length > MAX_LOG_ENTRIES) arr.splice(0, arr.length - MAX_LOG_ENTRIES);
    }

    /** 读取某任务的日志数组（无则空数组）；供详情抽屉实时展示 */
    function getLogs(id: string): LogEntry[] {
        return taskLogs.get(id) ?? [];
    }

    /** 清理某任务的内存日志 */
    function clearLogs(id: string): void {
        taskLogs.delete(id);
    }

    /** 标记/清除某任务的扫描中状态（由 runner 的 onScanning 回调驱动） */
    function setScanning(id: string, scanning: boolean): void {
        if (scanning) scanningIds.add(id);
        else scanningIds.delete(id);
    }

    /** 该任务是否正在扫描（供 UI 禁用「开始下载」并显示 loading） */
    function isScanning(id: string | null | undefined): boolean {
        return id ? scanningIds.has(id) : false;
    }

    /**
     * 逐级给出瓦片详情：total 由 extent+层级+坐标系现算（与 task.tileCount 同一套算法），
     * downloaded 递归扫描 {outputPath}/{z} 目录得到。每次调用都会重新扫描，供抽屉打开与刷新按钮使用。
     * 扫描耗时较长：先同步回调全量层级（downloaded 置 NaN 占位），进入某级后先置 0、
     * 扫描过程中每推进一段目录再实时回调本级计数，UI 行数字持续递增，避免长时间停留在省略号。
     * 浏览器预览环境无法读盘，downloaded 统一回退 0（仅展示应有瓦片数）。
     */
    async function scanTileDetails(
        id: string,
        onLevel?: (detail: LevelTileDetail | null, initial?: LevelTileDetail[]) => void,
    ): Promise<LevelTileDetail[]> {
        const row = findRow(id);
        if (!row) return [];
        const [minZoom, maxZoom] = row.levels.split("-").map(Number);
        const extent = row.extent.split(",").map(Number);
        if (![minZoom, maxZoom, ...extent].every(Number.isFinite)) return [];
        const { levels } = isBdMap(row.mapType)
            ? calculateBdTileCount(extent, [minZoom, maxZoom])
            : calculateTileCount(extent, [minZoom, maxZoom]);
        // Tauri 下已下载数未扫完前用 NaN 占位（UI 展示“…”）；浏览器无法读盘直接 0
        const placeholder = isTauri ? NaN : 0;
        let details: LevelTileDetail[] = levels.map((lv) => ({
            zoom: lv.zoom,
            total: lv.tileCount,
            downloaded: placeholder,
        }));
        // 先同步交付层级与应有瓦片数（detail 为 null 表示全量初始化），扫描过程中增量回填。
        // 注意：每次回调都传全新数组快照——若把同一个原始数组交给 UI 存入 ref，
        // 后续直写原始引用会绕过响应式 Proxy，界面永远停在占位省略号。
        const publish = (index: number, downloaded: number) => {
            const snapshot = details.map((d, j) =>
                j === index ? { ...d, downloaded } : { ...d },
            );
            details = snapshot;
            onLevel?.(null, details);
        };
        onLevel?.(null, details);
        if (isTauri) {
            for (let i = 0; i < levels.length; i++) {
                const lv = levels[i];
                // 进入本级先置 0（表征扫描已推进到本级），扫描期间每批实时回填当前计数
                const fill = (downloaded: number) => publish(i, downloaded);
                fill(0);
                try {
                    const count = await scanLevelTileCount(
                        row.outputPath,
                        lv.zoom,
                        row.tileFormat,
                        fill,
                    );
                    fill(count);
                } catch (err) {
                    console.error(`扫描层级 ${lv.zoom} 失败:`, err);
                    fill(0);
                }
            }
        }
        return details;
    }

    /** Runner 回调：把状态与进度同步到响应式行 + SQLite；progress 采用去抖，避免密集写盘 */
    function bindRunner(row: DownloadTaskRow): TaskRunner {
        const settings = useSettingsStore();
        let flushTimer: number | null = null;
        const callbacks = {
            onProgress(success: number, fail: number) {
                row.successCount = success;
                row.failCount = fail;
                if (flushTimer != null) return;
                flushTimer = window.setTimeout(() => {
                    flushTimer = null;
                    updateTaskProgress(row.id, row.successCount, row.failCount).catch((err) =>
                        console.error("写入进度失败:", err),
                    );
                }, 500);
            },
            onStatus(status: TaskStatus) {
                row.status = status;
                updateTaskStatus(row.id, status).catch((err) =>
                    console.error("写入状态失败:", err),
                );
                if (status === "completed") toast.success(`「${row.name}」下载完成`);
                else if (status === "failed") toast.error(`「${row.name}」下载失败`);
            },
            onError(reason: string) {
                toast.error(`「${row.name}」${reason}`);
            },
            onLog(level: LogLevel, message: string) {
                appendLog(row.id, level, message);
            },
            onScanning(scanning: boolean) {
                setScanning(row.id, scanning);
            },
        };
        return new TaskRunner(row, {
            concurrency: Math.max(1, settings.downloadThreads),
            maxRetry: Math.max(0, settings.downloadRetryCount),
            tiandituKey: settings.tiandituKey.trim(),
            callbacks,
        });
    }

    /**
     * 从地图页配置快照创建任务：主任务必写；勾选注记且选中图层含 labelLayer 时再写一条注记任务。
     * baseNameOverride 用于重名冲突时传入带时间戳的新名（由 UI 确认后下发）。
     * 返回两条 row（label 可能为 undefined），调用方据此决定 toast 文案。
     */
    async function createFromSnapshot(
        task: DownloadTask,
        baseNameOverride?: string,
    ): Promise<{
        base: DownloadTaskRow;
        label?: DownloadTaskRow;
    }> {
        await init();
        const baseId = makeId();
        const baseName = baseNameOverride ?? composeBaseName(task);
        const base = buildRow(task, "base", baseId, baseName);
        if (!base) throw new Error("地图源缺少 url 配置");
        await insertTask(base);
        tasks.value.unshift(base);

        let label: DownloadTaskRow | undefined;
        if (task.withDownloadLabel && task.layer.labelLayer) {
            const labelId = makeId();
            // 注记目录基于（可能已去重的）底图名派生，保证与底图同名同前缀
            const labelName = sanitizeTaskName(`${baseName}${LABEL_NAME_SUFFIX}`);
            const built = buildRow(task, "label", labelId, labelName);
            if (built) {
                built.baseTaskId = base.id;
                await insertTask(built);
                tasks.value.unshift(built);
                label = built;
            }
        }

        selectedId.value = base.id;
        if (task.autoStart) {
            start(base.id);
            if (label) start(label.id);
        }
        return { base, label };
    }

    /**
     * 启动 / 恢复任务：
     * - 尚未创建 runner → 新建并 start()
     * - 已 paused 状态 → resume()
     * - 已完成 → 忽略（避免用户误点重跑）
     */
    function start(id: string): void {
        const row = findRow(id);
        if (!row || row.status === "completed" || row.status === "downloading") return;
        const map = runners.value;
        let runner = map.get(id);
        if (!runner) {
            runner = bindRunner(row);
            map.set(id, runner);
            void runner.start();
            return;
        }
        if (row.status === "paused") runner.resume();
        else void runner.start();
    }

    function pause(id: string): void {
        const row = findRow(id);
        if (!row || row.status !== "downloading") return;
        runners.value.get(id)?.pause();
    }

    /** 删除：停 runner、去 DB 记录、去响应式与内存日志；若删掉的是选中项，选中相邻项 */
    async function remove(id: string): Promise<void> {
        runners.value.get(id)?.pause();
        runners.value.delete(id);
        scanningIds.delete(id);
        clearLogs(id);
        await deleteTask(id);
        const idx = tasks.value.findIndex((t) => t.id === id);
        if (idx !== -1) tasks.value.splice(idx, 1);
        if (selectedId.value === id) {
            selectedId.value = tasks.value[idx]?.id ?? tasks.value[idx - 1]?.id ?? null;
        }
        toast.success("已删除任务");
    }

    /** 打开所在文件夹：仅 Tauri 环境；label 任务的目录带 _label 后缀，同样按 row.outputPath 打开 */
    async function openFolder(id: string): Promise<void> {
        const row = findRow(id);
        if (!row) return;
        if (!isTauri) {
            toast.warning("浏览器预览环境不支持打开所在文件夹");
            return;
        }
        try {
            await openPath(row.outputPath);
        } catch (err) {
            console.error("打开所在文件夹失败:", err);
            toast.error("打开所在文件夹失败，详见控制台日志");
        }
    }

    /**
     * 离线预览：记下目标任务供离线地图页加载，页面跳转由调用方（下载管理页）执行。
     * 仅已完成任务可预览；同步选中项，保证离线页左侧列表高亮一致。
     */
    function preview(id: string): void {
        const row = findRow(id);
        if (!row) return;
        previewTaskId.value = id;
        selectedId.value = id;
    }

    return {
        tasks,
        ready,
        selectedId,
        previewTaskId,
        init,
        composeBaseName,
        isNameTaken,
        withTimestampSuffix,
        getLogs,
        clearLogs,
        isScanning,
        scanTileDetails,
        createFromSnapshot,
        start,
        pause,
        remove,
        openFolder,
        preview,
    };
});
