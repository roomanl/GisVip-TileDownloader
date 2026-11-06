import Database from "@tauri-apps/plugin-sql";
import { isTauri } from "@/lib/env";

/**
 * 应用共享 SQLite 连接层（通用，与具体业务无关）。
 * - 全应用单连接：Database.load("sqlite:app.db") 由 tauri-plugin-sql 解析，
 *   sqlite: 前缀自动落到 tauri::api::path::BaseDirectory::AppConfig。
 * - 各功能模块（下载、后续其它）在自己的包里定义建表 SQL 与 CRUD，只经本层取连接 / 执行 SQL，
 *   从而共用同一个数据库文件与同一条连接，避免各自 load 造成句柄冲突。
 * - 浏览器预览环境：initDatabase 返回 null 且不抛错；是否内存兜底由各功能模块自行决定。
 * - 权限：capabilities 需同时授予 sql:default 与 sql:allow-execute，
 *   否则 CREATE / INSERT 会被 ACL 拒绝（历史问题：静默 fallback 到内存，重启即丢数据）。
 */

/** 共享数据库地址（sqlite: 前缀必需） */
const DB_URL = "sqlite:app.db";

/** 已建立的共享连接；null 表示浏览器预览或尚未初始化 */
let db: Database | null = null;
/** 进行中的加载 Promise：并发调用共享同一次 load，失败即清空以允许重试 */
let loading: Promise<Database> | null = null;

/**
 * 建立（或复用）共享连接。幂等：已连接直接返回；并发调用共享同一加载 Promise。
 * 非 Tauri 环境返回 null。加载失败向上抛，并清除缓存的 Promise 以便下次重试。
 */
export async function initDatabase(): Promise<Database | null> {
    if (db) return db;
    if (!isTauri) return null;
    if (!loading) {
        loading = Database.load(DB_URL)
            .then((loaded) => {
                db = loaded;
                return loaded;
            })
            .catch((err) => {
                loading = null;
                throw err;
            });
    }
    return loading;
}

/** 当前共享连接（未初始化时为 null），供上层判断是否可用真实库 */
export function getDatabase(): Database | null {
    return db;
}

/** 执行写操作 / DDL（INSERT / UPDATE / DELETE / CREATE）。连接不可用时抛错，由调用方决定降级。 */
export async function execute(sql: string, params: unknown[] = []): Promise<void> {
    const conn = db;
    if (!conn) throw new Error("数据库连接尚未初始化");
    await conn.execute(sql, params);
}

/** 查询并映射为 T[]。连接不可用时抛错。 */
export async function selectAll<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const conn = db;
    if (!conn) throw new Error("数据库连接尚未初始化");
    return await conn.select<T[]>(sql, params);
}

/** 关闭共享连接（一般无需手动调用，随进程退出释放）。 */
export async function closeDatabase(): Promise<void> {
    if (!db) return;
    await db.close();
    db = null;
    loading = null;
}
