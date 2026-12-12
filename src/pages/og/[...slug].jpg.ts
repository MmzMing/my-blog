/**
 * 文章社交分享图（og:image）端点。
 *
 * 输出的就是**文章封面本身**，只是构建期统一归一化成 1200×630 的 JPEG：
 * 平台抓取器只需要一张 1.91:1 的位图，不会被二次裁切；任意宽高比、任意格式的
 * 封面都在这里适配，因此 frontmatter 里的封面不必迁就 OG 尺寸。
 *
 * 归一化策略见 GET：封面完整居中，四周用同图的模糊放大版本铺满，
 * 不裁掉画面内容（正文页封面通常接近 1:1 插画，硬裁会切掉主体）。
 *
 * 选 JPEG 而非 PNG：封面是照片类内容，无损 PNG 动辄 1MB 以上，国内抓取器
 * 拉取慢、易超时；JPEG 质量 82 通常只有一两百 KB。
 *
 * 页面里展示的封面走 src/utils/cover-image.ts 的独立管线（Astro 转码 + 响应式
 * + LQIP），与本端点只共用 frontmatter 的 image 字段，改这里不影响页面封面。
 *
 * 取图优先级：
 * 1. image 为本地相对路径（`./assets/x.webp`）→ src 下对应文件
 * 2. image 以 `/` 开头 → public 下文件
 * 3. image 为 http(s) → 构建期抓取
 * 4. 无 image / image 为 "api" / 上述读取失败 → DEFAULT_COVER_IMAGE
 *    随机封面是运行时 API，构建期拿不到稳定结果，一律用站点默认图。
 */

import type { CollectionEntry } from "astro:content";
import { getCollection } from "astro:content";
import * as fs from "node:fs/promises";
import path from "node:path";
import type { APIContext, GetStaticPaths } from "astro";
import sharp from "sharp";
import { siteConfig } from "@/config";
import { getFileDirFromPath, removeFileExtension } from "@/utils/url-utils";

export const prerender = true;

const OG_WIDTH = 1200;
const OG_HEIGHT = 630;
const JPEG_QUALITY = 85;

/**
 * 没有可用封面时 OG 图使用的站点默认图（public 下的路径）。
 * 只服务本端点；站点结构化数据用的 siteConfig.defaultOgImage 是另一回事，
 * 两者互不影响。换图改这一行即可。
 */
const DEFAULT_COVER_IMAGE = "/assets/images/example.webp";

type PostEntry = CollectionEntry<"posts"> | null;

export const getStaticPaths: GetStaticPaths = async () => {
	if (!siteConfig.generateOgImages) {
		return [];
	}

	const collected = await getCollection("posts");
	const publishedPosts = collected.filter((post) => !post.data.draft);

	return [
		// 非文章页（首页 / 归档 / 枢纽页）的兜底图：同一套裁剪，保证 1.91:1
		{ params: { slug: "default" }, props: { post: null } },
		...publishedPosts.map((post) => ({
			params: { slug: removeFileExtension(post.id) },
			props: { post },
		})),
	];
};

/** 整次构建只读一次默认图 */
let defaultCoverTask: Promise<Buffer> | null = null;

function loadDefaultCover(): Promise<Buffer> {
	defaultCoverTask ??= fs.readFile(path.join("public", DEFAULT_COVER_IMAGE));
	return defaultCoverTask;
}

/**
 * 把 frontmatter 的 image 读成原始字节。
 * 远程图与文件缺失都只影响这一篇文章，返回 null 由调用方退回默认图。
 */
async function readCoverBytes(
	image: string,
	post: PostEntry,
): Promise<Buffer | null> {
	try {
		if (/^https?:\/\//i.test(image)) {
			const response = await fetch(image);
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`);
			}
			return Buffer.from(await response.arrayBuffer());
		}

		// 与 cover-image.ts 的 loadLocalImage 保持同一套路径推导：
		// filePath 是相对项目根的 "src/content/posts/x.mdx"，取其目录再拼 image
		const filePath = image.startsWith("/")
			? path.join("public", image)
			: path.join(
					"src",
					getFileDirFromPath(post?.filePath ?? ""),
					image.replace(/^\.\//, ""),
				);
		return await fs.readFile(filePath);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		console.warn(`[OG] 封面 "${image}" 读取失败，改用站点默认图：${reason}`);
		return null;
	}
}

async function resolveCoverBytes(post: PostEntry): Promise<Buffer> {
	const image = post?.data.image.trim() ?? "";
	// "api" 是随机封面标记：运行时才确定图片，构建期不可能稳定复现
	if (image && image !== "api") {
		const bytes = await readCoverBytes(image, post);
		if (bytes) {
			return bytes;
		}
	}
	return loadDefaultCover();
}

export async function GET({
	props,
}: APIContext<{ post: PostEntry }>): Promise<Response> {
	const source = await resolveCoverBytes(props.post);

	// 无参 rotate 按 EXIF 摆正手机拍摄的封面，否则会横躺
	const upright = await sharp(source).rotate().toBuffer();

	// 封面多为 1:1 插画，直接按 1.91:1 硬裁会切掉近一半画面。改成：
	// 同图放大铺满 + 高斯模糊压暗做底，原图完整居中盖在上面。
	// 这样任何尺寸的封面都能填满画布且内容不丢，接近 1.91:1 的封面则等于原图直接铺满。
	const background = await sharp(upright)
		.resize(OG_WIDTH, OG_HEIGHT, { fit: "cover" })
		.blur(32)
		.modulate({ brightness: 0.45 })
		.toBuffer();

	const foreground = await sharp(upright)
		.resize(OG_WIDTH, OG_HEIGHT, { fit: "inside" })
		.toBuffer();

	const output = await sharp(background)
		.composite([{ input: foreground, gravity: "center" }])
		// progressive 让移动端首屏先出低清轮廓；质量 85 给平台二次压缩留余量
		.jpeg({ quality: JPEG_QUALITY, mozjpeg: true, progressive: true })
		.toBuffer();

	return new Response(new Uint8Array(output), {
		headers: {
			"Content-Type": "image/jpeg",
			"Cache-Control": "public, max-age=31536000, immutable",
		},
	});
}
