import { onNavigation } from "@/utils/swup-lifecycle";

const DEFAULT_HIDE_DELAY = 0;
const DEFAULT_MAX_WAIT = 8000;
/** waitForPageLoaderHidden 的兜底上限，比 DEFAULT_MAX_WAIT 更宽，正常路径不会走到 */
const DEFAULT_HIDDEN_WAIT = 10000;

/** 与 page-loader.css 的窄屏断点保持一致：低于这个宽度没有灵动岛，也没有落点 */
const LOADER_MIN_WIDTH = 1024;

/** 首屏进度权重：图片占大头，字体补齐尾巴，合起来是 1 */
const PROGRESS_SEED = 0.06;
const PROGRESS_IMAGES = 0.78;
const PROGRESS_FONTS = 0.16;

/* 进度推进的速度约束：真实进度是「一张张图片落地」的阶跃信号，
   直接跟它走就会一跳一跳。这里用速度上限把每次跳变摊成一段连续扫动：
   每秒最多推进 240%，即 0 → 100% 最快也要约 420ms 走完 */
const PROGRESS_MAX_SPEED = 2.4;
/** 目标停住时的最小爬行速度，避免环钉在同一个像素上像卡死 */
const PROGRESS_MIN_SPEED = 0.02;
/** 视觉值最多领先真实进度 3.5%，既保持一直在动，又不至于说谎 */
const PROGRESS_CREEP = 0.035;
/** 画满后停一下再退场，100% 才有「完成」的存在感 */
const PROGRESS_HOLD = 120;

/* 退场时序（ms）：环先模糊淡出 → 气泡化掉、只剩眼睛 → 眼睛飞行 → 背景在飞行途中淡掉 */
const EXIT_RING_DURATION = 420;
const EXIT_SURFACE_DURATION = 280;
const EXIT_FLIGHT_DELAY = 160;
const EXIT_FLIGHT_DURATION = 620;
/** 落位前最后这段眼睛淡出：灵动岛那边的眼是逐帧眨眼 / 追指针的活表情，
    落位那一刻不可能和静态帧完全重合，用淡出 + 岛上一侧的淡入兜住这点误差 */
const EXIT_EYES_FADE = 120;
const EXIT_BACKDROP_DELAY = 240;
const EXIT_BACKDROP_DURATION = 420;
/** 眼睛落位的那一刻收尾：解除 is-page-loading，把岛上的小形象放出来接手 */
const EXIT_TOTAL = EXIT_FLIGHT_DELAY + EXIT_FLIGHT_DURATION;

const FLIGHT_EASING = "cubic-bezier(0.32, 0.72, 0.29, 1)";

/** 环退场关键帧：CSS 的 rotate(-90deg) 会被动画的 transform 覆盖，必须写进关键帧 */
const RING_EXIT_KEYFRAMES = [
	{ opacity: 1, filter: "blur(0px)", transform: "rotate(-90deg) scale(1)" },
	{ opacity: 0, filter: "blur(10px)", transform: "rotate(-90deg) scale(1.08)" },
];

export const LOADER_HIDDEN_EVENT = "firefly:page-loader-hidden";

/* ========== 通用工具 ========== */

function delay(ms) {
	if (ms <= 0) return Promise.resolve();
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, timeout) {
	return new Promise((resolve, reject) => {
		const timeoutId = setTimeout(resolve, timeout);
		promise.then(
			(value) => {
				clearTimeout(timeoutId);
				resolve(value);
			},
			(error) => {
				clearTimeout(timeoutId);
				reject(error);
			},
		);
	});
}

function dispatchDomEvent(documentRef, type, detail) {
	const CustomEventCtor = globalThis.CustomEvent;
	const event =
		typeof CustomEventCtor === "function"
			? new CustomEventCtor(type, { detail })
			: { type, detail };
	documentRef.dispatchEvent?.(event);
}

