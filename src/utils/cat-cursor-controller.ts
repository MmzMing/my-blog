/**
 * 黑猫鼠标控制器：把 cat-cursor 的跟随逻辑接到网页事件上，并驱动两层画布。
 *
 * 分层与桌面端一致：
 *  - WebGL 画布画猫（240 × 220 单位的包围盒，跟着脚的位置移动）
 *  - Canvas2D 画布画玩具与特效（拍击线、Zzz、气泡、爱心、星星）
 *  - 一个小圆点标出被隐藏的系统箭头；悬停在链接 / 输入框等自带光标语义的元素上时，
 *    恢复系统光标并隐藏圆点（CSS 只把 html 的 cursor 设为 none，子元素显式声明的光标仍然生效）
 *
 * 只在「有精确指针的桌面环境」且未开启「减少动态效果」时启用；任何一步初始化失败都直接退出，
 * 不隐藏系统光标。灵动岛设置面板的开关通过 cat-cursor:toggle 事件启停。
 */
import { drawEffects, effectsActive } from "@/utils/cat-cursor/effects";
import { Follower, type MouseSample } from "@/utils/cat-cursor/follower";
import { frac } from "@/utils/cat-cursor/math";
import { Act } from "@/utils/cat-cursor/pose";
import { createCatRenderer } from "@/utils/cat-cursor/renderer";
import {
	buildRig,
	CANVAS_H,
	CANVAS_W,
	createRigFrame,
	ORIGIN_X,
	ORIGIN_Y,
} from "@/utils/cat-cursor/rig";
import { CAT_STYLE } from "@/utils/cat-cursor/style";
import { Plaything } from "@/utils/cat-cursor/toys";
import {
	CAT_CURSOR_TOGGLE_EVENT,
	isCatCursorEnabled,
} from "@/utils/cat-cursor-toggle";
import { onBeforeSwap, onNavigation } from "@/utils/swup-lifecycle";

/** 与桌面端默认 size=72 一致：100 rig 单位 = 72px */
const SCALE = 72 / 100;
/** 高分屏渲染倍率上限：猫很小，1.5 倍已经足够清晰，比 2 倍少一半填充率 */
const MAX_DPR = 1.5;
/** 指针圆点直径（含 1.5px 白边） */
const DOT_SIZE = 9;
/** 切回标签页超过这个时长才「喵」一声打招呼 */
const GREETING_DELAY = 3000;
/** 熟睡时的降帧间隔（约 15fps），其余时间每个刷新帧都画 */
const SLEEP_INTERVAL = 55;

interface Point {
	x: number;
	y: number;
}

interface CatSession {
	dispose(): void;
}

interface Elements {
	glCanvas: HTMLCanvasElement;
	fxCanvas: HTMLCanvasElement;
	fx: CanvasRenderingContext2D;
	stage: HTMLElement;
	dot: HTMLElement;
}

export function initCatCursor(): () => void {
	const root = document.getElementById("cat-cursor");
	const glCanvas =
		root?.querySelector<HTMLCanvasElement>(".cat-cursor__cat") ?? null;
	const fxCanvas =
		root?.querySelector<HTMLCanvasElement>(".cat-cursor__fx") ?? null;
	const stage = root?.querySelector<HTMLElement>(".cat-cursor__stage") ?? null;
	const dot = root?.querySelector<HTMLElement>(".cat-cursor__dot") ?? null;
	if (!root || !glCanvas || !fxCanvas || !stage || !dot) return () => {};

	if (
		window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
		!window.matchMedia("(hover: hover) and (pointer: fine)").matches
	) {
		return () => {};
	}

	const fx = fxCanvas.getContext("2d");
	if (!fx) return () => {};

	const elements: Elements = { glCanvas, fxCanvas, fx, stage, dot };
	/** 上一次已知的指针位置：从设置里重新打开时，猫直接在指针旁出现 */
	const lastPointer = { x: 0, y: 0, known: false };
	let session: CatSession | null = null;

	const apply = (enabled: boolean): void => {
		if (enabled) {
			if (!session) session = startSession(elements, lastPointer);
		} else if (session) {
			session.dispose();
			session = null;
		}
	};

	const onToggle = (): void => apply(isCatCursorEnabled());
	window.addEventListener(CAT_CURSOR_TOGGLE_EVENT, onToggle);
	apply(isCatCursorEnabled());

	return () => {
		window.removeEventListener(CAT_CURSOR_TOGGLE_EVENT, onToggle);
		session?.dispose();
		session = null;
	};
}

