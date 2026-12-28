/**
 *
 * 引擎模块见 @/utils/cat-cursor/（controller / clips / rig 等）；这里只负责：
 *  - 把网页指针事件转给引擎（移动、左/右/中键、滚轮、页面滚动）
 *  - 画布尺寸与 DPR 适配、逐帧清屏并调用 drawRig
 *  - 隐藏系统光标、指针圆点、输入时淡出、灵动岛展开时缩小、Swup 切页加载与「喵」
 *  - 灵动岛设置面板的开关（cat-cursor:toggle 事件）
 *
 * 只在「有精确指针的桌面环境」且未开启「减少动态效果」时启用；初始化失败不隐藏系统光标。
 */
import {
	type CatFrame,
	createCatController,
	TUNE,
} from "@/utils/cat-cursor/controller";
import { clamp, mix, smoothstep } from "@/utils/cat-cursor/math";
import type { CatPose } from "@/utils/cat-cursor/pose";
import { drawRig } from "@/utils/cat-cursor/rig";
import {
	CAT_CURSOR_TOGGLE_EVENT,
	isCatCursorEnabled,
} from "@/utils/cat-cursor-toggle";
import { onBeforeSwap, onNavigation } from "@/utils/swup-lifecycle";

const SCALE = 1.16;
/** 灵动岛面板展开时缩小让开（对应桌面端菜单打开时的 small） */
const SHRINK = 0.62;
/** 高分屏渲染倍率上限（与预览站一致） */
const MAX_DPR = 2;
/** 指针圆点直径（含 1.5px 白边） */
const DOT_SIZE = 9;
/** 切回标签页超过这个时长才「喵」一声打招呼 */
const GREETING_DELAY = 3000;
/** 切页完成后延迟「喵」的时间：先让点击触发的拍爪动作播完 */
const NAV_MEOW_DELAY = 420;
/** 引擎里爪子的前伸距离（pawLeft.pose(hit).legFL.z + 1.8） */
const PAW_REACH = 41.8;
/** 引擎 22° 俯视角的正弦 / 余弦：把地面坐标和高度投到屏幕 */
const GROUND_SIN = Math.sin((22 * Math.PI) / 180);
const GROUND_COS = Math.cos((22 * Math.PI) / 180);
/** 毛球半径（世界单位） */
const YARN_RADIUS = 8.5;
/** 一拍毛球的周期（秒）：每 0.75 秒被左 / 右爪轮流拍一下 */
const YARN_BAT_SEC = 0.75;
/** 一拍里球横向弹开的幅度（世界单位） */
const YARN_SWING = 15;
/** 玩毛球时让猫转正朝向镜头（0 弧度），球就在正面左右来回弹 */
const PLAY_FACING_YAW = 0;
/** 毛球被拍在猫正前方的距离（世界单位，与爪子前伸距离一致） */
const YARN_FORWARD = 42;
/**
 * 闲置节奏：猫停下后调整位置并很快坐稳（引擎 sitAfter=1 秒），坐稳后再随机等 4~8 秒开始玩毛球，
 * 坐着左右拍球 10 秒、收尾 0.8 秒后趴下睡觉。引擎自己的自动趴下睡觉关掉，由这里按阶段驱动。
 */
const SIT_AFTER_SEC = 1;
const PLAY_DELAY_MIN_MS = 4000;
const PLAY_DELAY_MAX_MS = 8000;
const PLAY_DURATION_MS = 10000;
const SETTLE_MS = 800;

type IdleStage = "active" | "waiting" | "playing" | "settling" | "lying";

/** 毛球这一帧在屏幕上的状态（stepIdle 计算，frame 负责画） */
interface YarnView {
	x: number;
	y: number;
	groundX: number;
	groundY: number;
	/** 离地弹跳量（世界单位） */
	bounce: number;
	roll: number;
	high: boolean;
	along: number;
	scale: number;
}

interface CatSession {
	dispose(): void;
}

interface Elements {
	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	dot: HTMLElement;
}

interface PointerState {
	x: number;
	y: number;
	known: boolean;
}

