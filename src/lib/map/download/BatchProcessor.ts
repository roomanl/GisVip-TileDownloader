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