function startSession(
	elements: Elements,
	lastPointer: Point & { known: boolean },
): CatSession | null {
	const { glCanvas, fxCanvas, fx, stage, dot } = elements;
	const docEl = document.documentElement;
	const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
	const cssW = CANVAS_W * SCALE;
	const cssH = CANVAS_H * SCALE;
	const pixelW = Math.max(1, Math.round(cssW * dpr));
	const pixelH = Math.max(1, Math.round(cssH * dpr));
	for (const canvas of [glCanvas, fxCanvas]) {
		canvas.width = pixelW;
		canvas.height = pixelH;
		canvas.style.width = `${cssW}px`;
		canvas.style.height = `${cssH}px`;
	}
	// 渲染器按画布像素尺寸选择是否启用 4x 超采样，必须先设好尺寸再创建
	const renderer = createCatRenderer(glCanvas);
	if (!renderer) return null;

	const follower = new Follower();
	follower.size = SCALE;
	follower.allowSleep = true;
	follower.toy = Plaything.Yarn;
	const rigFrame = createRigFrame();
	const island = document.getElementById("dynamic-island");
	// 缩放以脚为原点：脚在画布中的位置是 (120, 58) 单位，换算成 stage 本地像素
	stage.style.transformOrigin = `${ORIGIN_X * SCALE}px ${(CANVAS_H - ORIGIN_Y) * SCALE}px`;

	const pointer = {
		x: lastPointer.x,
		y: lastPointer.y,
		known: lastPointer.known,
		left: false,
		right: false,
		other: false,
	};
	let leftClicks = 0;
	let rightClicks = 0;
	let otherClicks = 0;
	let pendingScroll = 0;
	let typedFrame = false;
	let meowVolume: number | null = null;
	/** 切页后延迟「喵」的定时器：等拍爪的 0.42 秒播完再叫 */
	let meowTimer = 0;
	let busyUntil = 0;
	let typingHidden = false;
	let fade = 1;
	/** 当前指针下的元素使用浏览器原生光标（不是我们隐藏掉的 none） */
	let pointerNative = false;
	/** 上一次查过光标样式的元素：悬停在同一元素上时不重复触发样式计算 */
	let hoverTarget: EventTarget | null = null;
	let hiddenAt = 0;
	let lastRender = 0;
	let throttleMs = 0;
	let wake = false;
	let raf = 0;
	let disposed = false;
	// 只在数值真的变化时才写 DOM，避免静止时每帧都让浏览器重算样式
	let lastStageTransform = "";
	let lastFade = Number.POSITIVE_INFINITY;
	let lastDotX = Number.POSITIVE_INFINITY;
	let lastDotY = Number.POSITIVE_INFINITY;
	let lastDotShown: boolean | null = null;
	let fxDrawn = false;
	let lastFxZ = "";
	const listeners = new AbortController();

	const usesNativeCursor = (target: EventTarget | null): boolean => {
		if (!(target instanceof Element)) return false;
		return getComputedStyle(target).cursor !== "none";
	};

	const refreshNative = (target: EventTarget | null): void => {
		if (target === hoverTarget) return;
		hoverTarget = target;
		pointerNative = usesNativeCursor(target);
	};

	const syncButtons = (event: PointerEvent): void => {
		pointer.left = (event.buttons & 1) !== 0;
		pointer.right = (event.buttons & 2) !== 0;
		pointer.other = (event.buttons & 4) !== 0;
	};

	const track = (event: PointerEvent): void => {
		pointer.x = event.clientX;
		pointer.y = event.clientY;
		lastPointer.x = pointer.x;
		lastPointer.y = pointer.y;
		lastPointer.known = true;
		if (!pointer.known) {
			pointer.known = true;
			// 和桌面端启动时一样，猫从指针右下方 (60, 30) 跑过来。
			// Follower 沿用桌面端「y 向上」的屏幕坐标（朝向 atan2 与爪子偏移都按 y 向上写），
			// 网页 clientY 向下为正，所以喂给 Follower 的坐标统一取反 y（见 toFollowerY）
			follower.jump({ x: pointer.x + 60, y: -pointer.y + 30 });
			docEl.classList.add("cat-cursor-on");
		}
	};

	const onPointerMove = (event: PointerEvent): void => {
		if (event.pointerType !== "mouse") return;
		track(event);
		syncButtons(event);
		refreshNative(event.target);
		wake = true;
	};

	const onPointerDown = (event: PointerEvent): void => {
		if (event.pointerType !== "mouse") return;
		track(event);
		syncButtons(event);
		if (event.button === 0) leftClicks += 1;
		else if (event.button === 1) otherClicks += 1;
		else if (event.button === 2) rightClicks += 1;
		refreshNative(event.target);
		wake = true;
	};

	const onPointerUp = (event: PointerEvent): void => {
		if (event.pointerType !== "mouse") return;
		syncButtons(event);
	};

	const onContextMenu = (): void => {
		// 右键菜单弹出后浏览器可能不再派发 pointerup，这里手动松开
		pointer.right = false;
	};

	const onBlur = (): void => {
		pointer.left = false;
		pointer.right = false;
		pointer.other = false;
	};

	const onWheel = (event: WheelEvent): void => {
		let delta = event.deltaY !== 0 ? event.deltaY : event.deltaX;
		if (event.deltaMode === 1) delta *= 16;
		else if (event.deltaMode === 2) delta *= window.innerHeight;
		// 浏览器滚轮 deltaY 向下滚为正；原实现（macOS scrollingDeltaY / Windows 原始滚轮）向上滚为正，
		// 取反后「向下滚 / 向上滚」时猫的打滚方向才和桌面端一致
		pendingScroll -= delta;
		wake = true;
	};

	const isEditable = (target: EventTarget | null): boolean => {
		if (!(target instanceof HTMLElement)) return false;
		if (target.isContentEditable) return true;
		const tag = target.tagName;
		return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
	};

	const onKeyDown = (event: KeyboardEvent): void => {
		typedFrame = true;
		wake = true;
		// 在输入框里打字时猫让开（对应桌面端的 hideTyping）
		if (isEditable(event.target) && follower.idle > 0.3) typingHidden = true;
	};

	const onVisibilityChange = (): void => {
		if (document.visibilityState === "hidden") {
			pointer.left = false;
			pointer.right = false;
			pointer.other = false;
			hiddenAt = performance.now();
			return;
		}
		lastRender = 0;
		// 离开一阵再回来：猫打个招呼（对应桌面端调音量时的 meow）
		if (pointer.known && performance.now() - hiddenAt > GREETING_DELAY) {
			meowVolume = 0.7;
		}
	};

	// 切页期间显示额头转圈的加载姿态（对应桌面端应用启动时的 busy），切完「喵！」一声。
	// 喵要等点击触发的拍爪（0.42 秒）播完再叫，否则会从半截把抬爪动作打断。
	onBeforeSwap(
		() => {
			busyUntil = performance.now() + 12000;
			if (meowTimer !== 0) {
				window.clearTimeout(meowTimer);
				meowTimer = 0;
			}
		},
		{ signal: listeners.signal },
	);
	onNavigation(
		() => {
			busyUntil = 0;
			// 切页后 DOM 换了，悬停目标要重新判定
			hoverTarget = null;
			if (meowTimer !== 0) window.clearTimeout(meowTimer);
			meowTimer = window.setTimeout(() => {
				meowTimer = 0;
				if (disposed) return;
				meowVolume = 0.7;
				wake = true;
			}, 400);
		},
		{ signal: listeners.signal },
	);

	const signal = listeners.signal;
	window.addEventListener("pointermove", onPointerMove, {
		passive: true,
		signal,
	});
	window.addEventListener("pointerdown", onPointerDown, {
		capture: true,
		passive: true,
		signal,
	});
	window.addEventListener("pointerup", onPointerUp, { passive: true, signal });
	window.addEventListener("pointercancel", onPointerUp, {
		passive: true,
		signal,
	});
	window.addEventListener("contextmenu", onContextMenu, {
		passive: true,
		signal,
	});
	window.addEventListener("wheel", onWheel, { passive: true, signal });
	window.addEventListener("keydown", onKeyDown, { passive: true, signal });
	window.addEventListener("blur", onBlur, { signal });
	document.addEventListener("visibilitychange", onVisibilityChange, {
		signal,
	});

	// 从设置里重新打开时指针没动：沿用上次的位置，并立刻判断当前悬停元素的光标
	if (pointer.known) {
		follower.jump({ x: pointer.x + 60, y: -pointer.y + 30 });
		const under = document.elementFromPoint(pointer.x, pointer.y);
		hoverTarget = under;
		pointerNative = usesNativeCursor(under);
		docEl.classList.add("cat-cursor-on");
	}

	const frame = (now: number): void => {
		if (disposed) return;
		raf = requestAnimationFrame(frame);
		if (!pointer.known) return;
		// 只在熟睡时降帧；醒着时每个刷新帧都画，避免 75 / 90 / 144Hz 屏上按固定毫秒阈值跳帧产生阶梯
		if (
			throttleMs > 0 &&
			!wake &&
			lastRender !== 0 &&
			now - lastRender < throttleMs
		) {
			return;
		}
		wake = false;
		const dt =
			lastRender === 0
				? 1 / 60
				: Math.max(0.001, Math.min(0.05, (now - lastRender) / 1000));
		lastRender = now;

		const sample: MouseSample = {
			x: pointer.x,
			// 网页 y 向下为正，Follower 按桌面端习惯用 y 向上，这里取反
			y: -pointer.y,
			left: pointer.left,
			right: pointer.right,
			other: pointer.other,
			leftClicks,
			rightClicks,
			otherClicks,
			scroll: pendingScroll,
			volume: meowVolume,
			busy: now < busyUntil,
			// 灵动岛面板展开时缩小让开（对应桌面端菜单打开时的 small）
			small: island?.dataset.diExpanded === "true",
			typed: typedFrame,
		};
		leftClicks = 0;
		rightClicks = 0;
		otherClicks = 0;
		pendingScroll = 0;
		typedFrame = false;
		meowVolume = null;

		follower.step(dt, sample);

		// 打字结束（移动鼠标，或安静够久猫已经去玩了）就回来
		if (
			follower.idle < 0.05 ||
			(follower.calm > 30 && follower.anim.act === Act.Play)
		) {
			typingHidden = false;
		}
		fade += ((typingHidden ? 0 : 1) - fade) * (1 - Math.exp(-10 * dt));

		const anim = follower.anim;
		// 画布始终按原始尺寸摆放；缩小时以脚为原点整体缩放，脚的位置保持不动（与桌面端窗口缩放一致）
		const stageX = follower.pos.x - ORIGIN_X * SCALE;
		// Follower 的 pos 是 y 向上的屏幕坐标，换算回网页坐标（y 向下）
		const stageY = -follower.pos.y - (CANVAS_H - ORIGIN_Y) * SCALE;
		const transform = `translate3d(${stageX.toFixed(2)}px, ${stageY.toFixed(2)}px, 0) scale(${follower.shrink.toFixed(3)})`;
		if (transform !== lastStageTransform) {
			stage.style.transform = transform;
			lastStageTransform = transform;
		}
		if (Math.abs(fade - lastFade) > 0.001) {
			stage.style.opacity = fade.toFixed(3);
			lastFade = fade;
		}

		if (fade > 0.01) {
			const rig = buildRig(
				rigFrame,
				anim.pose,
				CAT_STYLE,
				anim.heading + anim.spin,
				anim.eyes,
				anim.act === Act.Loading ? frac(anim.time * 1.1) : -1,
				anim.time,
			);
			renderer.draw(rig);
			if (effectsActive(anim)) {
				fx.setTransform(1, 0, 0, 1, 0, 0);
				fx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
				// 画布单位（y 向上）→ 像素坐标
				fx.setTransform(
					fxCanvas.width / CANVAS_W,
					0,
					0,
					-fxCanvas.height / CANVAS_H,
					0,
					fxCanvas.height,
				);
				drawEffects(fx, anim, rig, CAT_STYLE);
				fxDrawn = true;
			} else if (fxDrawn) {
				// 没有特效时不必每帧清 2D 画布，只在从有到无的那一帧清一次
				fx.setTransform(1, 0, 0, 1, 0, 0);
				fx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
				fxDrawn = false;
			}
			// 玩具在猫的远侧时画到猫后面
			const fxZ =
				anim.act === Act.Play && Math.sin(anim.heading) > 0.1 ? "-1" : "1";
			if (fxZ !== lastFxZ) {
				fxCanvas.style.zIndex = fxZ;
				lastFxZ = fxZ;
			}
		}

		const showDot = !typingHidden && !pointerNative;
		if (showDot !== lastDotShown) {
			dot.style.opacity = showDot ? "1" : "0";
			lastDotShown = showDot;
		}
		if (showDot && (pointer.x !== lastDotX || pointer.y !== lastDotY)) {
			dot.style.transform = `translate3d(${(pointer.x - DOT_SIZE / 2).toFixed(2)}px, ${(pointer.y - DOT_SIZE / 2).toFixed(2)}px, 0)`;
			lastDotX = pointer.x;
			lastDotY = pointer.y;
		}

		// 睡下 1.5 秒后再降帧：趴下的过渡动作保持满帧，之后的呼吸和 Zzz 15fps 足够
		throttleMs = anim.act === Act.Sleep && anim.t > 1.5 ? SLEEP_INTERVAL : 0;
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
			renderer.dispose();
			stage.style.opacity = "0";
			dot.style.opacity = "0";
			fx.setTransform(1, 0, 0, 1, 0, 0);
			fx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
		},
	};
}
