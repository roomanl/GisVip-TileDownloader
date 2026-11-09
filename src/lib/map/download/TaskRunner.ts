import { fetch } from "@tauri-apps/plugin-http";
import { exists, mkdir, remove as removeFile, writeFile } from "@tauri-apps/plugin-fs";
import { join } from "@tauri-apps/api/path";
import { isBdMap, longlat2bdtile, longlat2tile, replaceSubdomain } from "@/lib/map/utils/Utils";
import { RandomUserAgent } from '@/lib/userAgent';
import { scanExistingTiles } from "./BatchProcessor";
import type { DownloadTaskRow, LogLevel, TaskStatus } from "./types";

/** 单个瓦片下载任务（内存队列元素，避免闭包内多次解析） */
interface TileJob { x: number; y: number; z: number; }

/** Runner 对外的回调集合：由 store 层注入，负责写 SQLite + 更新响应式状态 */
export interface TaskRunnerCallbacks {
    /** 每次成功/失败都会调用；store 层做去抖后批量落盘 */
    onProgress: (success: number, fail: number) => void;
    /** 状态迁移（downloading/paused/completed/failed）*/
    onStatus: (status: TaskStatus) => void;
    /** 引擎终止的可选原因文案（供 toast 展示，例如"扫描失败"或"重试次数已达上限"）*/
    onError?: (reason: string) => void;
    /** 下载过程日志：扫描/建队/重试/收尾等关键节点，store 层按任务缓存到内存 */
    onLog?: (level: LogLevel, message: string) => void;
    /**
     * 扫描已下载瓦片进行中标记：仅首次启动（断点续传）时置位，扫描+建队结束即复位。
     * 重启后首次启动需递归遍历磁盘，耗时可能较长，UI 据此禁用「开始下载」并显示 loading，
     * 避免用户误以为卡住。
     */
    onScanning?: (scanning: boolean) => void;
}

/** Runner 启动参数：并发数与重试次数由系统设置传入 */
export interface TaskRunnerOptions {
    concurrency: number;
    maxRetry: number;
    /** 天地图密钥：仅 mapType==='tdt' 时拼接到 URL 尾部 tk= */
    tiandituKey: string;
    callbacks: TaskRunnerCallbacks;
}

/**
 * 单任务瓦片下载引擎。
 * 从旧 DownloadTiles 迁移，去掉 element-plus/其它项目的 store 依赖，
 * 只保留：扫描已存 → 生成队列 → 并发下载 → 失败重试 → 状态回调。
 * 一个 TaskRunner 实例只服务一条任务行；重复 start() 幂等，pause() 后 resume() 继续跑。
 */
export class TaskRunner {
    private successCount: number;
    private failCount: number;
    private queue: TileJob[] = [];
    private active = 0;
    private stopped = false;
    private started = false;
    private finished = false;
    /** 扫描+建队进行中标志：防止扫描期间用户重复点击 start 导致重入扫描 */
    private scanning = false;
    private processedKeys = new Set<string>();
    private retryBuffer: TileJob[] = [];
    private retryRound = 0;

    constructor(
        private readonly row: DownloadTaskRow,
        private readonly opts: TaskRunnerOptions,
    ) {
        this.successCount = row.successCount;
        this.failCount = row.failCount;
    }

    /** 输出一条下载日志（store 未注入 onLog 时静默） */
    private log(level: LogLevel, message: string): void {
        this.opts.callbacks.onLog?.(level, message);
    }

