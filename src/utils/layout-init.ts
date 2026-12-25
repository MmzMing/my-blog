/**
 * Layout 客户端初始化编排 —— 全站「非页面级」客户端行为的唯一入口。
 *
 * 这里只负责编排，不写具体实现：常驻控制器的安装、Swup 切页钩子的注册、
 * 以及跨导航要重跑的容器内增强。想知道某个行为什么时候跑，看这一个文件就够。
 *
 * 页面级组件默认**不要**加到这里 —— 它们各自在自己的 `<script>` 里用
 * [swup-lifecycle.ts](./swup-lifecycle.ts) 的 `definePageIsland` 登记，
 * 这样组件被删掉时其生命周期也一起消失，不会在这里留下悬空调用。
 * 例外：页面脚本最终落在 Swup 容器外、导航时不会执行，登记只能放在始终加载的这里。
 *
 * 从 `Layout.astro` 迁出的依据是 CLAUDE.md 5.7：客户端行为写成 `src/utils/` 下的纯 TS 模块，
 * 由组件 `<script>` 导入，不把逻辑内联进组件。
 */

import { SYSTEM_MODE } from "@constants/constants";
import { ArticleTocPanelRuntime } from "@/utils/article-toc-panel-controller";
import { restoreWalineLoginFromUrl } from "@/utils/comment-api";
import { scheduleContentOverflowEnhancements } from "@/utils/content-overflow";
import { installDialogPresenceController } from "@/utils/dialog-presence-controller";
import { installExternalLinkTooltipController } from "@/utils/external-link-tooltip-controller";
import { mountGalleryDetail } from "@/utils/gallery-detail-controller";
import { installLazyCollapsibleCodeController } from "@/utils/lazy-collapsible-code-controller";
import { scheduleMermaidLabelFit } from "@/utils/mermaid-label-fit";
import { initPageLoader } from "@/utils/page-loader-controller.js";
import {
	getStoredTheme,
	setupSystemThemeListener,
} from "@/utils/setting-utils";
import { installSwupCssPrefetch } from "@/utils/swup-css-prefetch";
import {
	definePageIsland,
	definePersistentIsland,
} from "@/utils/swup-lifecycle";
import { setupSwupTransitions } from "@/utils/swup-transitions";

/** 加密文章解密后正文才插入，需要补跑一次内容增强 */
const DECRYPT_RESCAN_DELAY = 200;

let galleryDetailCleanup: (() => void) | undefined;

export function initLayout(): void {
	// 超长代码块的懒折叠：事件委托挂在 document 上，装一次就够
	definePersistentIsland(
		"layout:lazy-collapsible-code",
		installLazyCollapsibleCodeController,
	);

	// 正文外链的跳转提示：同样是 document 级事件委托
	definePersistentIsland(
		"layout:external-link-tooltip",
		installExternalLinkTooltipController,
	);

	// 文章右侧大纲面板：运行时内部已按页面级孤岛登记，这里只负责创建它
	definePersistentIsland("layout:article-toc-panel", () => {
		window.__articleTocPanelRuntime = new ArticleTocPanelRuntime();
		window.__articleTocPanelRuntime.start();
	});

	// 进度条、回顶、主题校正、侧边栏显隐
	definePersistentIsland("layout:swup-transition", setupSwupTransitions);

	// 首屏 inline 脚本只按系统偏好设了初始外观；默认就是跟随系统时，
	// 这里补上监听，之后系统切换深浅色页面才会跟着变
	definePersistentIsland("layout:system-theme", () => {
		if (getStoredTheme() === SYSTEM_MODE) setupSystemThemeListener();
	});

	// 从 Waline 登录页带 ?token= 回到博客时（弹窗内的 OAuth / 管理员回跳、移动端整页跳转），
	// 文章评论是 client:visible 懒水合，先在布局层完成校验并落盘登录态、清掉地址栏 token，
	// 不依赖评论区滚入视口；弹窗场景还会顺带把登录结果回传 opener 并关闭自己。
	// 校验失败只清理参数，组件挂载后会按未登录状态展示
	definePersistentIsland("layout:waline-login-return", () => {
		void restoreWalineLoginFromUrl().catch(() => {});
	});

	// hover 预载时顺带预取目标页 CSS，消除按页拆包后 Swup 首访的串行样式表等待
	definePersistentIsland("layout:swup-css-prefetch", installSwupCssPrefetch);

	// 首屏加载页
	definePersistentIsland("layout:page-loader", () => {
		initPageLoader();
	});

	// 共用 .privacy-* 外壳的弹窗从触发按钮放大滑入（公告 / 站点协议 / 留言板），
	// document 捕获监听 + showModal 包装都是全站一次性安装
	definePersistentIsland(
		"layout:dialog-presence",
		installDialogPresenceController,
	);

	// 正文里的 KaTeX 公式与宽表格包裹：容器内的东西，随导航重跑
	definePageIsland({
		name: "layout:content-overflow",
		mount: scheduleContentOverflowEnhancements,
	});

	// 构建期字体度量偏窄，用浏览器真实度量把 Mermaid 节点撑开
	definePageIsland({
		name: "layout:mermaid-label-fit",
		mount: scheduleMermaidLabelFit,
	});

	// 详情页脚本位于 Swup 容器之外，导航进入时不会执行，登记必须留在布局层。
	definePageIsland({
		name: "gallery-detail",
		match: () => !!document.querySelector("[data-gallery-detail]"),
		mount: () => {
			galleryDetailCleanup = mountGalleryDetail();
		},
		unmount: () => {
			galleryDetailCleanup?.();
			galleryDetailCleanup = undefined;
		},
	});

	definePersistentIsland("layout:decrypt-rescan", () => {
		document.addEventListener("password:decrypted", () => {
			setTimeout(scheduleContentOverflowEnhancements, DECRYPT_RESCAN_DELAY);
		});
	});
}
