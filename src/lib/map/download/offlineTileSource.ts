import TileLayer from 'ol/layer/Tile'
import SourceXYZ from 'ol/source/XYZ'
import TileGrid from 'ol/tilegrid/TileGrid'
import TileState from 'ol/TileState.js'
import { readFile } from '@tauri-apps/plugin-fs'
import { join } from '@tauri-apps/api/path'
import { isTauri } from '@/lib/env'
import type ImageTile from 'ol/ImageTile'

/**
 * 离线瓦片配置：定位磁盘上已下载的瓦片目录。
 * 瓦片落盘规则（见 TaskRunner.downloadOne）：{basePath}/{z}/{x}/{y}.{tileFormat}，
 * 目录中的 z/x/y 即下载队列生成的服务行列号（百度为 BD09 行列号、腾讯为通用网格原始行号）。
 */
export interface OfflineTileConfig {
    /** 任务保存目录（DownloadTaskRow.outputPath） */
    basePath: string
    /** 瓦片格式（png / jpg），决定文件名后缀与 Blob 的 MIME */
    tileFormat: string
    /** 图层类型（tiles / bdtiles / tencenttiles），来自任务表 layerType，决定瓦片网格与行列号换算 */
    layerType: string
}

/** 百度墨卡托切片参数：与 BaiDuTileLayer 保持一致（原点 (0,0)、分辨率 2^(18-z)） */
const BAIDU_MAX_ZOOM = 18
const baiduResolutions = Array.from(
    { length: BAIDU_MAX_ZOOM + 1 },
    (_, index) => Math.pow(2, BAIDU_MAX_ZOOM - index),
)

/** 瓦片格式 → MIME：未知格式回退 png */
const TILE_MIME: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
}

/** 磁盘目录中的百度行列号：负值以 M 前缀表示（-1 → M1），同下载队列的取值 */
const toBaiduIndex = (index: number) => (index < 0 ? `M${-index}` : `${index}`)

/** 磁盘目录中的腾讯行号：下载队列按通用网格自北向南行号落盘（TMS 翻转只发生在 URL），同 OL 行号 */
const toTencentIndex = (index: number) => String(index)

/**
 * 读本地瓦片字节交给 OL 瓦片：忽略网络 src，按 {basePath}/{z}/{x}/{y}.{format} 读盘。
 * 文件缺失/读取失败置 ERROR 态，避免瓦片卡在加载队列；浏览器预览环境无法读盘，
 * 直接置 EMPTY（不渲染），由上层给出提示。
 */
function loadLocalTile(
    tile: ImageTile,
    basePath: string,
    tileFormat: string,
    mime: string,
    z: number,
    x: string,
    y: string,
): void {
    console.log('loadLocalTile', z, x, y)
    if (!isTauri) {
        tile.setState(TileState.EMPTY)
        return
    }
    void (async () => {
        try {
            const path = await join(basePath, String(z), x, `${y}.${tileFormat}`)
            const bytes = await readFile(path)
            const url = URL.createObjectURL(new Blob([bytes], { type: mime }))
            // getImage() 返回图片/画布/视频联合，离线路径下为 HTMLImageElement，取不到则作废
            const img = tile.getImage() as HTMLImageElement | null
            if (!img) {
                URL.revokeObjectURL(url)
                tile.setState(TileState.ERROR)
                return
            }
            img.onload = () => URL.revokeObjectURL(url)
            img.onerror = () => {
                URL.revokeObjectURL(url)
                tile.setState(TileState.ERROR)
            }
            img.src = url
        } catch {
            // 本地无该瓦片：置错误态，OL 会跳过绘制而非永久排队
            tile.setState(TileState.ERROR)
        }
    })()
}

/** source 公共参数：url 模板仅为占位，真正的图片来源由 tileLoadFunction 决定。
 * 投影按网格类型内部决定：百度走 DB09-MC 自定义网格，其余用 EPSG:3857 底图投影
 *（任务表 projection 存的是用户坐标系文案而非 OL 投影代码，不可直传）。 */
function offlineSourceOptions(config: OfflineTileConfig) {
    return {
        projection: config.layerType === 'bdtiles' ? 'DB09-MC' : 'EPSG:3857',
        url: `offline/{z}/{x}/{y}.${config.tileFormat}`,
    }
}

/**
 * 创建离线瓦片图层：与在线图层（OlMap.getLayer）同口径，按 layerType 区分三种切图网格，
 * 仅把「请求网络瓦片」换成「按行列号读本地瓦片」——
 * 各分支的 z/x/y 换算与在线 tileUrlFunction 逐一对应，磁盘目录名即下载队列的服务行列号：
 * tiles：通用 XYZ（高德/天地图/ArcGIS/OSM/Google），落盘用 longlat2tile 标准网格，目录即 OL 瓦片坐标；
 * bdtiles：同 BaiDuTileLayer 的 DB09 墨卡托自定义网格，行列号 x / -(row+1) 取 M 前缀；
 * tencenttiles：同 TaskRunner.buildQueue 的 longlat2tile 原始行号，行号直接取值。
 */
export function createOfflineTileLayer(config: OfflineTileConfig): TileLayer {
    const { basePath, tileFormat } = config
    const mime = TILE_MIME[tileFormat.toLowerCase()] ?? 'image/png'
    const read = (tile: ImageTile, z: number, x: string | number, y: string | number) =>
        loadLocalTile(tile, basePath, tileFormat, mime, z, String(x), String(y))

    let source: SourceXYZ
    switch (config.layerType) {
        case 'bdtiles': {
            // 与 BaiDuTileLayer 同款网格：原点在 (0,0)、y 轴向上，OL 行号转服务行列号后拼目录
            source = new SourceXYZ({
                ...offlineSourceOptions(config),
                tileGrid: new TileGrid({ origin: [0, 0], resolutions: baiduResolutions }),
                tileLoadFunction: (tile, _src) => {
                    const [z, x, row] = tile.getTileCoord()
                    read(tile as ImageTile, z, toBaiduIndex(x), toBaiduIndex(-(row + 1)))
                },
            })
            break
        }
        case 'tencenttiles': {
            // 下载队列按通用网格行号（非 TMS 翻转值）落盘，行号直接取值
            source = new SourceXYZ({
                ...offlineSourceOptions(config),
                tileLoadFunction: (tile, _src) => {
                    const [z, x, row] = tile.getTileCoord()
                    read(tile as ImageTile, z, toTencentIndex(x), toTencentIndex(row))
                },
            })
            break
        }
        default: {
            // 通用 XYZ：磁盘 {z}/{x}/{y} 即 OL 瓦片坐标
            source = new SourceXYZ({
                ...offlineSourceOptions(config),
                tileLoadFunction: (tile, _src) => {
                    const [z, x, y] = tile.getTileCoord()
                    read(tile as ImageTile, z, x, y)
                },
            })
            break
        }
    }

    return new TileLayer({ source })
}
