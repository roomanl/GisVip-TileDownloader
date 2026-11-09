/** 任务状态：与下载管理页 Tab / 详情徽章显示保持一致 */
export type TaskStatus = "pending" | "downloading" | "paused" | "failed" | "completed";

/** 任务种类：底图 or 注记（勾选"同时下载注记"时写入 2 条） */
export type TaskKind = "base" | "label";

/** 下载日志级别：info 常规进展，warn 可恢复异常（如单张失败重试），error 终止性错误 */
export type LogLevel = "info" | "warn" | "error";

/**
 * 单条下载日志（内存态，不持久化）。
 * 由 TaskRunner 在扫描/建队/重试/收尾等关键节点产出，store 按任务 id 缓存。
 */
export interface LogEntry {
    /** 记录时间戳（毫秒） */
    time: number;
    level: LogLevel;
    message: string;
}

/**
 * 单级瓦片详情（内存态，不持久化）。
 * total 由「层级 + 坐标范围 + 坐标系」计算得到；downloaded 由递归扫描 {outputPath}/{z} 目录得到。
 * 供「瓦片详情」抽屉表格逐行展示，汇总行直接累加各级而无需重新计算/扫描。
 */
export interface LevelTileDetail {
    /** 缩放层级 */
    zoom: number;
    /** 该级应有瓦片数 */
    total: number;
    /** 该级已下载瓦片数（扫描得到） */
    downloaded: number;
}

/**
 * SQLite 数据行 + 前端展示对象的共用 shape。
 * 列名与字段名一一对应（camelCase），避免多余的行映射代码。
 */
export interface DownloadTaskRow {
    id: string;
    /** 任务名称（列表 + 详情标题） */
    name: string;
    status: TaskStatus;
    kind: TaskKind;
    /** 注记任务回指底图任务 id；底图任务为 null */
    baseTaskId: string | null;
    /** 创建时间戳（毫秒） */
    createdAt: number;

    // ===== 详情通用展示 =====
    /** 地图源（分组-图层；注记任务追加 " - 注记" 后缀） */
    mapSource: string;
    /** 下载区域 */
    region: string;
    /** 下载面积（已格式化文本；未绘制边界时为空） */
    area: string;
    /** 下载层级（如 "12-16"） */
    levels: string;
    /** 坐标范围（WGS84 坐标串 minLng,minLat,maxLng,maxLat） */
    extent: string;
    /** 源坐标系 */
    projection: string;
    /** 瓦片注记（"是" / "否"） */
    annotation: string;
    /** 瓦片格式（jpg / png） */
    tileFormat: string;
    /** 瓦片数量（总数） */
    tileCount: number;
    /** 下载路径（注记任务追加 "_label" 目录） */
    outputPath: string;

    // ===== 引擎所需 =====
    /** 瓦片 URL 模板（含 {z}/{x}/{y} 占位；天地图含尾部 tk=） */
    tileUrl: string;
    /** 子域名数组的 JSON 序列化字符串（避免 SQLite 无法存数组） */
    subdomains: string;
    /** 地图源类型（amap/bdmap/tdt/tencent/360map/GoogleMap/…） */
    mapType: string;
    /** 图层类型（tiles/bdtiles/tencenttiles），离线预览按此选择瓦片网格读盘 */
    layerType: string;

    // ===== 运行时 =====
    /** 已成功瓦片数 */
    successCount: number;
    /** 失败瓦片数（未超过重试上限前的中间量） */
    failCount: number;
}

/** 状态元信息：标签文案 + Badge 样式类 */
export const TASK_STATUS_META: Record<TaskStatus, { label: string; badgeClass: string }> = {
    pending: { label: "等待下载", badgeClass: "border-transparent bg-secondary text-secondary-foreground" },
    downloading: { label: "下载中", badgeClass: "border-transparent bg-primary text-primary-foreground" },
    paused: { label: "暂停", badgeClass: "border-transparent bg-muted text-muted-foreground" },
    failed: { label: "下载失败", badgeClass: "border-transparent bg-destructive text-white" },
    completed: { label: "下载完成", badgeClass: "border-transparent bg-emerald-500 text-white" },
};

/** 归入「已完成」Tab（其余进「下载中」Tab） */
export function isCompletedTask(row: { status: TaskStatus }): boolean {
    return row.status === "completed";
}

/** 派生进度百分比：以 (success+fail)/total 计，失败不阻塞进度条 */
export function progressPercent(row: DownloadTaskRow): number {
    if (row.tileCount <= 0) return 0;
    const processed = row.successCount + row.failCount;
    if (processed <= 0) return 0;
    if (row.status === "completed") return 100;
    return Math.min(100, Math.round((processed / row.tileCount) * 100));
}

/** 派生下载状态文案 */
export function statusText(row: DownloadTaskRow): string {
    return TASK_STATUS_META[row.status].label;
}

// ===== 任务命名与保存目录 =====

/** 注记任务在底图任务名后追加的后缀（同时用于「地图源」列展示与独立目录区分） */
export const LABEL_NAME_SUFFIX = " - 注记";

/** Windows/POSIX 目录名禁止的字符：\ / : * ? " < > | */
const ILLEGAL_DIR_CHARS = /[\\/:*?"<>|]/g;

/**
 * 目录名安全化：把非法字符替换为下划线，并去掉结尾的点/空格。
 * 坐标系 EPSG:3857 含冒号（Windows 目录名非法），故「任务名称 == 保存目录名」必须先过这一层。
 */
export function sanitizeTaskName(name: string): string {
    return name.replace(ILLEGAL_DIR_CHARS, "_").replace(/[. ]+$/, "");
}

/**
 * 任务命名规则：地图源-图层名称-区域(坐标系)。
 * 「地图源-图层名称」以「分组-图层」形式由调用方传入（selectedLayerTitle），
 * 「区域」为「省-市」或「市-县」（areaName）。注记任务由调用方在结果后拼接 LABEL_NAME_SUFFIX。
 * 返回值已做目录名安全化，可直接作为下载子目录名。
 */
export function composeTaskName(parts: {
    mapSource: string;
    region: string;
    projection: string;
}): string {
    const core = `${parts.mapSource}-${parts.region}${parts.projection ? `(${parts.projection})` : ""}`;
    return sanitizeTaskName(core);
}

/** 下载目录 = 下载路径 / 任务名称（沿用基路径的分隔符风格，末尾重复分隔符自动收敛） */
export function joinDownloadPath(base: string, name: string): string {
    const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
    return `${base.replace(/[\\/]+$/, "")}${sep}${name}`;
}
