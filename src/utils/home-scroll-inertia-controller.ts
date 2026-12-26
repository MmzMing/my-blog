import { gsap } from "gsap";
import { homeConfig } from "@/config";
import { scrollConsumedBy } from "@/utils/scroll-utils";

/** 滚轮 deltaMode 为「行」时的像素换算：浏览器默认 3 行约 96px，接近原生一格滚轮的距离 */
const LINE_SCROLL_PX = 32;
/** 惯性补间正在写滚动位置时，实际位置偏离补间值超过该像素即视为外部滚动接管 */
const EXTERNAL_SCROLL_TOLERANCE = 2;

/**
 * 桌面首页整页滚轮惯性滑行：拦截普通纵向滚轮，用 homeConfig.inertia 的统一时长与缓动
 * 把目标位置平滑推到 window.scrollY，与首屏内部时间线的惯性滑行一致。
 *
 * 边界约定：
 * - 只接管未被其他处理器 preventDefault 的普通纵向滚轮：封面翻牌、横向滑动手势、
 *   触控板不可取消惯性事件、Ctrl+滚轮缩放、内部可滚列表全部走各自原有逻辑。
 * - 补间运行中若实际 scrollY 偏离补间位置，说明是滚动条拖动、键盘、脚本定位或
 *   原生惯性接管，立即停掉补间并跟随真实位置，绝不和外部滚动争抢。
 */
export function mountHomeScrollInertia(): () => void {
	if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
		return () => undefined;
	}

	const { duration, ease } = homeConfig.inertia;
	const abortController = new AbortController();
	const { signal } = abortController;
	const state = { y: window.scrollY };
	let targetY = window.scrollY;
	let disposed = false;

	const applyScroll = (): void => {
		if (disposed) return;
		window.scrollTo(0, state.y);
	};

	const tween = gsap.to(state, {
		y: state.y,
		duration,
		ease,
		paused: true,
		onUpdate: applyScroll,
	});

	const handleWheel = (event: WheelEvent): void => {
		if (
			disposed ||
			event.defaultPrevented ||
			event.ctrlKey ||
			!event.cancelable ||
			scrollConsumedBy(event.target)
		)
			return;

		const absX = Math.abs(event.deltaX);
		const absY = Math.abs(event.deltaY);
		// 横向主导的手势（含 Shift+滚轮）留给原生横向或横向画卷处理
		if (absY === 0 || event.shiftKey || absX > absY) return;

		const unit =
			event.deltaMode === WheelEvent.DOM_DELTA_LINE
				? LINE_SCROLL_PX
				: event.deltaMode === WheelEvent.DOM_DELTA_PAGE
					? window.innerHeight
					: 1;
		event.preventDefault();

		if (!tween.isActive()) {
			state.y = window.scrollY;
			targetY = state.y;
		}
		const maxScroll = Math.max(
			0,
			document.documentElement.scrollHeight - window.innerHeight,
		);
		targetY = Math.min(maxScroll, Math.max(0, targetY + event.deltaY * unit));
		if (Math.abs(targetY - state.y) > 0.05) {
			tween.resetTo("y", targetY, state.y);
		}
	};

	const handleScroll = (): void => {
		if (disposed) return;
		if (
			tween.isActive() &&
			Math.abs(window.scrollY - state.y) > EXTERNAL_SCROLL_TOLERANCE
		) {
			// 外部滚动源介入：停掉补间，避免下一帧把页面拉回惯性目标位置
			tween.pause();
		}
		if (!tween.isActive()) {
			state.y = window.scrollY;
			targetY = state.y;
		}
	};

	window.addEventListener("wheel", handleWheel, {
		passive: false,
		signal,
	});
	window.addEventListener("scroll", handleScroll, {
		passive: true,
		signal,
	});

	return () => {
		if (disposed) return;
		disposed = true;
		abortController.abort();
		tween.kill();
	};
}
