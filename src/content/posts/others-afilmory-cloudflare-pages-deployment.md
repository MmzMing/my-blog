---
title: Afilmory项目 部署到 Cloudflare Pages：R2 存图 + Git 自动构建
image: ./assets/others-afilmory-cloudflare-pages-deployment.webp
description: 把 Afilmory 相册部署到 Cloudflare Pages，照片存 Cloudflare R2：域名规划、建桶与 CORS 配置、环境变量与自动构建。
tags: [Afilmory, Cloudflare, 部署]
category: 部署文档
published: 2026-12-01
draft: false
---


> [!NOTE] 提示
> 本文把 Afilmory 相册部署到 Cloudflare Pages，照片存 Cloudflare R2，代码推到 GitHub 后自动构建。方案全程零费用，适合个人摄影相册；免费额度、构建上限等会随平台政策变化，部署前建议核对官方文档。

::github{repo="Afilmory/afilmory"}

本项目已部署，可以前往 [https://gallery.mmzhiku.xyz/](https://gallery.mmzhiku.xyz/) 预览。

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

## 二、域名规划

**站点域名和图片域名必须是两个不同的主机名。**

| 用途 | 主机名 | 指向 | 是否要准备 |
|---|---|---|---|
| 站点 | gallery 子域名 | Cloudflare Pages | 要 |
| 图片 | img 子域名 | R2 桶 | 要 |
| 预览 | 自动生成的 pages.dev 地址 | 自动 | 不用 |

原因是 R2 的自定义域名会独占整个主机名，Pages 绑定自定义域名同样独占一个主机名，同一个主机名只能二选一。

域名规划有两种方式：

| 方式 | 说明 | 国内分线路 |
|---|---|---|
| A（本文默认） | 全部交给 Cloudflare | 不能 |
| B（国内加速） | 主域名留 DNSPod，图片域名交给 Cloudflare | 能 |

方式 B 在第十节展开。本文按方式 A 写：站点一个子域名、图片一个子域名，都在 Cloudflare DNS 里添加。

## 三、准备清单

| # | 需要的东西 | 从哪拿 |
|---|---|---|
| 1 | 注册域名 | 任意域名商 |
| 2 | 站点子域名 | Cloudflare DNS 里添加 |
| 3 | 图片子域名 | Cloudflare DNS 里添加 |
| 4 | Cloudflare Account ID | R2 页面右侧，或控制台 URL 里的那串字符 |
| 5 | R2 桶名 | 建桶时自定 |
| 6 | R2 公开域名 | 桶的 Custom Domains |
| 7 | R2 CORS 规则 | 桶的 CORS Policy |
| 8 | Access Key ID | R2 API Token 页面 |
| 9 | Secret Access Key | 同上（只显示一次） |
| 10 | Pages 项目 | Workers & Pages 里创建并连 Git |

## 四、Cloudflare 侧配置

### 1. 建桶并上传照片

1. 打开 Cloudflare 控制台，左侧进入 **R2 object storage**
2. **Create bucket**，Location 选 **Automatic**
3. 进桶 → **Objects** → **Upload**，先建 `photos/` 目录，把照片全部传进去，保持这一层目录结构不变：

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

桶 → **Settings** → **Custom Domains** → **Add**，填图片子域名，等状态变为 **Active**（一般几分钟；没变化就点 `...` → Retry connection）。

记下完整地址，结尾不带斜杠。前提是该域名的 NS 已指向 Cloudflare，且与 R2 在同一个账号。这里绑的是图片专用域名，不要填站点域名。

### 3. 配置 CORS

桶 → **Settings** → **CORS Policy** → **Add CORS policy**，粘贴：

```json
[
  {
    "AllowedOrigins": [
      "https://站点域名",
      "https://预览pages.dev地址"
    ],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["Content-Length", "Content-Type", "ETag"],
    "MaxAgeSeconds": 86400
  }
]
```

`AllowedOrigins` 填**站点域名**，不是图片域名。想先跑通可以写 `["*"]`，验证通过后再收紧。CORS 不配好，相册里点开大图会直接失败。

### 4. 创建 API Token

R2 首页 → **Manage R2 API Tokens** → **Create API token**：Token 名自定，Permissions 选 **Object Read & Write**，Specify bucket 选你的桶，TTL 留空。创建后立刻复制页面上的三个值：Access Key ID、Secret Access Key、S3 API endpoint。这些值刷新页面后不再显示，丢了只能重建 Token。

## 五、仓库文件配置

Afilmory 的部署配置分两个文件：`config.json` 是站点全局配置，`builder.config.ts` 是构建期配置。两者都必须进仓库，Cloudflare 构建时才能读到。

### 1. .gitignore

删掉对这两个文件的忽略：

```diff
- config.json
- builder.config.ts
```

### 2. config.json

`url` 改成你的站点地址，其余字段按需调整：

```json
{
  "name": "我的相册",
  "title": "我的相册",
  "description": "一个用 Afilmory 搭建的相册。",
  "url": "https://站点域名/",
  "accentColor": "#86c9ae",
  "viewer": {
    "regions": {
      "accentSource": "system",
      "labelPlacement": "edge"
    }
  },
  "author": {
    "name": "你的名字",
    "url": "https://github.com/你的用户名"
  },
  "social": {
    "github": "你的用户名",
    "twitter": ""
  },
  "map": ["maplibre"],
  "mapStyle": "builtin",
  "mapProjection": "mercator",
  "telemetry": {
    "vibeloft": false
  }
}
```

各字段职责：

- `name` / `title` / `description`：站点身份信息，用于标题与元描述
- `url`：站点规范地址，生成站内链接、sitemap、分享卡片的基准
- `accentColor`：主题强调色
- `viewer`：图片查看器，`accentSource` 让强调色跟随系统深浅，`labelPlacement` 控制区域标签放在边缘
- `author` / `social`：作者信息与社交账号
- `map` / `mapStyle` / `mapProjection`：地图模块，用 MapLibre 渲染、内置样式、墨卡托投影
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
- `customDomain`：图片公开域名
- `keepAlive` / `maxSockets` / `downloadConcurrency`：构建期下载照片的连接池与并发，照片多时能加快构建
- `processing`：构建期生成缩略图的并发度，以及是否开启 Live Photo 检测
- `observability`：构建日志里的进度与详细统计

本地想先跑构建，在仓库根目录建 `.env`：

```
R2_ACCOUNT_ID=你的Account ID
S3_BUCKET_NAME=你的桶名
S3_ACCESS_KEY_ID=你的Access Key ID
S3_SECRET_ACCESS_KEY=你的Secret Access Key
S3_CUSTOM_DOMAIN=https://图片域名
```

`.env` 已被 gitignore，不会进仓库；CI 里由平台环境变量注入。密钥不要写进 `config.json` 或 `builder.config.ts` 再提交。

## 六、推送 GitHub 并连接 Pages

### 1. 推仓库

```bash
cd 你的项目目录

git add .gitignore config.json builder.config.ts
git commit -m "chore: switch storage to cloudflare r2"
git remote add origin git@github.com:你的用户名/afilmory.git
git push -u origin main
```

### 2. 创建 Pages 项目

Cloudflare 控制台 → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**，授权 GitHub、选仓库、分支选 `main`。

构建配置：

| 配置项 | 值 |
|---|---|
| Framework preset | `react(Vite)` |
| Build command | `pnpm --filter @afilmory/web build` |
| Build output directory | `apps/web/dist` |
| Root directory | 留空 |

### 3. 配置环境变量

**Settings** → **Variables and Secrets** 里逐条添加，Production 和 Preview 都要加：

| 变量名 | 值 | 来源 |
|---|---|---|
| `R2_ACCOUNT_ID` | 账号 ID | 清单第 4 项 |
| `S3_BUCKET_NAME` | 桶名 | 建桶时定的 |
| `S3_ACCESS_KEY_ID` | Access Key ID | 清单第 8 项 |
| `S3_SECRET_ACCESS_KEY` | Secret Access Key | 清单第 9 项 |
| `S3_CUSTOM_DOMAIN` | 图片域名完整地址 | 绑图片域名那步 |
| `PNPM_VERSION` | `package.json` 里 `packageManager` 指定的版本 | 仓库 |

两个密钥用 **Secret** 类型，其余用 **Text**。

### 4. 部署并绑域名

点 **Save and Deploy**，首次构建约 3 到 6 分钟。构建完成后到项目 **Custom domains** 里绑定站点域名，等 SSL 生效。这里填站点域名，不要填图片域名。


## 七、日常维护

**加照片**：照片传进 R2 的 `photos/` 目录，然后触发一次空提交让 Pages 重建：

```bash
git commit --allow-empty -m "rebuild gallery"
git push
```

**改代码或改配置**：正常 `git push`，Pages 自动构建。这套推 Git 就上线的流程和本站其他部署方案思路一致

## 八、注意事项

1. **构建有 20 分钟上限**，每次构建都在全新环境重新生成全部缩略图。照片控制在 300 张以内比较稳；超过就改成本地 `pnpm --filter @afilmory/web build` 后手动上传 `apps/web/dist`。
2. **R2 自定义域名要求域名 NS 托管在 Cloudflare**。这条约束直接影响第十节的双线方案，先想清楚域名怎么分配再动手。
3. **配置文件进仓库后，密钥只能走环境变量**，不要把密钥写进文件再提交。

## 参考资料

- [Afilmory GitHub 仓库](https://github.com/afilmory/afilmory) — 官方仓库与自托管说明
- [Afilmory 官方文档](https://docs.afilmory.art) — 部署与配置文档
- [Cloudflare R2 文档](https://developers.cloudflare.com/r2/) — 对象存储与自定义域名
- [Cloudflare Pages 文档](https://developers.cloudflare.com/pages/) — Git 连接与构建配置
