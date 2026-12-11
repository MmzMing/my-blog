---
title: Afilmory项目 部署到 CF：R2 存图 + 静态部署
image: ./assets/others-afilmory-cloudflare-pages-deployment.webp
description: 把 Afilmory 相册静态部署到 Cloudflare Pages，照片存 Cloudflare R2：域名与环境变量、建桶与 CORS、构建配置，以及国内 EdgeOne 加速 R2 的分流方案。
tags: [Afilmory, Cloudflare, 部署]
category: 部署文档
published: 2026-12-01
draft: false
---

> [!NOTE] 提示
> 本文把 Afilmory 相册部署到 Cloudflare Pages，照片存 Cloudflare R2，代码推到 GitHub 后自动构建，全程零费用。文中统一用 `example.com` 作站点域名、`example.net` 作图片域名，实际操作时换成自己的域名即可。

::github{repo="Afilmory/afilmory"}

本项目已部署，可以前往 [https://gallery.mmzhiku.xyz/](https://gallery.mmzhiku.xyz/) 预览。

![相册预览](./image/others-afilmory-cloudflare-pages-deployment.assets/others-afilmory-cloudflare-pages-deployment-20261211173900.webp)

## 一、方案总览

先给结论：代码跑在 Cloudflare Pages，照片放在 Cloudflare R2，改代码或加照片后推一次 Git 就自动重建，不需要手动传文件。

```
浏览器
  │ 访问站点
  ▼
Cloudflare Pages（相册站点、构建产物）
  │ 读取照片（S3 兼容协议）
  ▼
Cloudflare R2（原图与缩略图，绑独立图片域名）
  │
Git 推送 → 自动构建 → 重新生成 manifest 与缩略图
```

两个关键分工：

| 组件 | 角色 | 说明 |
|---|---|---|
| Cloudflare Pages | 站点 | 拉 GitHub 仓库构建，托管相册前端 |
| Cloudflare R2 | 存储 | 对象存储，兼容 S3 协议，照片的仓库 |

选这套方案的原因：Pages 和 R2 同在一个 Cloudflare 账号下，域名解析、证书都由平台托管，零费用；R2 兼容 S3，Afilmory 的存储层直接对接，不需要额外适配。对象存储的访问控制原理见[对象存储与预签名 URL](/posts/projects-object-storage-presigned-url/)。

国内访问偏慢时，可以在图片前面加一层 EdgeOne：境内用户就近取图，境外仍由 Cloudflare 回源。这部分放在第六节，不影响前五节的部署主线。

## 二、准备清单

### 1. 域名规划

站点和图片各用一个主机名，分别放在两个域名下：

| 角色 | 示例 | 指向 | 什么时候要 |
|---|---|---|---|
| 站点 | `gallery.example.com` | Cloudflare Pages | 必须 |
| 图片 | `img.example.net` | R2 桶，或 EdgeOne | 必须 |
| 回源 | `origin-img.example.net` | R2 桶 | 用 EdgeOne 加速时 |

分开放有两个原因：R2 的自定义域名会独占整个主机名，Pages 绑定自定义域名同样独占一个主机名；做国内分流时站点域名要迁到 DNSPod，而 R2 的自定义域名必须留在 Cloudflare。

两条路线：

| 路线 | 站点 | 图片 | 适合 |
|---|---|---|---|
| A：全 Cloudflare（本文主线） | Pages | R2 自定义域名 | 先把站跑通 |
| B：国内加速（第六节） | Pages + EdgeOne | R2 + EdgeOne | 国内访客多 |

路线 B 会多出一个"回源"主机名：`img` 给用户看，`origin-img` 只给 EdgeOne 回源，不对外宣传。

### 2. 环境变量准备

构建和部署一共用到 6 个变量，先列清楚，后面按表填：

| 变量 | 用途 | 从哪拿 |
|---|---|---|
| `R2_ACCOUNT_ID` | 拼 R2 的 S3 入口地址 | R2 概览页右侧，或控制台 URL 里的那串字符 |
| `S3_BUCKET_NAME` | 桶名 | 建桶时自定（第三节） |
| `S3_ACCESS_KEY_ID` | 读写 R2 的 Access Key | 第三节创建 API 令牌 |
| `S3_SECRET_ACCESS_KEY` | 同上，只显示一次 | 同上 |
| `S3_CUSTOM_DOMAIN` | 对外图片地址，结尾不带斜杠 | 第三节绑定图片域名 |
| `PNPM_VERSION` | 构建用的 pnpm 版本 | 仓库 `package.json` 的 `packageManager` |

本地想先跑构建，在仓库根目录建 `.env`：

```bash
R2_ACCOUNT_ID=你的Account ID
S3_BUCKET_NAME=你的桶名
S3_ACCESS_KEY_ID=你的Access Key ID
S3_SECRET_ACCESS_KEY=你的Secret Access Key
S3_CUSTOM_DOMAIN=https://img.example.net
```

`.env` 已被 gitignore，不会进仓库；线上构建由 Pages 的环境变量注入，两个密钥用 Secret 类型。密钥只走环境变量，`config.json` 和 `builder.config.ts` 里不出现明文。

## 三、R2 设置

### 1. 建桶并上传照片

1. 打开 Cloudflare 控制台，左侧进入 **R2 对象存储**
2. **创建存储桶**，位置选 **自动**
3. 进桶 → **对象** → **上传**，先建 `photos/` 目录，把照片全部传进去，保持这一层目录结构不变：

```
桶名/
└── photos/
    ├── a.jpg
    └── b.jpg
```

照片超过 100 张建议用 rclone 批量传：

```bash
rclone config
# Storage 选 s3，provider 选 Cloudflare
# 填入 Access Key ID、Secret Access Key
# endpoint: https://<Account ID>.r2.cloudflarestorage.com
# region: auto

rclone copy "本地照片目录" 桶名/photos --progress --transfers 8
```

### 2. 绑定图片域名

桶 → **设置** → **自定义域** → **添加**，填主机名，等状态变为 **Active**（一般几分钟；没变化就点 `...` → 重试连接）。

- 走路线 A：填 `img.example.net`，它既是回源地址也是对外地址。
- 走路线 B：填 `origin-img.example.net`，只做回源；`img` 留给第六节的 EdgeOne。

R2 绑定自定义域名的前提是：这个主机名所在的域名已经以 zone 形式加进 Cloudflare，并且和桶在同一个账号。

### 3. 配置 CORS

桶 → **设置** → **CORS 策略** → **添加 CORS 策略**，粘贴：

```json
[
  {
    "AllowedOrigins": [
      "https://gallery.example.com",
      "https://afilmory.pages.dev"
    ],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["Content-Length", "Content-Type", "ETag"],
    "MaxAgeSeconds": 86400
  }
]
```

浏览器从站点域名读取图片时会做跨域检查，`AllowedOrigins` 要填**站点域名**（以及 Pages 的预览域名），不是图片域名。想先跑通可以写 `["*"]`，验证通过后再收紧到具体域名。

### 4. 创建 API 令牌

R2 首页 → **管理 R2 API 令牌** → **创建 API 令牌**：名称自定，权限选 **对象读取和写入**，指定存储桶选你的桶，TTL 留空。创建后立刻复制页面上的三个值：Access Key ID、Secret Access Key、S3 API endpoint。这三个值只在创建时显示一次，刷新后需要重新生成令牌。

## 四、更改配置

Afilmory 的部署配置分两个文件：`config.json` 是站点全局配置，`builder.config.ts` 是构建期配置。两者都必须进仓库，Cloudflare 构建时才能读到。

### 1. .gitignore

删掉对这两个文件的忽略：

```diff
- config.json
- builder.config.ts
```

### 2. config.json

这份配置里会出现三个域名位置：`url` 填站点域名，`author.avatar` 和 `beian.police.icon` 可以放图片域名。图片本身的主机名不在这个文件里，由构建配置的 `customDomain` 决定。

```json
{
  "name": "我的相册",
  "title": "我的相册",
  "description": "一个用 Afilmory 搭建的相册。",
  "url": "https://gallery.example.com/",
  "accentColor": "#86c9ae",
  "viewer": {
    "regions": {
      "accentSource": "system",
      "labelPlacement": "edge"
    }
  },
  "author": {
    "name": "你的名字",
    "url": "https://github.com/你的用户名",
    "avatar": "https://img.example.net/avatar.png"
  },
  "social": {
    "github": "你的用户名",
    "twitter": ""
  },
  "feed": {
    "folo": {
      "challenge": {
        "feedId": "",
        "userId": ""
      }
    }
  },
  "map": ["maplibre"],
  "mapStyle": "builtin",
  "mapProjection": "mercator",
  "beian": {
    "icp": {
      "enabled": false,
      "number": "XICP备xxxxxxxx号",
      "link": "https://beian.miit.gov.cn/"
    },
    "police": {
      "enabled": false,
      "number": "X公网安备xxxxxxxxxxxxxx号",
      "code": "xxxxxxxxxxxxxx",
      "icon": "https://img.example.net/beian.png"
    }
  },
  "telemetry": {
    "vibeloft": false
  }
}
```

各字段职责：

- `name` / `title` / `description`：站点身份信息，用于标题与元描述
- `url`：站点规范地址，填站点域名，生成站内链接、sitemap、分享卡片的基准
- `accentColor`：主题强调色
- `viewer`：图片查看器，`accentSource` 让强调色跟随系统深浅，`labelPlacement` 控制区域标签放在边缘
- `author`：作者信息，`url` 是个人主页，`avatar` 是头像地址，放在图片域名下即可
- `social`：社交账号，只填用户名，不带域名
- `feed.folo.challenge`：Folo 订阅校验用的 `feedId` / `userId`，不用就留空
- `map` / `mapStyle` / `mapProjection`：地图模块，用 MapLibre 渲染、内置样式、墨卡托投影
- `beian`：ICP 备案与公安备案信息，`enabled` 为 `false` 时不展示；`icp.link` 指向工信部备案系统，`police.icon` 是备案图标地址，同样可以放在图片域名下
- `telemetry`：遥测开关，`false` 即关闭外部统计上报

### 3. builder.config.ts

```ts
import { fileURLToPath } from 'node:url'

import { defineBuilderConfig } from '@afilmory/builder'
import { config as loadEnv } from 'dotenv'

loadEnv({ path: fileURLToPath(new URL('.env', import.meta.url)), quiet: true })

export default defineBuilderConfig(() => ({
  storage: {
    provider: 's3',
    bucket: process.env.S3_BUCKET_NAME!,
    region: 'auto',
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    accessKeyId: process.env.S3_ACCESS_KEY_ID!,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
    customDomain: process.env.S3_CUSTOM_DOMAIN,
    prefix: '',
    maxFileLimit: 2000,
    keepAlive: true,
    maxSockets: 32,
    downloadConcurrency: 8,
  },
  system: {
    processing: {
      defaultConcurrency: 6,
      enableLivePhotoDetection: true,
    },
    observability: {
      showProgress: true,
      showDetailedStats: true,
    },
  },
}))
```

要点：

- `provider: 's3'`：R2 兼容 S3 协议，存储层直接对接
- `endpoint`：用账号 ID 拼出 R2 的 S3 入口地址，账号 ID 从环境变量读，不硬编码在文件里
- `accessKeyId` / `secretAccessKey`：密钥只从环境变量读，不写进文件
- `customDomain`：对外图片域名，生成图片 URL 用；EdgeOne 加速时仍填 `img` 那一层
- `keepAlive` / `maxSockets` / `downloadConcurrency`：构建期下载照片的连接池与并发，照片多时能加快构建
- `processing`：构建期生成缩略图的并发度，以及是否开启 Live Photo 检测
- `observability`：构建日志里的进度与详细统计

变量含义见第二节的表，本地调试时放进根目录的 `.env`，CI 里由平台注入。

## 五、部署

### 1. 推仓库

```bash
git add .gitignore config.json builder.config.ts
git commit -m "chore: switch storage to cloudflare r2"
git push
```

### 2. 创建 Pages 项目

Cloudflare 控制台 → **Workers 和 Pages** → **创建** → **Pages** → **连接到 Git**，授权 GitHub、选仓库、分支选 `main`。

构建配置：

| 配置项 | 值 |
|---|---|
| 框架预设 | `react(Vite)` |
| 构建命令 | `pnpm --filter @afilmory/web build` |
| 构建输出目录 | `apps/web/dist` |
| 根目录 | 留空 |

### 3. 填环境变量

**设置** → **变量和密钥** 里逐条添加，Production 和 Preview 都要加：

| 变量名 | 值 | 来源 |
|---|---|---|
| `R2_ACCOUNT_ID` | 账号 ID | 第二节表 |
| `S3_BUCKET_NAME` | 桶名 | 建桶时定的 |
| `S3_ACCESS_KEY_ID` | Access Key ID | 第三节 API 令牌 |
| `S3_SECRET_ACCESS_KEY` | Secret Access Key | 同上 |
| `S3_CUSTOM_DOMAIN` | 对外图片地址 | 第三节绑域名 |
| `PNPM_VERSION` | `package.json` 里的版本 | 仓库 |

两个密钥用 **Secret** 类型，其余用 **Text**。

### 4. 部署并绑域名

点 **保存并部署**，首次构建约 3 到 6 分钟。构建完成后到项目 **自定义域** 里绑定站点域名 `gallery.example.com`，等 SSL 生效。

每次构建都会在全新环境里重新生成全部缩略图，Pages 单次构建上限是 20 分钟。照片控制在 300 张以内，构建时间比较从容；照片更多时，改成本地执行 `pnpm --filter @afilmory/web build`，再把 `apps/web/dist` 直接上传。

## 六、分流加速：国内 EdgeOne、国外 Cloudflare

站点和图片默认都走 Cloudflare。国内访客多时，把解析按线路分开：境内走 EdgeOne，境外仍走 Cloudflare，图片则由 EdgeOne 回源 R2。

### 1. EdgeOne 部署站点

1. 控制台 → **新增站点**，主域名填 `example.com`，套餐选免费版，加速区域按备案情况选"全球可用区"或"全球可用区（不含中国大陆）"，接入模式选 **CNAME**
2. 按提示在 DNS 里加一条 TXT 记录，完成域名归属权校验
3. **域名管理** → **添加域名**：加速域名填 `gallery`，源站类型选 IP/域名，源站地址填 `afilmory.pages.dev`，回源 HOST 选**使用源站域名**
4. 证书在 DNSPod 申请：DNSPod 控制台 → **SSL 证书** → 申请免费证书，域名填 `gallery.example.com`，按提示完成 DNS 验证
5. 签发后回到 EdgeOne **域名管理** → **HTTPS**，证书来源选**托管证书**，选中刚签发的那张，部署
6. 记下这条域名的 CNAME 地址，形如 `gallery.example.com.eo.dnse2.com`

### 2. EdgeOne 加速 R2

1. **域名管理** → **添加域名**：加速域名填 `img`，源站类型选**对象存储源站 → S3 兼容**，源站地址填 `origin-img.example.net`，私有访问授权关闭，回源 HOST 选**使用源站域名**
2. 证书同样走 DNSPod：先申请 `img.example.net` 的证书，再到 EdgeOne 的 **HTTPS** 里选**托管证书**部署
3. **站点加速** → **规则引擎**：匹配 `img` 下全部请求，缓存 TTL 设 30 天
4. 跨域头保持 R2 那一份，不在 EdgeOne 上重复添加

R2 按请求的 Host 头找桶，回源 HOST 必须落在 `origin-img` 上，填加速域名会找不到对应的桶。

### 3. DNSPod 分线路

站点域名 `example.com` 的解析放在 DNSPod，加两条记录：

| 主机记录 | 线路 | 类型 | 记录值 |
|---|---|---|---|
| `gallery` | 境内 | CNAME | `gallery.example.com.eo.dnse2.com` |
| `gallery` | 默认 | CNAME | `afilmory.pages.dev` |

"默认"线路就是没匹配到其它线路时用的，境外访客落到这一条。图片域名 `example.net` 还在 Cloudflare，加一条 CNAME：`img` → `img.example.net.eo.dnse2.com`，代理状态选**仅 DNS**。

### 4. 验证

- `nslookup gallery.example.com`：境内出口解析到 EdgeOne 节点，境外出口解析到 `pages.dev`
- `nslookup img.example.net`：解析到 EdgeOne 节点
- 打开一张原图，响应头带缓存命中标记

### 5. 效果

![ITDOG 全国测速：全部节点平均 25ms](./image/others-afilmory-cloudflare-pages-deployment.assets/others-afilmory-cloudflare-pages-deployment-20261211174000.webp)

境内 335 个监测点没有一个超时，地图全绿，全部节点平均 25ms；境外访客由 Cloudflare 就近响应，同样没有超时节点。

落到体感上，同一张原图加速前要 6 秒左右才能显示完整，加速后 0.5 秒就加载完毕。

## 七、日常维护

**加照片**：照片传进 R2 的 `photos/` 目录，然后触发一次空提交让 Pages 重建：

```bash
git commit --allow-empty -m "rebuild gallery"
git push
```

用了 EdgeOne 的话，重建后顺手刷新一下图片缓存，让新缩略图和原图一起生效。

**改代码或改配置**：正常 `git push`，Pages 自动构建。这套推 Git 就上线的流程和本站其他部署方案思路一致。

## 参考资料

- [Afilmory GitHub 仓库](https://github.com/afilmory/afilmory) — 官方仓库与自托管说明
- [Afilmory 官方文档](https://docs.afilmory.art) — 部署与配置文档
- [Cloudflare R2 文档](https://developers.cloudflare.com/r2/) — 对象存储与自定义域名
- [Cloudflare Pages 文档](https://developers.cloudflare.com/pages/) — Git 连接与构建配置
- [Cloudflare Pages 自定义域名](https://developers.cloudflare.com/pages/configuration/custom-domains/) — 子域用第三方 DNS 的 CNAME 接入
- [EdgeOne 添加加速域名](https://cloud.tencent.com/document/product/1552/70824) — 源站类型、回源 HOST 与备案要求