export function initCatCursor(): () => void {
	const root = document.getElementById("cat-cursor");
	const canvas =
		root?.querySelector<HTMLCanvasElement>(".cat-cursor__canvas") ?? null;
	const dot = root?.querySelector<HTMLElement>(".cat-cursor__dot") ?? null;
	if (!root || !canvas || !dot) return () => {};

	if (
		window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
		!window.matchMedia("(hover: hover) and (pointer: fine)").matches
	) {
		return () => {};
	}

	const ctx = canvas.getContext("2d");
	if (!ctx) return () => {};

	const elements: Elements = { canvas, ctx, dot };
	/** 上一次已知的指针位置：从设置里重新打开时，猫直接在指针旁出现 */
	const lastPointer: PointerState = { x: 0, y: 0, known: false };
	let session: CatSession | null = null;
	let isLoading = false;
	let ticket = 0;
	let stopped = false;

	const apply = (enabled: boolean): void => {
		if (!enabled) {
			ticket += 1;
			isLoading = false;
			if (session) {
				session.dispose();
				session = null;
			}
			return;
		}
		if (session || isLoading) return;
		isLoading = true;
		const current = ++ticket;
		const started = startSession(elements, lastPointer);
		if (current !== ticket || stopped) {
			started?.dispose();
			return;
		}
		isLoading = false;
		session = started;
	};

	const onToggle = (): void => apply(isCatCursorEnabled());
	window.addEventListener(CAT_CURSOR_TOGGLE_EVENT, onToggle);
	apply(isCatCursorEnabled());

	return () => {
		stopped = true;
		ticket += 1;
		window.removeEventListener(CAT_CURSOR_TOGGLE_EVENT, onToggle);
		session?.dispose();
		session = null;
	};
}