    /** 启动任务：首次调用做扫描与建队；结束后再次调用视作「重跑失败项」*/
    async start(): Promise<void> {
        if (this.active > 0 || this.scanning || (this.started && !this.finished)) return;
        this.stopped = false;
        try {
            if (!this.started) {
                this.log("info", "任务开始：扫描已下载瓦片…");
                this.scanning = true;
                this.opts.callbacks.onScanning?.(true);
                let scanMs = 0;
                try {
                    const scanStart = Date.now();
                    await this.scanExisting();
                    scanMs = Date.now() - scanStart;
                    this.buildQueue();
                } finally {
                    // 无论成功或抛错都要复位扫描态，避免按钮永久卡在 loading
                    this.scanning = false;
                    this.opts.callbacks.onScanning?.(false);
                }
                this.started = true;
                this.log(
                    "info",
                    `扫描完成：耗时 ${(scanMs / 1000).toFixed(1)}s，待下载 ${this.queue.length.toLocaleString()} 张`,
                );
            } else {
                // 已完成一次后再次启动 → 重跑失败的瓦片
                this.queue = [...this.retryBuffer];
                this.retryBuffer = [];
                this.failCount = 0;
                this.finished = false;
                this.log("info", `重跑失败项：共 ${this.queue.length.toLocaleString()} 张`);
            }
            this.opts.callbacks.onStatus("downloading");
            if (this.queue.length === 0 && this.active === 0) {
                this.finishSuccessfully();
                return;
            }
            this.pump();
        } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            this.log("error", `任务启动失败：${reason}`);
            this.opts.callbacks.onError?.(`任务启动失败：${reason}`);
            this.opts.callbacks.onStatus("failed");
            this.finished = true;
        }
    }

    /** 暂停：停止派发新任务；进行中的请求跑完后自然归零 */
    pause(): void {
        this.stopped = true;
        this.log("info", "任务已暂停");
        this.opts.callbacks.onStatus("paused");
    }

    /** 恢复：若引擎已跑完则从头重跑；否则继续派发队列中未完成的瓦片 */
    resume(): void {
        if (!this.started || this.finished) { void this.start(); return; }
        this.stopped = false;
        this.log("info", "任务继续下载");
        this.opts.callbacks.onStatus("downloading");
        this.pump();
    }

    // ============ 内部实现 ============

    /** 扫描已下载瓦片：填充 processedKeys，把 successCount 抬高到扫描命中数 */
    private async scanExisting(): Promise<void> {
        const keys = new Set<string>();
        await scanExistingTiles(this.row.outputPath, this.row.tileFormat, (k) => keys.add(k));
        this.processedKeys = keys;
        this.successCount = keys.size;
        if (keys.size > 0) this.log("info", `扫描到已下载 ${keys.size.toLocaleString()} 张，将跳过`);
        this.opts.callbacks.onProgress(this.successCount, this.failCount);
    }

    /** 依据层级与坐标范围生成瓦片下载队列，跳过 processedKeys 中的项 */
    private buildQueue(): void {
        const [minZoom, maxZoom] = this.row.levels.split("-").map(Number);
        const [minLng, minLat, maxLng, maxLat] = this.row.extent.split(",").map(Number);
        if (![minZoom, maxZoom, minLng, minLat, maxLng, maxLat].every(Number.isFinite)) {
            throw new Error("层级或坐标范围解析失败");
        }
        const toTile = isBdMap(this.row.mapType) ? longlat2bdtile : longlat2tile;
        for (let z = minZoom; z <= maxZoom; z++) {
            const tl = toTile(minLng, maxLat, z);
            const br = toTile(maxLng, minLat, z);
            const startX = Math.min(tl.x, br.x);
            const endX = Math.max(tl.x, br.x);
            const startY = Math.min(tl.y, br.y);
            const endY = Math.max(tl.y, br.y);
            for (let x = startX; x <= endX; x++) {
                for (let y = startY; y <= endY; y++) {
                    if (this.processedKeys.has(`${z},${x},${y}`)) continue;
                    this.queue.push({ x, y, z });
                }
            }
        }
        // 扫描集合用完即释放，避免大任务常驻内存
        this.processedKeys = new Set();
    }

    /** 并发调度：只要还有空闲槽位就派发一个队列头部任务 */
    private pump(): void {
        while (!this.stopped && this.active < this.opts.concurrency && this.queue.length > 0) {
            const job = this.queue.shift()!;
            this.active++;
            void this.downloadOne(job).finally(() => {
                this.active--;
                this.pump();
            });
        }
        if (this.active === 0 && this.queue.length === 0 && !this.finished && !this.stopped) {
            void this.afterWave();
        }
    }

    /** 单张瓦片下载：URL 生成 → 目录检查 → HTTP GET → 落盘；失败则记入重试缓冲区 */
    private async downloadOne(job: TileJob): Promise<void> {
        if (this.stopped) return;
        const { x, y, z } = job;
        const url = this.buildTileUrl(x, y, z);
        const saveDir = await join(this.row.outputPath, String(z), String(x));
        const savePath = await join(saveDir, `${y}.${this.row.tileFormat}`);
        try {
            if (!await exists(saveDir)) await mkdir(saveDir, { recursive: true });
            const resp = await fetch(url, {
                method: "GET",
                headers: { "User-Agent": RandomUserAgent.generate() },
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
            const bytes = await resp.bytes();
            await writeFile(savePath, bytes);
            this.successCount++;
            this.opts.callbacks.onProgress(this.successCount, this.failCount);
        } catch (err) {
            this.failCount++;
            this.retryBuffer.push(job);
            this.opts.callbacks.onProgress(this.successCount, this.failCount);
            // 半写文件清理（若已存在），避免下次扫描误判为已下载
            try { if (await exists(savePath)) await removeFile(savePath); } catch { /* 忽略 */ }
            const reason = err instanceof Error ? err.message : String(err);
            this.log("warn", `瓦片 ${z}/${x}/${y} 下载失败：${reason}`);
            console.warn("瓦片下载失败:", url, err);
        }
    }

    /** 一波队列跑完后的收尾：无失败即完成；有失败按重试上限决定继续或终止 */
    private async afterWave(): Promise<void> {
        if (this.stopped || this.finished) return;
        if (this.retryBuffer.length === 0) { this.finishSuccessfully(); return; }
        if (this.retryRound >= this.opts.maxRetry) {
            this.log("error", `重试 ${this.retryRound} 轮后仍有 ${this.retryBuffer.length.toLocaleString()} 张失败，终止`);
            this.opts.callbacks.onError?.(`重试 ${this.retryRound} 次后仍有 ${this.retryBuffer.length} 张失败`);
            this.finishWithFailure();
            return;
        }
        this.retryRound++;
        this.log("warn", `第 ${this.retryRound} 轮重试：${this.retryBuffer.length.toLocaleString()} 张失败瓦片重新入队`);
        this.queue = [...this.retryBuffer];
        this.retryBuffer = [];
        this.failCount = 0;
        this.pump();
    }

    private finishSuccessfully(): void {
        this.finished = true;
        this.log("info", `下载完成：成功 ${this.successCount.toLocaleString()} 张`);
        this.opts.callbacks.onStatus("completed");
    }

    private finishWithFailure(): void {
        this.finished = true;
        this.log("error", `下载结束：仍有 ${this.retryBuffer.length.toLocaleString()} 张未成功`);
        this.opts.callbacks.onStatus("failed");
    }

    /** 组装瓦片 URL：替换 z/x/y、腾讯/360 的 m/n、天地图的 tk，最后轮换子域名 */
    private buildTileUrl(x: number, y: number, z: number): string {
        let url = this.row.tileUrl;
        // 腾讯/360 瓦片服务按 TMS 自南向北编号行，URL 里的 {y} 与目录块号 {n} 都要取翻转行号 2^z-1-y，
        // 与在线 TencentTileLayer（y=2^z-1-row、n=floor(y/16)）逐一保持一致；其余地图源沿用未翻转的通用 XYZ 行号。
        // 注意：翻转只发生在 URL 生成，磁盘落盘仍用队列里的自北向南行号（见 downloadOne 与离线读取），二者互不影响。
        let urlY = y;
        if (this.row.mapType === "tencent" || this.row.mapType === "360map") {
            urlY = Math.pow(2, z) - 1 - y;
            const m = Math.floor(x / 16);
            const n = Math.floor(urlY / 16);
            url = url.replace("{m}", String(m)).replace("{n}", String(n));
        }
        url = url
            .replace("{z}", String(z))
            .replace("{x}", String(x))
            .replace("{y}", String(urlY));
        if (this.row.mapType === "tdt") url = `${url}${this.opts.tiandituKey}`;
        let subs: (string | number)[] = [];
        try { subs = JSON.parse(this.row.subdomains || "[]"); } catch { subs = []; }
        return replaceSubdomain(url, subs);
    }
}
