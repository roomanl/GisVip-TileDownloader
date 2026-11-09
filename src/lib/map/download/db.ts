import { execute, getDatabase, initDatabase as initSharedDatabase, selectAll } from "@/lib/db";
import type { DownloadTaskRow, TaskStatus } from "./types";

/**
 * 下载任务表（download_tasks）的建表与 CRUD —— 下载业务专属。
 * 数据库连接与底层 SQL 执行由通用层 @/lib/db 负责，这里只关心下载自己的表结构：
 * - Tauri：先拿共享连接再建表；建表（DDL）失败即向上抛，由 store.init 提示与降级，绝不吞异常。
 * - 浏览器预览 / 建表失败：本模块用内存表兜底，保证添加/删除/列表刷新流程可跑通（此环境数据不落盘）。
 *   用 downloadReady 标记「下载表是否可用」，既区分开浏览器与建表失败，又不影响共享连接服务其它模块。
 */

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS download_tasks (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  status       TEXT NOT NULL,
  kind         TEXT NOT NULL,
  baseTaskId   TEXT,
  createdAt    INTEGER NOT NULL,
  mapSource    TEXT NOT NULL,
  region       TEXT NOT NULL,
  area         TEXT NOT NULL,
  levels       TEXT NOT NULL,
  extent       TEXT NOT NULL,
  projection   TEXT NOT NULL,
  annotation   TEXT NOT NULL,
  tileFormat   TEXT NOT NULL,
  tileCount    INTEGER NOT NULL,
  outputPath   TEXT NOT NULL,
  tileUrl      TEXT NOT NULL,
  subdomains   TEXT NOT NULL,
  mapType      TEXT NOT NULL,
  layerType    TEXT NOT NULL DEFAULT 'tiles',
  successCount INTEGER NOT NULL DEFAULT 0,
  failCount    INTEGER NOT NULL DEFAULT 0
)`;

/**
 * 旧库迁移：CREATE TABLE IF NOT EXISTS 不会给已存在的表补列。
 * 用 PRAGMA 检查 layerType 是否存在，缺失则 ALTER 追加（带默认值，SQLite 会回填存量行），
 * 离线预览按此列选瓦片网格；失败上抛交由 store.init 提示降级，不吞异常。
 */
async function ensureLayerTypeColumn(conn: Awaited<ReturnType<typeof initSharedDatabase>>): Promise<void> {
    if (!conn) return;
    const cols = await conn.select<{ name: string }[]>("PRAGMA table_info(download_tasks)");
    if (cols.some((c) => c.name === "layerType")) return;
    await conn.execute("ALTER TABLE download_tasks ADD COLUMN layerType TEXT NOT NULL DEFAULT 'tiles'");
}

/** 浏览器预览环境的内存兜底表 */
const memoryRows = new Map<string, DownloadTaskRow>();

/** 下载表是否可用真实 SQLite（建表成功后置真；浏览器或建表失败时为假，走内存兜底） */
let downloadReady = false;

/**
 * 初始化下载库：确保共享连接就绪后建表。
 * - 浏览器预览：initSharedDatabase 返回 null，直接跳过（downloadReady 保持 false）。
 * - 建表失败：execute 抛出且 downloadReady 保持 false，交由 store.init 提示并回退内存。
 */
export async function initDatabase(): Promise<void> {
    const conn = await initSharedDatabase();
    if (!conn) return;
    await conn.execute(CREATE_TABLE_SQL);
    await ensureLayerTypeColumn(conn);
    downloadReady = true;
}

/** 当前是否应走 SQLite：连接存在且下载表已就绪 */
function useSqlite(): boolean {
    return getDatabase() !== null && downloadReady;
}

/** 按创建时间倒序读取全部任务（最新在前） */
export async function listTasks(): Promise<DownloadTaskRow[]> {
    if (!useSqlite()) {
        return Array.from(memoryRows.values()).sort((a, b) => b.createdAt - a.createdAt);
    }
    return await selectAll<DownloadTaskRow>("SELECT * FROM download_tasks ORDER BY createdAt DESC");
}

/** 插入一条新任务（首次入库时 successCount/failCount 由调用方给初值） */
export async function insertTask(row: DownloadTaskRow): Promise<void> {
    if (!useSqlite()) {
        memoryRows.set(row.id, row);
        return;
    }
    await execute(
        `INSERT INTO download_tasks (
            id, name, status, kind, baseTaskId, createdAt,
            mapSource, region, area, levels, extent, projection, annotation,
            tileFormat, tileCount, outputPath,
            tileUrl, subdomains, mapType, layerType,
            successCount, failCount
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
        [
            row.id, row.name, row.status, row.kind, row.baseTaskId, row.createdAt,
            row.mapSource, row.region, row.area, row.levels, row.extent, row.projection, row.annotation,
            row.tileFormat, row.tileCount, row.outputPath,
            row.tileUrl, row.subdomains, row.mapType, row.layerType,
            row.successCount, row.failCount,
        ],
    );
}

/** 更新进度：由 runner 的批量回调调用，避免每张瓦片都写盘 */
export async function updateTaskProgress(
    id: string,
    successCount: number,
    failCount: number,
): Promise<void> {
    if (!useSqlite()) {
        const r = memoryRows.get(id);
        if (r) { r.successCount = successCount; r.failCount = failCount; }
        return;
    }
    await execute(
        "UPDATE download_tasks SET successCount=$1, failCount=$2 WHERE id=$3",
        [successCount, failCount, id],
    );
}

/** 更新任务状态（pending / downloading / paused / failed / completed） */
export async function updateTaskStatus(id: string, status: TaskStatus): Promise<void> {
    if (!useSqlite()) {
        const r = memoryRows.get(id);
        if (r) r.status = status;
        return;
    }
    await execute("UPDATE download_tasks SET status=$1 WHERE id=$2", [status, id]);
}

/** 删除任务（同时移除 runner 由上层负责） */
export async function deleteTask(id: string): Promise<void> {
    if (!useSqlite()) {
        memoryRows.delete(id);
        return;
    }
    await execute("DELETE FROM download_tasks WHERE id=$1", [id]);
}