function startSession(
	elements: Elements,
	lastPointer: PointerState,
): CatSession | null {
	// 坐下沿用 6 秒；自动趴下睡觉关掉，改由下面的「坐下 → 玩毛球 → 趴下」节奏驱动
	TUNE.sitAfter = SIT_AFTER_SEC;
	TUNE.sleepAfter = 1e9;

	const { canvas, ctx, dot } = elements;
	const docEl = document.documentElement;
	const island = document.getElementById("dynamic-island");
	const listeners = new AbortController();
	const signal = listeners.signal;

	let dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
	let viewW = window.innerWidth;
	let viewH = window.innerHeight;
	let currentScale = SCALE;
	let instance: ReturnType<typeof createCatController.create> | null = null;
	let loading = false;
	/** 左键按住并拖动的状态：超过 6px 才算拖拽，避免普通点击变成按住 */
	let drag: { x: number; y: number; active: boolean } | null = null;
	let typingHidden = false;
	let fade = 1;
	let pointerNative = false;
	let hoverTarget: EventTarget | null = null;
	let hiddenCleared = false;
	let lastRender = 0;
	let raf = 0;
	let disposed = false;
	let meowTimer = 0;
	let hiddenAt = 0;
	let lastPointerAt = 0;
	let lastScrollY = window.scrollY;
	let lastScrollAt = Number.NEGATIVE_INFINITY;
	let lastWheelAt = Number.NEGATIVE_INFINITY;
	let lastFade = Number.POSITIVE_INFINITY;
	let lastDotX = Number.POSITIVE_INFINITY;
	let lastDotY = Number.POSITIVE_INFINITY;
	let lastDotShown: boolean | null = null;
	/** 闲置阶段：active 等坐稳 → waiting 坐稳后随机等 4~8 秒 → playing 玩毛球 → settling 收尾 → lying 睡觉 */
	let stage: IdleStage = "active";
	/** 当前阶段累计的毫秒数（用被钳制过的帧间隔累加，切后台回来不会跳时间） */
	let stageClock = 0;
	/** 这次坐稳后要等多久才开始玩（4~8 秒随机） */
	let playDelayMs = 0;
	/** 这一轮玩毛球的时长 */
	let playDurationMs = PLAY_DURATION_MS;
	let yarn: YarnView | null = null;
	let ballAlpha = 0;
	/** 玩毛球时把猫从坐姿朝向平滑转到正面，结束后再转回去 */
	let playYawBlend = 0;

	const markActivity = (): void => {
		if (stage !== "active") {
			stage = "active";
			stageClock = 0;
		}
	};

	const pointer: PointerState = {
		x: lastPointer.x,
		y: lastPointer.y,
		known: lastPointer.known,
	};

	const resize = (): void => {
		dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
		viewW = window.innerWidth;
		viewH = window.innerHeight;
		canvas.width = Math.max(1, Math.round(viewW * dpr));
		canvas.height = Math.max(1, Math.round(viewH * dpr));
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		instance?.setBounds(viewW, viewH);
	};
	resize();

	const usesNativeCursor = (target: EventTarget | null): boolean => {
		if (!(target instanceof Element)) return false;
		return getComputedStyle(target).cursor !== "none";
	};

	const syncHover = (target: EventTarget | null): void => {
		if (target === hoverTarget) return;
		hoverTarget = target;
		pointerNative = usesNativeCursor(target);
	};

	const rememberPointer = (x: number, y: number): void => {
		pointer.x = x;
		pointer.y = y;
		pointer.known = true;
		lastPointer.x = x;
		lastPointer.y = y;
		lastPointer.known = true;
		lastPointerAt = performance.now();
	};

	const ensureController = (): ReturnType<
		typeof createCatController.create
	> => {
		if (instance) return instance;
		// 和桌面端启动时一样，猫从指针右下方 (60, 30) 跑过来
		instance = createCatController.create({
			x: pointer.x + 60,
			y: pointer.y + 30,
			scale: currentScale,
		});
		instance.setBounds(viewW, viewH);
		instance.setLoading(loading);
		docEl.classList.add("cat-cursor-on");
		return instance;
	};

	const eventTime = (event: Event): number =>
		event.timeStamp > 0 ? event.timeStamp : performance.now();

	const endDrag = (): void => {
		if (!drag) return;
		if (drag.active) instance?.drop();
		drag = null;
	};

	const onPointerMove = (event: PointerEvent): void => {
		if (event.pointerType !== "mouse") return;
		// 忽略 2px 以内的传感器抖动，避免猫刚坐稳要玩毛球时被微小抖动反复打断
		const movedPx = pointer.known
			? Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y)
			: Number.POSITIVE_INFINITY;
		if (movedPx >= 2) markActivity();
		rememberPointer(event.clientX, event.clientY);
		const active = ensureController();
		if (drag) {
			if ((event.buttons & 1) === 0) {
				endDrag();
			} else if (
				!drag.active &&
				Math.hypot(pointer.x - drag.x, pointer.y - drag.y) > 6
			) {
				// 长按拖动：切到引擎的双手持握姿态（对应桌面端的 drag）
				drag.active = true;
				active.grab({ height: 5, dy: 0 });
			}
		}
		active.pointerMove(pointer.x, pointer.y, eventTime(event));
		typingHidden = false;
		syncHover(event.target);
	};

	const onPointerDown = (event: PointerEvent): void => {
		if (event.pointerType !== "mouse") return;
		markActivity();
		rememberPointer(event.clientX, event.clientY);
		const active = ensureController();
		const side =
			event.button === 0
				? "left"
				: event.button === 1
					? "both"
					: event.button === 2
						? "right"
						: null;
		if (side) active.press(side, pointer.x, pointer.y, eventTime(event));
		if (event.button === 0) {
			drag = { x: pointer.x, y: pointer.y, active: false };
		}
		typingHidden = false;
		syncHover(event.target);
	};

	const onPointerUp = (event: PointerEvent): void => {
		if (event.pointerType !== "mouse") return;
		if (event.button === 0) endDrag();
	};

	const onWheel = (event: WheelEvent): void => {
		if (event.ctrlKey) return;
		markActivity();
		const now = performance.now();
		const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1;
		lastWheelAt = now;
		instance?.scroll(event.deltaX * factor, event.deltaY * factor, now);
	};

	const onScroll = (): void => {
		markActivity();
		const y = window.scrollY;
		const now = performance.now();
		const delta = y - lastScrollY;
		const continuous = now - lastScrollAt < 150;
		lastScrollY = y;
		lastScrollAt = now;
		// 滚轮事件已经喂过引擎；这里只补键盘翻页、拖动滚动条等不产生 wheel 的滚动
		if (continuous && delta !== 0 && now - lastWheelAt > 250) {
			instance?.scroll(0, delta, now);
		}
	};

	const isEditable = (target: EventTarget | null): boolean => {
		if (!(target instanceof HTMLElement)) return false;
		if (target.isContentEditable) return true;
		const tag = target.tagName;
		return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
	};

	const onKeyDown = (event: KeyboardEvent): void => {
		markActivity();
		// 在输入框里打字时猫让开（对应桌面端的 hideTyping）；刚点进来还没停稳时不躲
		if (isEditable(event.target) && performance.now() - lastPointerAt > 300) {
			typingHidden = true;
		}
	};

	const onBlur = (): void => {
		endDrag();
		instance?.pointerLeave();
	};

	const onVisibilityChange = (): void => {
		if (document.visibilityState === "hidden") {
			hiddenAt = performance.now();
			endDrag();
			instance?.pointerLeave();
			return;
		}
		lastRender = 0;
		// 离开一阵再回来：猫打个招呼（对应桌面端调音量时的 meow）
		if (pointer.known && performance.now() - hiddenAt > GREETING_DELAY) {
			instance?.meow(0.7);
			markActivity();
		}
	};

	// 切页期间显示额头转圈的加载姿态；切完「喵！」一声（等点击触发的拍爪播完再叫）
	onBeforeSwap(
		() => {
			loading = true;
			instance?.setLoading(true);
			if (meowTimer !== 0) {
				window.clearTimeout(meowTimer);
				meowTimer = 0;
			}
		},
		{ signal },
	);
	onNavigation(
		() => {
			loading = false;
			instance?.setLoading(false);
			// 切页后 DOM 换了，悬停目标要重新判定
			hoverTarget = null;
			if (meowTimer !== 0) window.clearTimeout(meowTimer);
			meowTimer = window.setTimeout(() => {
				meowTimer = 0;
				if (disposed) return;
				instance?.meow(0.7);
			}, NAV_MEOW_DELAY);
		},
		{ signal },
	);

	window.addEventListener("pointermove", onPointerMove, {
		passive: true,
		signal,
	});
	window.addEventListener("pointerdown", onPointerDown, {
		capture: true,
		passive: true,
		signal,
	});
	window.addEventListener("pointerup", onPointerUp, {
		passive: true,
		signal,
	});
	window.addEventListener("pointercancel", onPointerUp, {
		passive: true,
		signal,
	});
	window.addEventListener("wheel", onWheel, { passive: true, signal });
	window.addEventListener("scroll", onScroll, { passive: true, signal });
	window.addEventListener("keydown", onKeyDown, { passive: true, signal });
	window.addEventListener("blur", onBlur, { signal });
	window.addEventListener("resize", resize, { passive: true, signal });
	document.addEventListener("visibilitychange", onVisibilityChange, { signal });

	// 从设置里重新打开时指针没动：沿用上次的位置，并立刻判断当前悬停元素的光标
	if (pointer.known) {
		ensureController().pointerMove(pointer.x, pointer.y, performance.now());
		const under = document.elementFromPoint(pointer.x, pointer.y);
		hoverTarget = under;
		pointerNative = usesNativeCursor(under);
	}

	/** 把猫局部坐标（前方 forward、左侧 lateral、离地 height）投到屏幕 */
	const yarnToScreen = (
		view: CatFrame,
		forward: number,
		lateral: number,
		height: number,
	): { x: number; y: number; groundX: number; groundY: number } => {
		const yaw = view.pose.root.yaw;
		const sy = Math.sin(yaw);
		const cy = Math.cos(yaw);
		const groundX = view.x + (sy * forward + cy * lateral) * view.scale;
		const groundY =
			view.y + (cy * forward - sy * lateral) * view.scale * GROUND_SIN;
		return {
			x: groundX,
			y: groundY - height * view.scale * GROUND_COS,
			groundX,
			groundY,
		};
	};

	/** 猫鼻子（爪子前伸点）当前在屏幕上的位置 */
	const frontPoint = (view: CatFrame): { x: number; y: number } => {
		const yaw = view.pose.root.yaw;
		return {
			x: view.x + Math.sin(yaw) * PAW_REACH * view.scale,
			y: view.y + Math.cos(yaw) * PAW_REACH * view.scale * GROUND_SIN,
		};
	};

	/**
	 * 毛线球在第 t 秒的位置（节奏参照 cat-cursor 项目的 Toys.swift）：
	 * 每拍从一侧弹向另一侧并落地小跳，每第五下高高抛起。返回球在猫局部坐标里的状态。
	 */
	const yarnSpot = (t: number): YarnSpot => {
		const c = t / YARN_BAT_SEC;
		const cycle = Math.floor(c);
		const along = c - cycle;
		const side = cycle % 2 === 0 ? 1 : -1;
		const high = cycle % 5 === 4;
		const e = 1 - (1 - along) * (1 - along);
		return {
			cycle,
			along,
			side,
			high,
			lateral: side * YARN_SWING * (1 - 2 * e),
			bounce: (high ? 32 : 4) * 4 * along * (1 - along),
		};
	};

	/** 闲置节奏：坐稳 → 4~8 秒后玩毛球 → 收尾趴下睡觉；真实操作会中断并回到 active */
	const stepIdle = (now: number, dt: number, view: CatFrame): void => {
		const ms = dt * 1000;
		playYawBlend +=
			((stage === "playing" ? 1 : 0) - playYawBlend) * (1 - Math.exp(-8 * dt));
		if (playYawBlend < 0.005) playYawBlend = 0;
		ballAlpha +=
			((stage === "playing" ? 1 : 0) - ballAlpha) * (1 - Math.exp(-14 * dt));
		if (ballAlpha < 0.02 && stage !== "playing") {
			yarn = null;
		}

		if (stage === "active") {
			yarn = null;
			// 等猫自己走到指针旁坐下（引擎按静置时间进入 sit），再开始计等待时间
			if (view.state === "sit") {
				stage = "waiting";
				stageClock = 0;
				playDelayMs =
					PLAY_DELAY_MIN_MS +
					Math.random() * (PLAY_DELAY_MAX_MS - PLAY_DELAY_MIN_MS);
			}
			return;
		}
		if (stage === "waiting") {
			if (view.state !== "sit") {
				stage = "active";
				stageClock = 0;
				return;
			}
			stageClock += ms;
			if (stageClock >= playDelayMs) {
				stage = "playing";
				stageClock = 0;
				playDurationMs = PLAY_DURATION_MS;
			}
			return;
		}
		if (stage === "playing") {
			if (view.state === "sleep" || view.state === "lieDown") {
				stage = "active";
				stageClock = 0;
				yarn = null;
				return;
			}
			stageClock += ms;
			const spot = yarnSpot(stageClock / 1000);
			view.pose.root.yaw = mix(
				view.pose.root.yaw,
				PLAY_FACING_YAW,
				playYawBlend,
			);
			const ball = yarnToScreen(
				view,
				YARN_FORWARD,
				spot.lateral,
				YARN_RADIUS + spot.bounce,
			);
			yarn = {
				x: ball.x,
				y: ball.y,
				groundX: ball.groundX,
				groundY: ball.groundY,
				bounce: spot.bounce,
				roll: -spot.lateral / YARN_RADIUS,
				high: spot.high,
				along: spot.along,
				scale: view.scale,
			};
			// 猫保持坐姿、原地左右拍球（参照 cat-cursor 的 Toys.swift yarn 姿势）
			applyPlayPose(view.pose, spot, stageClock / 1000);
			if (stageClock >= playDurationMs) {
				stage = "settling";
				stageClock = 0;
				// 把指针挪回猫正前方再收尾，猫会先摆正朝向；等静置计时刷新后再趴下
				const front = frontPoint(view);
				instance?.pointerMove(front.x, front.y, now);
			}
			return;
		}
		if (stage === "settling") {
			stageClock += ms;
			if (playYawBlend > 0) {
				view.pose.root.yaw = mix(
					view.pose.root.yaw,
					PLAY_FACING_YAW,
					playYawBlend,
				);
			}
			if (stageClock >= SETTLE_MS) {
				instance?.trigger("lieDown");
				stage = "lying";
				stageClock = 0;
			}
			return;
		}
		// lying：猫在睡觉。刚触发趴下时可能还在转身 / 过渡，给一段宽限；
		// 只有确认猫已经醒着超过 1.8 秒（切页喵叫、用户操作等外部唤醒）才回到 active
		if (
			view.state === "sleep" ||
			view.state === "lieDown" ||
			view.state === "wake" ||
			view.state === "loading"
		) {
			stageClock = 0;
		} else {
			stageClock += ms;
			if (stageClock > 1800) {
				stage = "active";
				stageClock = 0;
			}
		}
	};

	const frame = (now: number): void => {
		if (disposed) return;
		raf = requestAnimationFrame(frame);
		if (!pointer.known || !instance) return;

		const dt =
			lastRender === 0
				? 1 / 60
				: Math.max(0.001, Math.min(0.05, (now - lastRender) / 1000));
		lastRender = now;

		// 灵动岛面板展开时缩小让开（对应桌面端菜单打开时的 small）
		const expanded = island?.dataset.diExpanded === "true";
		const nextScale = SCALE * (expanded ? SHRINK : 1);
		if (nextScale !== currentScale) {
			currentScale = nextScale;
			instance.setScale(nextScale);
		}

		fade += ((typingHidden ? 0 : 1) - fade) * (1 - Math.exp(-10 * dt));
		if (Math.abs(fade - lastFade) > 0.001) {
			canvas.style.opacity = fade.toFixed(3);
			lastFade = fade;
		}

		if (fade > 0.01) {
			hiddenCleared = false;
			const view = instance.update(dt, now);
			stepIdle(now, dt, view);
			ctx.clearRect(0, 0, viewW, viewH);
			drawRig(ctx, view.pose, {
				x: view.x,
				y: view.y,
				scale: view.scale,
				view: [0, 0, viewW, viewH],
			});
			if (yarn && ballAlpha > 0.02) {
				drawYarn(ctx, yarn, ballAlpha);
			}
		} else if (!hiddenCleared) {
			// 完全隐藏时只清一次画布，之后不再绘制
			ctx.clearRect(0, 0, viewW, viewH);
			hiddenCleared = true;
		}

		// 玩毛球时用毛球代替指针圆点
		const showDot = !typingHidden && !pointerNative && ballAlpha < 0.05;
		if (showDot !== lastDotShown) {
			dot.style.opacity = showDot ? "1" : "0";
			lastDotShown = showDot;
		}
		if (showDot && (pointer.x !== lastDotX || pointer.y !== lastDotY)) {
			dot.style.transform = `translate3d(${(pointer.x - DOT_SIZE / 2).toFixed(2)}px, ${(pointer.y - DOT_SIZE / 2).toFixed(2)}px, 0)`;
			lastDotX = pointer.x;
			lastDotY = pointer.y;
		}
	};

	raf = requestAnimationFrame(frame);

	return {
		dispose(): void {
			if (disposed) return;
			disposed = true;
			cancelAnimationFrame(raf);
			if (meowTimer !== 0) {
				window.clearTimeout(meowTimer);
				meowTimer = 0;
			}
			listeners.abort();
			docEl.classList.remove("cat-cursor-on");
			endDrag();
			instance?.pointerLeave();
			instance = null;
			canvas.style.opacity = "0";
			dot.style.opacity = "0";
			lastDotShown = null;
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.clearRect(0, 0, canvas.width, canvas.height);
		},
	};
}

