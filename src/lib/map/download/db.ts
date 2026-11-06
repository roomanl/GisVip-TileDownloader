import Database from "@tauri-apps/plugin-sql";
import { isTauri } from "@/lib/env";
import type { DownloadTaskRow, TaskStatus } from "./types";

/**
 * 下载任务的 SQLite 持久化层。
 * - Tauri 环境：由 tauri-plugin-sql 直接读写 `{AppConfig}/downloads.db`（sqlite: 前缀自动落到
 *   tauri::api::path::BaseDirectory::AppConfig），字段名 camelCase 与前端 DownloadTaskRow
 *   一一对应，SELECT * 结果即可强类型使用。
 *   注意：capabilities 需同时授予 sql:default 与 sql:allow-execute，否则 CREATE/INSERT 会被
 *   ACL 拒绝（历史问题：静默 fallback 到内存，重启即丢任务）。
 * - 浏览器预览环境：db 保持 null，用内存 map 兜底，保证添加/删除/列表刷新流程可跑通；
 *   此环境下的数据不会落盘，仅供 UI 预览。
 */

let db: Database | null = null;

/** 浏览器预览环境的内存兜底表 */
const memoryRows = new Map<string, DownloadTaskRow>();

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
  successCount INTEGER NOT NULL DEFAULT 0,
  failCount    INTEGER NOT NULL DEFAULT 0
)`;

/**
 * 幂等初始化：非 Tauri 环境跳过；已初始化直接返回。
 * 失败不再吞异常：一旦 load/CREATE TABLE 出错就向上抛，由 store.init 决定提示与降级；
 * 避免"表面成功、实际全走内存兜底"这种重启后任务消失的隐蔽故障。
 */
export async function initDatabase(): Promise<void> {
    if (!isTauri || db) return;
    const loaded = await Database.load("sqlite:downloads.db");
    try {
        await loaded.execute(CREATE_TABLE_SQL);
    } catch (err) {
        // 建表失败即关闭连接并向上抛，防止后续 execute 都失败但代码却当成功处理
        try { await loaded.close(); } catch { /* 忽略 */ }
        throw err;
    }
    db = loaded;
}

/** 按创建时间倒序读取全部任务（最新在前） */
export async function listTasks(): Promise<DownloadTaskRow[]> {
    if (!db) {
        return Array.from(memoryRows.values()).sort((a, b) => b.createdAt - a.createdAt);
    }
    return await db.select<DownloadTaskRow[]>(
        "SELECT * FROM download_tasks ORDER BY createdAt DESC",
    );
}

/** 插入一条新任务（首次入库时 successCount/failCount 由调用方给初值） */
export async function insertTask(row: DownloadTaskRow): Promise<void> {
    if (!db) {
        memoryRows.set(row.id, row);
        return;
    }
    await db.execute(
        `INSERT INTO download_tasks (
            id, name, status, kind, baseTaskId, createdAt,
            mapSource, region, area, levels, extent, projection, annotation,
            tileFormat, tileCount, outputPath,
            tileUrl, subdomains, mapType,
            successCount, failCount
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
        [
            row.id, row.name, row.status, row.kind, row.baseTaskId, row.createdAt,
            row.mapSource, row.region, row.area, row.levels, row.extent, row.projection, row.annotation,
            row.tileFormat, row.tileCount, row.outputPath,
            row.tileUrl, row.subdomains, row.mapType,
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
    if (!db) {
        const r = memoryRows.get(id);
        if (r) { r.successCount = successCount; r.failCount = failCount; }
        return;
    }
    await db.execute(
        "UPDATE download_tasks SET successCount=$1, failCount=$2 WHERE id=$3",
        [successCount, failCount, id],
    );
}

/** 更新任务状态（pending / downloading / paused / failed / completed） */
export async function updateTaskStatus(id: string, status: TaskStatus): Promise<void> {
    if (!db) {
        const r = memoryRows.get(id);
        if (r) r.status = status;
        return;
    }
    await db.execute("UPDATE download_tasks SET status=$1 WHERE id=$2", [status, id]);
}

/** 删除任务（同时移除 runner 由上层负责） */
export async function deleteTask(id: string): Promise<void> {
    if (!db) {
        memoryRows.delete(id);
        return;
    }
    await db.execute("DELETE FROM download_tasks WHERE id=$1", [id]);
}
