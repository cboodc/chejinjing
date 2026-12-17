# 车进京 · 个人版

北京外地车摄像头风险地图与路线提醒（个人自用 PWA）。**无账号、无会员、无支付、无广告、无统计 SDK**，所有个人记录只保存在本机浏览器。

在线地址：https://cboodc.github.io/chejinjing/

> 仅作个人出行参考：摄像头数据由样本 APK 的离线数据清洗而来，可能过期或有误差；请以现场交通标志和交管部门规定为准，办进京证请使用官方渠道（“北京交警”App）。

## 功能（v0.1）

- 地图展示 5515 个北京摄像头点（去重后）：进京证（蓝）/ 高峰（橙）/ 六环外（青）/ 已失效（灰），支持按类型筛选
- 点击摄像头查看详情：名称、坐标、抓拍方向、试用期标记、车友备注
- 本机反馈：我被拍了 / 走过没事 / 已拆除，保存在本地并影响路线风险计算
- 地点搜索（高德 PlaceSearch）+ 地图选点 + 周边定位
- 路线风险规划：高德驾车规划 → 沿线匹配摄像头（默认 距离 ≤ 35m 且同向夹角 ≤ 45°）→ 按“未办/已办进京证 + 摄像头类型 + 本地反馈”判定 高风险 / 一般 / 存疑
- 一键跳转高德 App 导航（`uri.amap.com/navigation`）
- 历史路线、常用地点（本地 localStorage）
- 数据版本检查与更新（`data/version.json` + `data/cameras.json`）
- PWA：添加到主屏、Service Worker 缓存（离线可看已缓存数据）

## 本地运行

```bash
# 在仓库根目录
python -m http.server 8765
# 浏览器打开 http://127.0.0.1:8765/
```

注意：高德 Web 端 Key 配置了域名白名单 `cboodc.github.io`，本地 `127.0.0.1` 直接打开会被高德拦截（INVALID_USER_DOMAIN）。本地调试可在高德控制台把 `127.0.0.1` 临时加入白名单，或直接部署到 GitHub Pages 测试。

## 摄像头数据更新流程

1. 编辑电脑上的主数据（推荐改 `scripts/build_cameras.py` 的输入源，或直接改 `data/cameras.json` 的 `data` 数组）
2. 修改 `data/version.json` 里的 `version`（例如 `2026-12-17.2`，必须与 `cameras.json` 内的 `version` 一致）
3. 推送到 GitHub `main` 分支（或网页端上传覆盖）
4. 手机打开站点，在「我的 → 数据与设置 → 检查摄像头数据更新」或重新进入自动检查，即可拉取新数据；无需重新安装

`cameras.json` 字段说明：

| 字段 | 说明 |
|---|---|
| id | 摄像头 ID（来自原数据 content 链接数字） |
| name | 名称（含方向、区域、试用期等描述） |
| lng / lat | 高德坐标（GCJ-02） |
| type | 原始类型（2 普通、6 六环外、11 高峰期、66 不拍了等） |
| dirs | 抓拍方向方位角数组（0=北 90=东 180=南 270=西），空/缺省=方向未知或双向 |
| scope | `outer` 六环外 / `inner` 六环内（仅名称明确标注时） |
| peak | 是否高峰限行摄像头 |
| trial | 是否试用期/待核实 |
| inactive | 是否已失效/不拍 |
| text | 原车友备注（可选） |
| district | 区域（可选） |

重新生成种子数据：

```bash
python scripts/build_cameras.py [原始cameras.json路径] [版本号]
python scripts/make_icons.py
node scripts/test_geo.js
```

## 目录结构

```
index.html              页面骨架
css/app.css             样式
js/config.js            高德 Key / 安全密钥 / 站点配置
js/geo.js               几何与风险匹配（纯函数，可单测）
js/app.js               地图、搜索、路线、面板、本地存储
sw.js                   Service Worker
manifest.webmanifest    PWA 清单
data/cameras.json       摄像头数据（约 0.9MB）
data/version.json       数据版本
scripts/                数据清洗、图标生成、算法测试
```

## 已知边界（v0.1）

- 路线方案：高德 JS API `AMap.Driving` 目前只返回 1 条推荐路线，界面支持多方案展示但通常只有 1 条；需要多方案对比时可在 v0.2 接入高德 Web服务 API（需另申请 Web服务 Key，`alternative_route=3`）
- 没有实时语音/后台播报（v0.2）：当前需跳转高德 App 导航
- 本地反馈/历史/收藏只在本机浏览器，换设备/清缓存不保留（可在后续加导出/导入）
- 摄像头匹配是几何近似（距离 + 方向），不识别高架/辅路、禁行时段细则、摄像头实时状态