/** 毛线球一拍的状态 */
interface YarnSpot {
	cycle: number;
	along: number;
	side: number;
	high: boolean;
	lateral: number;
	bounce: number;
}

/** 玩毛球时叠加在坐姿上的姿态：蹲低、盯着球、左右爪轮流拍击与等待 */
function applyPlayPose(pose: CatPose, spot: YarnSpot, t: number): void {
	const { along: q, side, high, lateral, bounce } = spot;
	// 坐稳后微微压低身子，头跟着球左右与上下移动
	pose.pelvis.y -= 2;
	pose.chest.y -= 5.5;
	pose.chest.z += 4;
	pose.head.y -= 9;
	pose.head.z += 3;
	pose.head.yaw = lateral * 0.032;
	pose.head.roll = -lateral * 0.012;
	pose.head.pitch = 0.22 - bounce * 0.016;
	pose.eyes.lookX = clamp((lateral / YARN_SWING) * 0.55, -1, 1);
	pose.eyes.lookY = clamp((bounce / 32) * 0.45 - 0.25, -1, 1);
	pose.eyes.happy = 0.15;
	pose.tail.side = 2.35 + Math.sin(t * 5) * 0.6;
	pose.tail.curlSide = -2.1 + Math.sin(t * 5 - 0.9) * 0.12;

	// 拍击爪在球这一侧前伸，另一只爪抬起等待下一次拍击
	const hit = side > 0 ? pose.legFL : pose.legFR;
	const wait = side > 0 ? pose.legFR : pose.legFL;
	const hitX = side * (14 - 11 * Math.min(1, q / 0.25));
	const hitY = 4 + (high ? 6 : 2) * 4 * q * (1 - q);
	const hitBlend = 1 - smoothstep(0.25, 0.45, q);
	hit.x = mix(side * 7.5, hitX, hitBlend);
	hit.y = mix(0, hitY, hitBlend);
	hit.z = mix(18, 38, hitBlend);
	hit.curl = 0;

	const waitK = smoothstep(0.45, 0.75, q);
	const waitBlend = smoothstep(0.42, 0.56, q) * (1 - smoothstep(0.86, 1, q));
	wait.x = mix(-side * 7.5, -side * 15, waitBlend);
	wait.y = mix(0, 7 + 11 * waitK, waitBlend);
	wait.z = mix(18, 30, waitBlend);
	wait.curl = 0.35 * waitBlend * waitK;
}

