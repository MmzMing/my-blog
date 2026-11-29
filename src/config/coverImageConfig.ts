import type { CoverImageConfig } from "../types/config";

/**
 * 文章封面图配置
 *
 * enableInPost - 是否在文章详情页显示封面图
 *
 * 随机封面图使用说明：
 * 1. 文章 image 字段留空或设为 "api" 即可使用随机图功能
 * 2. 系统会依次尝试所有配置的 API，全部失败后使用兜底默认图片
 * 3. fallback 只服务于随机图：随机图关闭后它不生效，此时没写 image 的文章
 *    直接不渲染封面区域，不再统一套一张兜底图
 *
 * // 文章 Frontmatter 示例：
 * ---
 * title: 文章标题
 * image: ./assets/cover.webp   # 相对文章的本地图，构建期会转码为统一尺寸
 * ---
 */
export const coverImageConfig: CoverImageConfig = {
	// 是否在文章详情页显示封面图
	enableInPost: true,

	randomCoverImage: {
		// 随机封面图功能开关
		enable: false,
		// 封面图API列表
		apis: [
			"https://t.alcy.cc/pc",
			"https://www.dmoe.cc/random.php",
			"https://uapis.cn/api/v1/random/image?category=acg&type=pc",
		],
		// API失败时的回退图片路径（以/开头的public目录路径），仅在 enable 为 true 时生效。
		// 只服务于随机封面图，与 siteConfig.defaultOgImage（SEO 结构化数据用的站点默认 OG 图）是两回事
		fallback: "/assets/images/aut-master.webp",
		// 是否显示封面加载动画
		showLoading: true,
	},
};
