import { exists, mkdir, readDir } from "@tauri-apps/plugin-fs";
import { join } from "@tauri-apps/api/path";

/**
 * 递归扫描已下载的瓦片目录 `{basePath}/{z}/{x}/{y}.{ext}`。
 * 断点续传的入口：把已存在的瓦片 key（`"z,x,y"`）回调给上层集合，返回值是命中总数。
 * 目录不存在时按 recursive 创建，方便任务首次启动即具备完整目录结构。
 * 每处理 1000 个文件让出一次事件循环，避免长时间阻塞 UI。
 */
export async function scanExistingTiles(
    basePath: string,
    fileExtension: string,
    onTileFound: (tileKey: string) => void,
): Promise<number> {
    let totalCount = 0;
    if (!await exists(basePath)) {
        await mkdir(basePath, { recursive: true });
        return 0;
    }
    const zoomDirs = await readDir(basePath);
    for (const zoomDir of zoomDirs) {
        if (!zoomDir.isDirectory || !zoomDir.name) continue;
        const zoom = Number.parseInt(zoomDir.name, 10);
        if (Number.isNaN(zoom)) continue;

        const xDirs = await readDir(await join(basePath, zoomDir.name));
        for (const xDir of xDirs) {
            if (!xDir.isDirectory || !xDir.name) continue;
            const x = Number.parseInt(xDir.name, 10);
            if (Number.isNaN(x)) continue;

            const tileFiles = await readDir(await join(basePath, zoomDir.name, xDir.name));
            for (const tileFile of tileFiles) {
                if (tileFile.isDirectory || !tileFile.name) continue;
                const fileName = tileFile.name;
                const suffix = `.${fileExtension}`;
                if (!fileName.endsWith(suffix)) continue;
                const y = Number.parseInt(fileName.slice(0, -suffix.length), 10);
                if (Number.isNaN(y)) continue;

                onTileFound(`${zoom},${x},${y}`);
                totalCount++;
                if (totalCount % 1000 === 0) {
                    await new Promise((resolve) => setTimeout(resolve, 0));
                }
            }
        }
    }
    return totalCount;
}

/** 并发列目录的批量大小：逐目录串行 readDir 在大层级下耗时线性增长，小批量并发可明显缩短扫描时间 */
const READ_DIR_BATCH = 32;

/**
 * 扫描单层 `{basePath}/{z}` 已下载瓦片数：遍历该层的所有 x 子目录，统计后缀匹配的瓦片文件。
 * 供「瓦片详情」抽屉逐级展示已下载进度；目录不存在返回 0（该层尚未下载）。
 * - 大层级可能有上万个 x 子目录，若每个都用 join 拼路径会多打出上万次 IPC 往返，
 *   导致扫描长时间无响应。levelDir 只需拼一次，其下直接按分隔符拼接 x 目录名即可；
 *   readDir 按 READ_DIR_BATCH 小批并发，进一步缩短串行等待。
 * - 每扫完一批回调一次 onProgress（携带当前累计数）并让出事件循环，
 *   使上层能实时刷新已扫描计数，避免界面长时间停留在占位省略号。
 */
export async function scanLevelTileCount(
    basePath: string,
    zoom: number,
    fileExtension: string,
    onProgress?: (count: number) => void,
): Promise<number> {
    const levelDir = await join(basePath, String(zoom));
    if (!await exists(levelDir)) return 0;
    const suffix = `.${fileExtension}`;
    // levelDir 由 join 生成，末尾一般无分隔符；按其风格补一个分隔符直接拼 x 目录，省去逐个 join IPC
    const sep = levelDir.endsWith("/") || levelDir.endsWith("\\") ? "" : "/";
    const xDirs = (await readDir(levelDir)).filter((d) => d.isDirectory && d.name);
    let count = 0;
    for (let start = 0; start < xDirs.length; start += READ_DIR_BATCH) {
        const batch = await Promise.all(
            xDirs
                .slice(start, start + READ_DIR_BATCH)
                .map((xDir) => readDir(levelDir + sep + xDir!.name)),
        );
        for (const tileFiles of batch) {
            for (const tileFile of tileFiles) {
                if (tileFile.isDirectory || !tileFile.name) continue;
                if (!tileFile.name.endsWith(suffix)) continue;
                count++;
            }
        }
        onProgress?.(count);
        // 每批让出一次事件循环，保证大层级扫描期间 UI 能持续刷新
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return count;
}