/** 画毛线球：地面阴影 + 甩动的线头 + 贴纸描边、渐变球体、缠绕线道与高抛闪光 */
function drawYarn(
	ctx: CanvasRenderingContext2D,
	yarn: YarnView,
	alpha: number,
): void {
	const s = yarn.scale;
	const r = YARN_RADIUS * s;
	const far = Math.max(0.42, 1 - yarn.bounce / 78);

	// 地面投影：球越高越小越淡
	ctx.save();
	ctx.globalAlpha = alpha * 0.16 * far;
	ctx.fillStyle = "#000000";
	ctx.beginPath();
	ctx.ellipse(
		yarn.groundX,
		yarn.groundY,
		r * 1.08 * far,
		r * 0.4 * far,
		0,
		0,
		Math.PI * 2,
	);
	ctx.fill();
	ctx.restore();

	// 甩在外面的线头（带贴纸白边，随滚动节奏轻轻摆动）
	ctx.save();
	ctx.globalAlpha = alpha;
	const wag =
		Math.sin(yarn.roll * 2.6 + yarn.along * 4) * r * 0.22 +
		Math.sin(yarn.roll * 1.3) * r * 0.1;
	const anchorAngle = 0.68;
	const ax = yarn.x + Math.cos(anchorAngle) * r * 0.86;
	const ay = yarn.y + Math.sin(anchorAngle) * r * 0.86;
	const ex = yarn.x + Math.cos(anchorAngle + 0.32) * r * 2.05;
	const ey = yarn.y + Math.sin(anchorAngle + 0.32) * r * 2.05 + wag;
	const cx = yarn.x + Math.cos(anchorAngle - 0.12) * r * 1.62;
	const cy = yarn.y + Math.sin(anchorAngle - 0.12) * r * 1.62 - wag * 0.7;
	const tail = (color: string, width: number): void => {
		ctx.strokeStyle = color;
		ctx.lineWidth = width;
		ctx.lineCap = "round";
		ctx.beginPath();
		ctx.moveTo(ax, ay);
		ctx.quadraticCurveTo(cx, cy, ex, ey);
		ctx.stroke();
	};
	tail("#f6f6f3", 2.2 * s + 2.6 * s);
	tail("#3d78c8", 2.2 * s);
	ctx.restore();

	ctx.save();
	ctx.globalAlpha = alpha;
	ctx.translate(yarn.x, yarn.y);
	// 落地瞬间轻微压扁回弹
	const land = Math.max(0, 1 - Math.min(yarn.along, 1 - yarn.along) / 0.14);
	const squash = land * land * 0.1;
	ctx.scale(1 + squash, 1 - squash);

	// 白色贴纸底 + 描边
	ctx.beginPath();
	ctx.arc(0, 0, r + 2.6 * s, 0, Math.PI * 2);
	ctx.fillStyle = "#f6f6f3";
	ctx.fill();

	// 球体渐变
	const grad = ctx.createRadialGradient(
		-r * 0.34,
		-r * 0.38,
		r * 0.06,
		-r * 0.04,
		-r * 0.04,
		r * 1.16,
	);
	grad.addColorStop(0, "#9cc6f6");
	grad.addColorStop(0.42, "#5b9be6");
	grad.addColorStop(1, "#3a72c2");
	ctx.beginPath();
	ctx.arc(0, 0, r, 0, Math.PI * 2);
	ctx.fillStyle = grad;
	ctx.fill();

	// 缠绕的线道：随滚动一起转
	ctx.save();
	ctx.beginPath();
	ctx.arc(0, 0, r, 0, Math.PI * 2);
	ctx.clip();
	ctx.rotate(yarn.roll);
	ctx.lineCap = "round";
	const strand = (width: number, color: string, draw: () => void): void => {
		ctx.strokeStyle = color;
		ctx.lineWidth = width;
		ctx.beginPath();
		draw();
		ctx.stroke();
	};
	for (const dir of [-1, 1]) {
		strand(1.35 * s, "rgba(255, 255, 255, 0.6)", () => {
			ctx.arc(
				-r * 0.1,
				dir * r * 0.42,
				r * 0.96,
				dir > 0 ? -2.25 : 0.06,
				dir > 0 ? -0.19 : 2.12,
			);
		});
		strand(1.15 * s, "rgba(28, 64, 128, 0.28)", () => {
			ctx.arc(
				r * 0.52,
				dir * r * 0.36,
				r * 0.82,
				dir > 0 ? 1.9 : -1.78,
				dir > 0 ? 3.95 : 0.25,
			);
		});
		strand(1.1 * s, "rgba(255, 255, 255, 0.42)", () => {
			ctx.ellipse(0, 0, r * 0.34, r * 0.92, dir * 0.62, 0, Math.PI * 2);
		});
	}
	// 球底线暗部
	strand(1.6 * s, "rgba(20, 48, 100, 0.22)", () => {
		ctx.arc(0, 0, r * 0.94, 0.35, Math.PI - 0.35);
	});
	ctx.restore();

	// 高光
	ctx.beginPath();
	ctx.arc(0, 0, r * 0.78, Math.PI * 1.08, Math.PI * 1.42);
	ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
	ctx.lineWidth = 1.6 * s;
	ctx.lineCap = "round";
	ctx.stroke();
	ctx.restore();

	// 高抛时的闪光：一个小四角星在球旁边闪一下
	if (yarn.high && yarn.along > 0.06 && yarn.along < 0.94) {
		const glow = Math.sin(Math.PI * yarn.along);
		const sx = yarn.x + r * 0.95;
		const sy = yarn.y - r * 1.05;
		const size = r * 0.62 * glow;
		ctx.save();
		ctx.globalAlpha = alpha * glow * 0.95;
		ctx.translate(sx, sy);
		ctx.rotate(yarn.along * 2.4);
		ctx.beginPath();
		for (let i = 0; i < 8; i++) {
			const a = (i / 8) * Math.PI * 2;
			const rad = i % 2 === 0 ? size : size * 0.36;
			const px = Math.cos(a) * rad;
			const py = Math.sin(a) * rad;
			if (i) ctx.lineTo(px, py);
			else ctx.moveTo(px, py);
		}
		ctx.closePath();
		ctx.fillStyle = "#ffe7a0";
		ctx.fill();
		ctx.strokeStyle = "#f6f6f3";
		ctx.lineWidth = Math.max(1, 1.2 * s);
		ctx.stroke();
		ctx.restore();
	}
}