function isReducedMotion(windowRef) {
	return windowRef.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/* ========== 路径判断 ========== */

function isHomePath(pathname) {
	return pathname === "/" || pathname === "";
}

/* ========== 页面就绪检测 ========== */

const SWUP_SCOPES =
	"#swup-container, #left-sidebar-dynamic, #right-sidebar-dynamic";

function collectPendingImages(documentRef) {
	const containers = documentRef.querySelectorAll(SWUP_SCOPES);
	const scope = containers.length > 0 ? [...containers] : [documentRef];
	const images = scope.flatMap((container) => [
		...container.querySelectorAll("img"),
	]);
	return images.filter((image) => {
		// 跳过尚未进入视口的懒加载图片，避免它们阻塞加载页隐藏
		if (image.loading === "lazy" && !image.complete) return false;
		return !image.complete;
	});
}

function waitForImage(image) {
	return new Promise((resolve) => {
		image.addEventListener("load", resolve, { once: true });
		image.addEventListener("error", resolve, { once: true });
	});
}

/**
 * 首屏「必要资源」的加载进度：只算页面自身的图片与字体。
 * 外链统计、分享数据这类非必要请求不进这里，它们等加载页退场后再发。
 */
export function trackPageReadiness({
	document: documentRef = document,
	maxWait = DEFAULT_MAX_WAIT,
	onProgress,
} = {}) {
	const images = collectPendingImages(documentRef);
	const total = images.length;
	let loaded = 0;
	let fontsDone = false;
	let closed = false;

	const report = () => {
		if (closed || !onProgress) return;
		const imageRatio = total === 0 ? 1 : loaded / total;
		onProgress(
			PROGRESS_SEED +
				PROGRESS_IMAGES * imageRatio +
				(fontsDone ? PROGRESS_FONTS : 0),
		);
	};
	report();

	const imageSettled = Promise.all(
		images.map((image) =>
			waitForImage(image).then(() => {
				loaded += 1;
				report();
			}),
		),
	);
	const fontSettled = (documentRef.fonts?.ready ?? Promise.resolve()).then(
		() => {
			fontsDone = true;
			report();
		},
	);

	return withTimeout(Promise.all([imageSettled, fontSettled]), maxWait).then(
		() => {
			closed = true;
			onProgress?.(1);
		},
	);
}

/* ========== 环形进度绘制 ========== */

/**
 * 把「真实进度」画成视觉进度。
 *
 * 真实进度是阶跃信号（每张图落地 +1/total、字体就绪再 +16%），直接映射到
 * dashoffset 就会一跳一跳。这里做两件事：
 *   1. 比例控制（diff * 7）给出先快后慢的手感；
 *   2. 速度上限把每一次跳变摊成一段连续扫动 —— 无论目标从 6% 蹦到 84%，
 *      环都只会匀速扫过去，永远不会瞬移。
 */
function createProgressPainter({ ring, percent, window: windowRef }) {
	let shown = 0;
	let target = 0;
	let frame = 0;
	let last = 0;
	let paintedPercent = -1;

	const paint = () => {
		ring?.style.setProperty("--page-loader-progress", shown.toFixed(4));
		if (!percent) return;
		const value = Math.round(shown * 100);
		if (value === paintedPercent) return;
		paintedPercent = value;
		percent.textContent = `${value}%`;
	};

	const step = (now) => {
		const dt = Math.min(64, Math.max(8, now - last)) / 1000;
		last = now;
		// 没到 100% 之前最多领先真实进度 3.5%，并封顶在 99%：
		// 环和数字都不会在页面还没就绪时先报「100%」
		const ceiling = target >= 1 ? 1 : Math.min(0.99, target + PROGRESS_CREEP);
		const diff = ceiling - shown;
		if (diff <= 0) {
			frame = 0;
			return;
		}
		const speed = Math.min(
			PROGRESS_MAX_SPEED,
			Math.max(PROGRESS_MIN_SPEED, diff * 7),
		);
		shown = Math.min(ceiling, shown + speed * dt);
		paint();
		frame = shown < ceiling ? windowRef.requestAnimationFrame(step) : 0;
	};

	return {
		set(next) {
			const clamped = Math.max(0, Math.min(1, next));
			if (clamped <= target) return;
			target = clamped;
			if (frame) return;
			last = windowRef.performance?.now?.() ?? 0;
			frame = windowRef.requestAnimationFrame(step);
		},
		reset() {
			if (frame) windowRef.cancelAnimationFrame(frame);
			frame = 0;
			shown = 0;
			target = 0;
			paintedPercent = -1;
			paint();
		},
		/** 等视觉进度追平目标再退场，环不会在半空中被模糊掉 */
		whenSettled(timeout = 700) {
			const started = windowRef.performance?.now?.() ?? 0;
			return new Promise((resolve) => {
				// 用定时器轮询而不是 rAF：后台标签页里 rAF 不跑，
				// 纯靠 rAF 等进度会让加载页一直不消失
				const check = () => {
					const now = windowRef.performance?.now?.() ?? 0;
					if (shown >= target - 0.004 || now - started > timeout) {
						resolve();
						return;
					}
					windowRef.setTimeout(check, 60);
				};
				check();
			});
		},
	};
}

/* ========== DOM 状态应用 ========== */

/**
 * 灵动岛小形象的落点。
 *
 * 尺寸取小形象盒子（稳定），中心取两颗眼珠的中点 —— 岛上的眼会追着指针漂 ±5 单位、
 * 还会跟着呼吸上下跳，只取盒子中心会把这点漂移算漏，落位差几个像素，交接那一下
 * 看起来就是「抖」。
 */
function measureIslandPet(documentRef) {
	const island = documentRef.getElementById("dynamic-island");
	if (!island || island.getClientRects().length === 0) return null;

	const pet = island.querySelector("[data-di-pet]");
	const rect = pet?.getBoundingClientRect();
	const hasBox = Boolean(rect && rect.width >= 24 && rect.height >= 8);

	// 音乐面时页面面被 rotateX 翻到背面，眼珠的矩形不再可信
	if (hasBox && island.dataset.diFace !== "music") {
		const eyeL = island.querySelector("[data-di-pet-eye-l]");
		const eyeR = island.querySelector("[data-di-pet-eye-r]");
		if (eyeL && eyeR) {
			const left = eyeL.getBoundingClientRect();
			const right = eyeR.getBoundingClientRect();
			const midX =
				(left.left + left.width / 2 + right.left + right.width / 2) / 2;
			const midY =
				(left.top + left.height / 2 + right.top + right.height / 2) / 2;
			return {
				left: midX - rect.width / 2,
				top: midY - rect.height / 2,
				width: rect.width,
				height: rect.height,
			};
		}
	}

	if (hasBox) return rect;
	// 小形象量不到盒子时（极窄窗口等），退回到胶囊本体
	const body = island.querySelector("[data-di-content]");
	const bodyRect = body?.getBoundingClientRect();
	return bodyRect && bodyRect.width >= 24 ? bodyRect : null;
}

function cancelExit(domContext) {
	const { window: windowRef, loader } = domContext;
	domContext.exitToken += 1;
	for (const animation of domContext.exitAnimations.splice(0))
		animation?.cancel?.();
	for (const timer of domContext.exitTimers.splice(0))
		windowRef.clearTimeout(timer);
	loader.classList.remove("page-loader--exiting");
}

function showLoaderDom(domContext) {
	const { document: documentRef, loader } = domContext;
	cancelExit(domContext);
	domContext.painter?.reset();
	loader.hidden = false;
	loader.classList.remove("page-loader--hidden");
	loader.classList.add("page-loader--visible");
	documentRef.documentElement.classList.add("is-page-loading");
	documentRef.body?.setAttribute("aria-busy", "true");
}

/** 收尾：彻底隐藏并派发 hidden 事件，等待方（首页数据层）从这里开始接 */
function finishHide(domContext) {
	const { document: documentRef, loader } = domContext;
	loader.hidden = true;
	loader.classList.remove("page-loader--visible", "page-loader--exiting");
	loader.classList.add("page-loader--hidden");
	documentRef.documentElement.classList.remove("is-page-loading");
	dispatchDomEvent(documentRef, LOADER_HIDDEN_EVENT, {
		timestamp: Date.now(),
	});
}

async function hideLoaderDom(domContext) {
	const { document: documentRef, loader, window: windowRef } = domContext;
	domContext.exitToken += 1;
	const token = domContext.exitToken;
	documentRef.body?.removeAttribute("aria-busy");

	if (isReducedMotion(windowRef)) {
		finishHide(domContext);
		return;
	}

	loader.classList.add("page-loader--exiting");
	// 环形进度追平之后才开始退场
	await domContext.painter?.whenSettled();
	if (token !== domContext.exitToken) return;
	// 100% 停一下再散场，完成感更明确
	await delay(PROGRESS_HOLD);
	if (token !== domContext.exitToken) return;

	const pet = loader.querySelector("[data-page-loader-pet]");
	const ring = loader.querySelector("[data-page-loader-ring]");
	const surface = loader.querySelector("[data-page-loader-surface]");
	const percent = loader.querySelector("[data-page-loader-percent]");
	const backdrop = loader.querySelector("[data-page-loader-backdrop]");
	const target = measureIslandPet(documentRef);

	domContext.exitAnimations.push(
		ring?.animate(RING_EXIT_KEYFRAMES, {
			duration: EXIT_RING_DURATION,
			easing: "cubic-bezier(0.4, 0, 0.2, 1)",
			fill: "forwards",
		}),
	);
	// 气泡先化掉，只留眼睛飞过去；只动 opacity / filter，不碰 transform，
	// 免得和气泡自身的形变、轻晃两条 CSS 动画抢同一属性
	domContext.exitAnimations.push(
		surface?.animate(
			[
				{ opacity: 1, filter: "blur(0px)" },
				{ opacity: 0, filter: "blur(8px)" },
			],
			{
				duration: EXIT_SURFACE_DURATION,
				easing: "cubic-bezier(0.4, 0, 0.2, 1)",
				fill: "forwards",
			},
		),
	);
	// 百分比跟着环一起模糊淡出，两者是同一个视觉块
	domContext.exitAnimations.push(
		percent?.animate(
			[
				{ opacity: 0.55, filter: "blur(0px)" },
				{ opacity: 0, filter: "blur(6px)" },
			],
			{
				duration: EXIT_RING_DURATION,
				easing: "cubic-bezier(0.4, 0, 0.2, 1)",
				fill: "forwards",
			},
		),
	);

	if (pet) {
		const rect = pet.getBoundingClientRect();
		if (target) {
			// 两边几何同源，按高度取比例即可，宽高比差的那几像素看不出来
			const scale = Math.min(
				target.width / rect.width,
				target.height / rect.height,
			);
			const dx = target.left + target.width / 2 - (rect.left + rect.width / 2);
			const dy = target.top + target.height / 2 - (rect.top + rect.height / 2);
			domContext.exitAnimations.push(
				pet.animate(
					[
						{ transform: "translate3d(0, 0, 0) scale(1)" },
						{
							transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`,
						},
					],
					{
						duration: EXIT_FLIGHT_DURATION,
						delay: EXIT_FLIGHT_DELAY,
						easing: FLIGHT_EASING,
						fill: "forwards",
					},
				),
			);
			// 到达灵动岛眼位后淡出，让位给岛上那对活眼睛
			domContext.exitAnimations.push(
				pet.animate([{ opacity: 1 }, { opacity: 0 }], {
					duration: EXIT_EYES_FADE,
					delay: EXIT_FLIGHT_DELAY + EXIT_FLIGHT_DURATION - EXIT_EYES_FADE,
					easing: "ease-in",
					fill: "forwards",
				}),
			);
		} else {
			// 没有灵动岛（未渲染 / 被关掉）时退化为原地淡出
			domContext.exitAnimations.push(
				pet.animate([{ opacity: 1 }, { opacity: 0 }], {
					duration: 300,
					delay: EXIT_FLIGHT_DELAY,
					easing: "ease",
					fill: "forwards",
				}),
			);
		}
	}

	domContext.exitAnimations.push(
		backdrop?.animate([{ opacity: 1 }, { opacity: 0 }], {
			duration: EXIT_BACKDROP_DURATION,
			delay: EXIT_BACKDROP_DELAY,
			easing: "ease",
			fill: "forwards",
		}),
	);

	domContext.exitTimers.push(
		windowRef.setTimeout(() => {
			if (token !== domContext.exitToken) return;
			finishHide(domContext);
		}, EXIT_TOTAL),
	);
}

function applyDomState(domContext, state) {
	if (state === "visible") showLoaderDom(domContext);
	else void hideLoaderDom(domContext);
}

/** 立即将 loader 置于隐藏状态并派发 hidden 事件（用于窄屏 / 非首页初始态）。 */
function hideLoaderImmediately(domContext) {
	cancelExit(domContext);
	domContext.painter?.reset();
	finishHide(domContext);
}

/* ========== 控制器 ========== */

export function createPageLoaderController({
	hideDelay = DEFAULT_HIDE_DELAY,
	onStateChange,
	trackReadiness = () => Promise.resolve(),
	onProgress,
} = {}) {
	let visible = false;
	let token = 0;
	let pending = null;

	function emit(state) {
		onStateChange?.(state);
	}

	function show() {
		token += 1;
		if (!visible) {
			visible = true;
			emit("visible");
		}
		const current = token;
		// 每次展示重新测一轮首屏资源；被打断的那一轮进度直接丢弃
		pending = trackReadiness((value) => {
			if (current === token) onProgress?.(value);
		});
		return token;
	}

	async function hideWhenReady() {
		const currentToken = token;
		await pending;
		await delay(hideDelay);
		if (currentToken !== token || !visible) return false;
		visible = false;
		emit("hidden");
		return true;
	}

	return {
		hideWhenReady,
		isVisible: () => visible,
		show,
	};
}

/* ========== 查询函数 ========== */

export function isPageLoaderVisible({ document: documentRef = document } = {}) {
	const loader = documentRef.getElementById("page-loader");
	return Boolean(
		loader &&
			!loader.hidden &&
			!loader.classList.contains("page-loader--hidden"),
	);
}

export function waitForPageLoaderHidden({
	document: documentRef = document,
	timeout = DEFAULT_HIDDEN_WAIT,
} = {}) {
	if (!isPageLoaderVisible({ document: documentRef })) return Promise.resolve();
	return new Promise((resolve) => {
		let timer;
		const settle = () => {
			documentRef.removeEventListener(LOADER_HIDDEN_EVENT, settle);
			if (timer !== undefined) clearTimeout(timer);
			resolve();
		};
		documentRef.addEventListener(LOADER_HIDDEN_EVENT, settle);
		// 加载页只在「首屏直出」时播放：show() 只有 initPageLoader 的初次入口会调，
		// Swup 切页不再触发它，所以正常路径上 hidden 事件一定会到。
		// 上限留着纯属兜底 —— 万一显隐链被某次导航打断，等它的调用方也不能被永久挂住
		// （首页数据层会一直停在 data-guide-opening="pending"，标题与卡片全被按住）。
		// 上限取得比 trackPageReadiness 的 DEFAULT_MAX_WAIT 更宽。
		timer = setTimeout(settle, timeout);
	});
}

/* ========== 初始化 ========== */

/** 窄屏没有灵动岛，全屏加载只会拖慢首屏；断点与 page-loader.css 一致 */
function isLoaderSupported(windowRef) {
	return windowRef.matchMedia(`(min-width: ${LOADER_MIN_WIDTH}px)`).matches;
}

export function initPageLoader({
	document: documentRef = document,
	window: windowRef = window,
} = {}) {
	if (windowRef.__fireflyPageLoader) return windowRef.__fireflyPageLoader;

	const loader = documentRef.getElementById("page-loader");
	if (!loader) return null;

	const painter = createProgressPainter({
		ring: loader.querySelector("[data-page-loader-ring]"),
		percent: loader.querySelector("[data-page-loader-percent]"),
		window: windowRef,
	});
	const domContext = {
		document: documentRef,
		loader,
		window: windowRef,
		painter,
		exitToken: 0,
		exitAnimations: [],
		exitTimers: [],
	};

	// 窄屏：完全跳过加载页
	if (!isLoaderSupported(windowRef)) {
		hideLoaderImmediately(domContext);
		return null;
	}

	const controller = createPageLoaderController({
		onStateChange: (state) => applyDomState(domContext, state),
		trackReadiness: (report) =>
			trackPageReadiness({ document: documentRef, onProgress: report }),
		onProgress: (value) => painter.set(value),
	});
	windowRef.__fireflyPageLoader = controller;

	// 非首页：不显示初始加载页
	if (!isHomePath(windowRef.location.pathname)) {
		hideLoaderImmediately(domContext);
	} else {
		// 只有首屏直出这一次会播放：切页导航不再调 show()
		controller.show();

		const hideInitialLoader = () => {
			windowRef.requestAnimationFrame(() => {
				void controller.hideWhenReady();
			});
		};

		if (documentRef.readyState === "complete") hideInitialLoader();
		else windowRef.addEventListener("load", hideInitialLoader, { once: true });
	}

	onNavigation(() => {
		// 只是兜底：首屏那次加载万一撞上导航，也要能收掉；正常路径这里已经是隐藏态
		void controller.hideWhenReady();
	});

	return controller;
}
