# 阿瓦隆 · Avalon

零构建依赖的《抵抗组织：阿瓦隆》网页联机与面杀发牌助手，面向桌面端和手机微信内置浏览器优化，支持 **5–10 人**。

## 功能特性

- **完整线上局模式**：完整覆盖官方 5–10 人任务人数、7 人以上第 4 轮双败保护、连续 5 次组队否决红方胜、全员同步亮票、任务匿名出牌、湖中女神查验与最终刺杀梅林，内置完整组队/投票历史矩阵。
- **面杀发牌助手模式**：还原经典微信发牌体验并升级——手机扫码或输入 6 位房间号即可入座，每人查看带防偷窥遮罩的身份卡与专属视野，房主可随时发起匿名任务出牌或一键亮牌复盘。
- **单机传阅发牌器（离线可用）**：无需任何后端或网络，单台手机轮流传阅即可完成 5–10 人发牌与视野展示。
- **服务端权威防作弊**：所有隐藏身份、视野、湖中女神私密查验与匿名任务票均在服务端隔离裁剪，前端抓包不会泄露他人底牌。

## 本地试玩与局域网联机

需要 Node.js 22 或更新版本，无需 `npm install`：

```sh
cd /Users/bytedance/workspace/game/avalon
node server.mjs
```

浏览器打开 [http://127.0.0.1:8767](http://127.0.0.1:8767) 即可创建房间（多开几个无痕/隐私标签页即可模拟多人完整测试）。

同一 Wi‑Fi 下邀请朋友用手机加入（Mac `en0` 网卡示例）：

```sh
cd /Users/bytedance/workspace/game/avalon
avalon_ip=$(ipconfig getifaddr en0)
BIND_HOST=0.0.0.0 PUBLIC_ORIGIN="http://$avalon_ip:8767" node server.mjs
```

## 部署公网房间服务（Cloudflare Workers Free 免费档）

本服务使用 SQLite 版 Durable Objects，完全支持 Cloudflare **Workers Free 永久免费档**，部署后 7×24 小时云端运行，无需本机开机。

### 方式一：本机一键部署（最省事）

```sh
cd /Users/bytedance/workspace/game/avalon
npx wrangler@4 login
npx wrangler@4 deploy
```

部署完成后终端会输出公网地址，例如 `https://avalon-rooms.<你的子域>.workers.dev`。

### 方式二：GitHub Actions 自动部署

在游戏源码仓库的 **Settings → Secrets and variables → Actions → Secrets** 中配置 `CLOUDFLARE_ACCOUNT_ID` 和 `CLOUDFLARE_API_TOKEN`（使用 `Edit Cloudflare Workers` 模板），然后手动运行 **Deploy Avalon room server** 工作流即可。

## 接入个人主页 Play Hub

1. 将本目录推送到独立仓库（例如 `ZQPei/avalon`）。
2. 在 `ZQPei/game` 仓库的 Actions Variables 中新增 `AVALON_ROOM_SERVER`，填入部署得到的 `https://avalon-rooms.<你的子域>.workers.dev`。
3. 运行 `ZQPei/game` 的 **Deploy game catalog** 工作流，即可通过 `https://zqpei.github.io/game/avalon/` 随时与好友公网联机。

## 运行测试

```sh
cd /Users/bytedance/workspace/game/avalon
node --test
```
