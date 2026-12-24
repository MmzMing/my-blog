/**
 * 移动端首页顶部提示胶囊。
 *
 * 入场顺序：圆点亮起 → 胶囊展开 → 文案模糊浮入；关闭只走手动按钮：
 * 文案先淡出，胶囊再收成圆点，最后整颗淡出。时长与 home-mobile.css
 * 里的过渡值一一对应，改节奏时两边一起改。
 */

/** 对应圆点弹入动画的时长，结束后再接胶囊展开 */
const DOT_HOLD_MS = 220;
/** 100ms 文案淡出 + 200ms 胶囊收拢 */
const COLLAPSE_MS = 300;
const FADE_OUT_MS = 200;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function mountHomeMobileHint(root: HTMLElement): () => void {
	const hint = root.querySelector<HTMLElement>("[data-mobile-hint]");
	const closeButton =
		hint?.querySelector<HTMLButtonElement>("[data-hint-close]");
	if (!hint || !closeButton || hint.dataset.dismissed === "true") {
		return () => {};
	}

	const abortController = new AbortController();
	const { signal } = abortController;
	const reduceMotion = window.matchMedia(REDUCED_MOTION_QUERY).matches;
	const timers = new Set<number>();
	let isClosing = false;

	const delay = (callback: () => void, ms: number): void => {
		const timer = window.setTimeout(() => {
			timers.delete(timer);
			if (!signal.aborted) callback();
		}, ms);
		timers.add(timer);
	};
	const clearTimers = (): void => {
		timers.forEach((timer) => {
			window.clearTimeout(timer);
		});
		timers.clear();
	};
	const finishClose = (): void => {
		hint.hidden = true;
		hint.dataset.dismissed = "true";
		hint.classList.remove("is-open", "is-gone");
	};
	const close = (): void => {
		if (isClosing) return;
		isClosing = true;
		clearTimers();
		if (reduceMotion) {
			finishClose();
			return;
		}
		// 摘掉 is-open 让文案淡出、胶囊收拢（延时写在 CSS 里），
		// 等胶囊收成圆点后再挂 is-gone 淡出整颗。
		hint.classList.remove("is-open");
		delay(() => hint.classList.add("is-gone"), COLLAPSE_MS);
		delay(finishClose, COLLAPSE_MS + FADE_OUT_MS);
	};

	closeButton.addEventListener("click", close, { signal });
	hint.classList.remove("is-open", "is-gone");

	if (reduceMotion) {
		// 降级时直接显示终态，关闭也不做形变
		hint.classList.add("is-open");
		return () => {
			abortController.abort();
			clearTimers();
			if (hint.dataset.dismissed !== "true") {
				hint.classList.remove("is-open", "is-gone");
			}
		};
	}

	delay(() => hint.classList.add("is-open"), DOT_HOLD_MS);

	return () => {
		abortController.abort();
		clearTimers();
		if (hint.dataset.dismissed !== "true") {
			hint.classList.remove("is-open", "is-gone");
		}
	};
}
