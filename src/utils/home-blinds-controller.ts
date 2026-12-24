import { requestScrollTriggerRefresh } from "@/utils/scroll-trigger-refresh";
import { scrollConsumedBy } from "@/utils/scroll-utils";

type Gsap = typeof import("gsap")["gsap"];
type ScrollTriggerPlugin = typeof import("gsap/ScrollTrigger")["ScrollTrigger"];
type ScrollTriggerInstance = ReturnType<ScrollTriggerPlugin["create"]>;

type SetupContext = {
	root: HTMLElement;
	gsap: Gsap;
	ScrollTrigger: ScrollTriggerPlugin;
	signal: AbortSignal;
};

const DESKTOP_MEDIA_QUERY = "(min-width: 769px)";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const REVEAL_CATCH_UP_DURATION = 1.02;
const STAGE_MIN_DURATION = 0.14;
/* 一次跨度再大也在这个时长内收尾，减速曲线前段本来就快，不必拖长 */
const STAGE_MAX_DURATION = 0.62;
/* 第一幕滚动区间（0～1 对应「双扇展开 → 图片交给横向画卷」）：
   双扇展开换幕 → 正文逐词消失、技术栈飞入列表 →
   图片从两半列表的缝隙里横向展开 → 纵向张开 → 扩张 → 收进画卷首幅取景框。
   每段占多少滚动由「这一段有多少动作」决定：正文、碎片这类连续运动给长，
   淡入淡出与交接给短，避免「滚半屏没动静、再滚一下连跳三拍」。 */
/* 第一幕揭示占的屏数，需与 home-blinds.css 中 .home-blinds-scenes 的高度一致。
   段数拉长到六屏后正文逐词消失与飞入的滚动行程更宽裕，不会两下就滑完。 */
const REVEAL_SCREENS = 6;
const FAN_END = 0.15;
const FAN_BLEND_START = 0.39;
const FAN_BEATS = 18.5;
const FAN_OPEN_BEATS = 10;
const FAN_HANDOFF = FAN_OPEN_BEATS / FAN_BEATS;
const INTRO_START = 0.16;
const INTRO_END = 0.52;
const LINE_START = 0.545;
const LINE_END = 0.61;
const OPEN_START = 0.61;
const OPEN_END = 0.72;
/** 竖向扩张到 1/3、左右「以 / 及」入场时，技术栈就开始缩成横排 */
const ROW_START = 0.645;
const ROW_END = 0.79;
/** 图片张开后依次标出编号、引线和两侧的文字。 */
const ASIDE_ENTER_START = 0.7;
const ASIDE_ENTER_END = 0.81;
const ASIDE_STAGGER = 0.12;
const EXIT_START = 0.845;
const EXIT_END = 0.9;
const ASIDE_EXIT_START = 0.835;
const ASIDE_EXIT_END = 0.905;
const SETTLE_START = 0.905;
const SETTLE_END = 0.997;
const PHOTO_HANDOFF = 1;
/** 图片开始时的水平细条高度（px） */
const IMAGE_STRIP_HEIGHT = 3;
/** hero 照片实际约 58vw，图片按这个宽度展开，完整原图不裁切 */
const HERO_WIDTH_SHARE = 0.58;
const HERO_HEIGHT_SHARE = 0.86;
/** 横排文字与图片边缘保持的固定间距（px），图片长高时跟着一起走 */
const ROW_EDGE_GAP = 20;
/** 技术栈退场时朝图片方向掉落的距离（px） */
const TEXT_EXIT_DISTANCE = 84;

/** 技术栈两半被图片推到上下两侧时，与图片边缘保留的呼吸缝（px） */
const INTRO_PUSH_GAP = 26;
// 画卷成形后再水平移动，末尾给最后一句和鸽群留一点停顿。
const TRAVEL_START = 1.045;
const TRAVEL_END = 1.96;
const OUTRO_START = 2;
const OUTRO_END = 2.4;
// 每处近景用横向行程的 16% 穿过视口，快速滚动时也能看清轮廓。
const FOREGROUND_HALF_SPAN = 0.08;
const WHEEL_AXIS_IDLE = 150;
let activeRoot: HTMLElement | null = null;
let activeCleanup: (() => void) | null = null;
let bootGeneration = 0;

function clamp(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value));
}

/** 平滑收边：两端缓、中段快，入场行程不直来直去 */
function smoothstep(value: number) {
	return value * value * (3 - 2 * value);
}

/** 编号弹出时轻微过冲。 */
function easeOutBack(value: number): number {
	const c1 = 1.70158;
	const c3 = c1 + 1;
	const x = clamp(value, 0, 1);
	return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2;
}

function progressBetween(value: number, start: number, end: number): number {
	return clamp((value - start) / (end - start), 0, 1);
}

/** 视频前十拍两根大骨各自展开，随后保持开角，整扇加速扫出画面。 */
function setupFans({ root, gsap, signal }: SetupContext) {
	const fans = selectRequired<HTMLElement>(root, "[data-home-fans]");
	const pivots = Array.from(
		fans.querySelectorAll<HTMLElement>("[data-fan-sweep]"),
		(sweep) => ({
			sweep,
			leaf: selectRequired<SVGSVGElement>(sweep, "[data-fan-leaf]"),
		}),
	);
	// 以竖直向上为 0°，按原片每两帧采样。远扇由 CSS 镜像，大小骨同轴反向运动。
	const leading = gsap.utils.interpolate([
		100, 82, 63.5, 42, 20, -2.5, -24, -43.5, -60, -70.4, -74,
	]);
	const trailing = gsap.utils.interpolate([
		100, 96, 93, 89, 86, 83, 80.5, 78, 76, 74.5, 74,
	]);
	let lastProgress = Number.NaN;
	signal.addEventListener(
		"abort",
		() => {
			delete root.dataset.fanHold;
			delete fans.dataset.moving;
			for (const { sweep, leaf } of pivots) {
				sweep.style.removeProperty("transform");
				leaf.style.removeProperty("transform");
			}
		},
		{ once: true },
	);

	return (progress: number): void => {
		if (lastProgress === progress) return;
		lastProgress = progress;
		const isMoving = progress > 0 && progress < 1;
		root.toggleAttribute("data-fan-hold", progress < FAN_HANDOFF);
		fans.toggleAttribute("data-moving", isMoving);
		if (!isMoving) return;

		// 前 10 拍开扇，后 8.5 拍沿原片的加速曲线扫出视口。
		const beat = progress * FAN_BEATS;
		const open = Math.min(1, beat / FAN_OPEN_BEATS);
		const exit = 2.37 * Math.max(0, beat - FAN_OPEN_BEATS) ** 2;
		const edge = leading(open);
		const paper = trailing(open) - 74.5;
		for (const { sweep, leaf } of pivots) {
			sweep.style.transform = `rotate(${edge - exit}deg)`;
			leaf.style.transform = `rotate(${paper - edge}deg)`;
		}
	};
}

function selectRequired<T extends Element>(
	root: ParentNode,
	selector: string,
): T {
	const element = root.querySelector<T>(selector);
	if (!element) throw new Error(`缺少首页影像交互节点：${selector}`);
	return element;
}

function canInitialize(root: HTMLElement) {
	return (
		root.dataset.homeBlindsEnabled === "true" &&
		window.matchMedia(DESKTOP_MEDIA_QUERY).matches &&
		!window.matchMedia(REDUCED_MOTION_QUERY).matches
	);
}

/** 画框位置相对轨道测量，滚动时不再读取布局。 */
function collectScene(scene: HTMLElement) {
	const print = selectRequired<HTMLElement>(scene, "[data-scene-print]");
	const frame = selectRequired<HTMLElement>(print, "[data-scene-frame]");
	const layer = frame.querySelector<HTMLElement>("[data-scene-burn]");
	return {
		scene,
		print,
		frame,
		image: selectRequired<HTMLImageElement>(frame, "img"),
		burn: layer && {
			layer,
			cover: selectRequired<HTMLImageElement>(layer, "img"),
		},
		copy: selectRequired<HTMLElement>(scene, "[data-scene-copy]"),
		mark: selectRequired<SVGSVGElement>(scene, "[data-scene-mark]"),
		sticker: scene.querySelector<HTMLElement>("[data-scene-sticker]"),
		left: 0,
		width: 0,
		overscan: 0,
		textLeft: 0,
		markLeft: 0,
	};
}

/** 摄影机向左平移时，鸽群朝反方向俯冲、拉升。每只鸟有不同的起飞时间与振翅相位。 */
function collectFlock(root: HTMLElement) {
	const birds = Array.from(
		root.querySelectorAll<SVGSVGElement>("[data-journey-bird]"),
		(bird, index) => ({
			bird,
			wing: selectRequired<SVGUseElement>(bird, "[data-journey-wing]"),
			lane: Math.sin(index * 2.4),
			depth: (1 + Math.cos(index * 3.7)) / 2,
		}),
	);
	return (
		progress: number,
		width: number,
		height: number,
		flight = 0,
	): void => {
		// 先让后排留在画框右侧，背板翻倒时再按远近拉开离场速度。
		const glide =
			progress - 0.055 * smoothstep(progressBetween(progress, 0.76, 1));
		const gather = smoothstep(progressBetween(glide, 0.75, 1));
		for (const [index, { bird, wing, lane, depth }] of birds.entries()) {
			const order = index / birds.length;
			const delay = 0.59 * order ** 0.72;
			const t =
				(glide - delay) / (0.96 - 0.26 * order) + gather * order * 0.235;
			const advance = flight * (0.8 + depth * 0.35);
			const x =
				-0.045 +
				1.11 * t +
				(depth - 0.5) * 0.095 * t +
				advance * (0.26 + order * 0.19);
			const isVisible = t > 0 && x < 1.08;
			bird.style.visibility = isVisible ? "visible" : "hidden";
			if (!isVisible) continue;

			const arc = Math.PI * t;
			const spread = lane * (Math.sin(arc) * 0.084 + t * 0.05);
			const y =
				0.5 +
				0.57 * Math.sin(arc) -
				0.48 * t +
				spread -
				gather * 0.11 -
				advance * (0.13 + depth * 0.14);
			const slope = ((0.57 * Math.PI * Math.cos(arc) - 0.48) * height) / width;
			const angle = Math.atan(slope) * 44 + lane * 8 + flight * 12;
			const scale =
				(0.28 + 0.93 * t) * (0.48 + depth * 0.64) * (1 + advance * 0.36);
			const beat = Math.sin(arc * 17 + index * 3.1 + advance * 14);
			bird.style.transform = `translate3d(${x * width}px, ${y * height}px, 0) translate(-50%, -50%) rotate(${angle}deg) scale(${scale})`;
			wing.style.transform = `scaleY(${0.5 + beat * 0.56}) skewX(${beat * 13}deg)`;
		}
	};
}

/** 第一幕与横向画卷共用滚动区间，页脚随 sticky 舞台自然离场。 */
function setupScenes(
	context: SetupContext,
	intro: IntroController,
): () => void {
	const { root, gsap, ScrollTrigger, signal } = context;
	const section = selectRequired<HTMLElement>(
		root,
		"[data-home-blinds-scenes]",
	);
	const viewport = selectRequired<HTMLElement>(
		section,
		"[data-scenes-viewport]",
	);
	const stage = selectRequired<HTMLElement>(root, "[data-blinds-stage]");
	const portal = selectRequired<HTMLElement>(stage, "[data-scenes-portal]");
	const portalImage = selectRequired<HTMLImageElement>(
		portal,
		"[data-scenes-portal-image]",
	);
	const renderFans = setupFans(context);
	const backdrop = selectRequired<HTMLElement>(stage, "[data-blinds-backdrop]");
	const paper = selectRequired<HTMLElement>(viewport, "[data-scenes-window]");
	const track = selectRequired<HTMLElement>(paper, "[data-scenes-track]");
	const draft = selectRequired<SVGSVGElement>(paper, "[data-scenes-draft]");
	const foreground = selectRequired<SVGSVGElement>(
		paper,
		"[data-scenes-foreground]",
	);
	const passes = Array.from(
		foreground.querySelectorAll<SVGGElement>("[data-foreground-pass]"),
		(element) => ({ element, center: Number(element.dataset.foregroundPass) }),
	);
	const board = selectRequired<HTMLElement>(paper, "[data-scenes-board]");
	const postcard = selectRequired<HTMLElement>(
		paper,
		"[data-journey-postcard]",
	);
	const author = selectRequired<HTMLElement>(postcard, "cite");
	const flock = selectRequired<HTMLElement>(track, "[data-scenes-flock]");
	const renderFlock = collectFlock(flock);
	const scenes = Array.from(
		track.querySelectorAll<HTMLElement>("[data-home-blinds-scene]"),
		collectScene,
	);
	const first = scenes[0];
	const last = scenes[scenes.length - 1];
	const handwriting = gsap.timeline({ paused: true });
	signal.addEventListener("abort", () => handwriting.revert(), { once: true });
	// pathLength 为 1，GSAP 默认对 px 取整会把整笔描线压成 1、0 两帧。
	for (const stroke of postcard.querySelectorAll<SVGPathElement>("path")) {
		const length = stroke.getTotalLength();
		handwriting.set(stroke, { opacity: 1 }).to(stroke, {
			strokeDashoffset: 0,
			autoRound: false,
			duration: Math.max(0.07, length / 540),
			ease: "sine.inOut",
		});
	}
	handwriting.to(author, { opacity: 1, duration: 0.28 }, "+=0.1");
	let isWriting = false;
	const stageMotion = { progress: 0 };
	let stageTarget = 0;
	let isInView = false;
	let renderedProgress = Number.NaN;
	let wasInView = false;
	let galleryStart = 0;
	let galleryEnd = 0;
	let viewportTop = 0;
	let renderedViewportTop = Number.NaN;

	// 量布局盒而非动画后的矩形，之后每一帧只写样式。
	const sizes = {
		stageWidth: 0,
		stageHeight: 0,
		viewportHeight: 0,
		photoX: 0,
		photoY: 0,
		photoWidth: 0,
		photoHeight: 0,
		viewportScale: 0,
		gapY: 0,
		bandWidth: 0,
		heroWidth: 0,
		heroHeight: 0,
		windowWidth: 0,
		windowHeight: 0,
		travel: 0,
		outroDistance: 0,
	};
	// 每次从未倾斜的排版盒量取末幅位置，刷新后在同一帧重绘当前进度。
	const restorePrint = (): void => {
		if (last.print.parentElement === postcard) {
			last.scene.prepend(last.print);
			last.scene.append(last.mark);
			track.append(flock);
			last.mark.style.removeProperty("--flight");
			last.mark.style.removeProperty("transform");
		}
		board.style.removeProperty("transform");
		board.style.removeProperty("opacity");
		postcard.style.removeProperty("visibility");
		paper.style.removeProperty("--gather");
	};
	const measure = (): void => {
		restorePrint();
		const stageBounds = stage.getBoundingClientRect();
		const viewportBounds = viewport.getBoundingClientRect();
		sizes.stageWidth = stageBounds.width;
		sizes.stageHeight = stageBounds.height;
		sizes.viewportHeight = viewportBounds.height;

		// 完整图片放大到 hero 拼图宽度；先写 CSS 变量，横排量尺寸时才拿到正确落位
		const naturalW = portalImage.naturalWidth || 16;
		const naturalH = portalImage.naturalHeight || 9;
		const heroScale = Math.min(
			(sizes.stageWidth * HERO_WIDTH_SHARE) / naturalW,
			(sizes.stageHeight * HERO_HEIGHT_SHARE) / naturalH,
		);
		sizes.heroWidth = naturalW * heroScale;
		sizes.heroHeight = naturalH * heroScale;
		stage.style.setProperty(
			"--home-blinds-hero-half",
			`${sizes.heroHeight / 2}px`,
		);

		const gapY = intro.measure(sizes.heroWidth, sizes.heroHeight);
		sizes.gapY = gapY;
		// 横向一次展开到位：之后只做垂直扩张，不再改变宽度
		sizes.bandWidth = sizes.heroWidth;
		stage.style.setProperty(
			"--home-blinds-band-half",
			`${sizes.bandWidth / 2}px`,
		);
		stage.style.setProperty("--home-blinds-gap-y", `${sizes.gapY}px`);
		const bounds = paper.getBoundingClientRect();
		const origin = track.getBoundingClientRect();
		sizes.windowWidth = bounds.width;
		sizes.windowHeight = bounds.height;
		for (const scene of scenes) {
			const frame = scene.print.getBoundingClientRect();
			scene.left = frame.left - origin.left;
			scene.width = frame.width;
			scene.overscan =
				Number.parseFloat(getComputedStyle(scene.image).width) - frame.width;
			scene.textLeft = scene.copy.getBoundingClientRect().left - origin.left;
			scene.markLeft = scene.mark.getBoundingClientRect().left - origin.left;
		}
		const end = last.scene.getBoundingClientRect();
		sizes.travel = Math.max(0, end.right - origin.left - bounds.width);
		sizes.outroDistance =
			sizes.viewportHeight *
			Number(
				getComputedStyle(section).getPropertyValue(
					"--home-blinds-outro-screens",
				),
			);
		const launchY = last.mark.getBoundingClientRect().top - origin.top;
		flock.style.setProperty(
			"--mark",
			`${launchY}px auto auto ${last.markLeft - sizes.travel}px`,
		);
		const card = postcard.getBoundingClientRect();
		const print = last.print.getBoundingClientRect();
		const fromX = bounds.left + last.left - sizes.travel - card.left;
		const fromY = bounds.top + print.top - origin.top - card.top;
		postcard.style.setProperty("--from-x", `${fromX}px`);
		postcard.style.setProperty("--from-y", `${fromY}px`);
		postcard.style.setProperty("--from-width", `${print.width}px`);
		postcard.style.setProperty("--from-height", `${print.height}px`);

		// 用轨道内的相对位置消除当前横移，刷新和回滚时仍落在同一取景点。
		const photo = first.frame.getBoundingClientRect();
		sizes.photoWidth = photo.width;
		sizes.photoHeight = photo.height;
		sizes.photoX =
			bounds.left - stageBounds.left + first.left + photo.width / 2;
		sizes.photoY =
			bounds.top -
			viewportBounds.top +
			photo.top -
			origin.top +
			photo.height / 2;

		const { naturalWidth, naturalHeight } = portalImage;
		if (!naturalWidth || !naturalHeight) return;
		sizes.viewportScale = Math.max(
			sizes.stageWidth / naturalWidth,
			sizes.stageHeight / naturalHeight,
		);
		portalImage.style.width = `${naturalWidth * sizes.viewportScale}px`;
		portalImage.style.height = `${naturalHeight * sizes.viewportScale}px`;
	};

	const images = [portalImage, first.image];
	const pendingImages = new Set(
		images.filter((image) => !image.hasAttribute("src") || !image.complete),
	);

	/** 把过渡图片裁到指定矩形；图片本身始终按「覆盖该矩形」重新缩放 */
	const renderPortal = (
		width: number,
		height: number,
		centerX: number,
		centerY: number,
		overscan: number,
	): void => {
		const visible = width > 1 && height > 0.5;
		portal.style.visibility = visible ? "visible" : "hidden";
		if (!visible) return;
		const left = clamp(centerX - width / 2, 0, sizes.stageWidth);
		const right = clamp(centerX + width / 2, 0, sizes.stageWidth);
		const top = clamp(centerY - height / 2, 0, sizes.stageHeight);
		const bottom = clamp(centerY + height / 2, 0, sizes.stageHeight);
		portal.style.clipPath = `inset(${top}px ${sizes.stageWidth - right}px ${sizes.stageHeight - bottom}px ${left}px)`;
		const { naturalWidth, naturalHeight } = portalImage;
		if (!naturalWidth || !naturalHeight || sizes.viewportScale <= 0) {
			portalImage.style.transform = "translate(-50%, -50%)";
			return;
		}
		const scale = Math.max(
			(width + overscan) / (naturalWidth * sizes.viewportScale),
			height / (naturalHeight * sizes.viewportScale),
		);
		portalImage.style.transform = `translate(-50%, -50%) translate(${centerX - sizes.stageWidth / 2}px, ${centerY - sizes.stageHeight / 2}px) scale(${scale})`;
	};

	/**
	 * 第一幕：图片先从两半列表的缝隙里一次性横向展开到最终宽度，
	 * 之后只做垂直扩张，长到完整 hero 图片时左右「以 / 及」退场；
	 * 技术栈随后缩成图片上下的两行，最后所有字朝图片掉落，图片收进画卷首幅。
	 */
	const renderBackdrop = (progress: number): void => {
		const backdropOpacity =
			1 - smoothstep(progressBetween(progress, EXIT_START, SETTLE_END));
		backdrop.style.opacity = String(backdropOpacity);
		backdrop.style.visibility = backdropOpacity > 0 ? "visible" : "hidden";

		const horizontal = smoothstep(
			progressBetween(progress, LINE_START, LINE_END),
		);
		const open = smoothstep(progressBetween(progress, OPEN_START, OPEN_END));
		const settle = smoothstep(
			progressBetween(progress, SETTLE_START, SETTLE_END),
		);

		// 横向一次展开到位，纵向从细条长到完整 hero 图片（16:9 原图不裁切）
		let width = sizes.heroWidth * horizontal;
		let height = IMAGE_STRIP_HEIGHT * horizontal;
		let centerX = sizes.stageWidth / 2;
		let centerY = sizes.gapY;

		if (open > 0) {
			height += (sizes.heroHeight - height) * open;
			centerY += (sizes.stageHeight / 2 - centerY) * open;
		}
		if (settle > 0) {
			width += (sizes.photoWidth - width) * settle;
			height += (sizes.photoHeight - height) * settle;
			centerX += (sizes.photoX - centerX) * settle;
			centerY += (sizes.photoY + viewportTop - centerY) * settle;
		}

		// 取景框内的图比框宽，交接前同步预留这段横向视差。
		renderPortal(width, height, centerX, centerY, first.overscan * settle);
		stage.style.setProperty("--home-blinds-image-half", `${width / 2}px`);
		stage.style.setProperty("--home-blinds-image-height", `${height}px`);
		stage.style.setProperty("--home-blinds-image-center", `${centerY}px`);
		intro.render(progress, centerY, height);
	};

	// 近景只看实际滚动位置，没有定时补间，反向滚动时沿原路退回。
	const renderForeground = (progress: number): void => {
		for (const { element, center } of passes) {
			const distance = (center - progress) / FOREGROUND_HALF_SPAN;
			const visible = Math.abs(distance) < 1;
			element.style.visibility = visible ? "visible" : "hidden";
			if (visible) {
				const x = distance * sizes.windowWidth * 0.63;
				foreground.style.transform = `translate3d(${x}px, 0, 0)`;
			}
		}
	};

	const renderPostcard = (outro: number): void => {
		if (outro === 0) {
			if (last.print.parentElement === postcard) restorePrint();
			if (isWriting) {
				handwriting.pause(0);
				isWriting = false;
			}
			return;
		}
		// 末幅脱离背板，仍使用同一张图。回滚时先撑开取景角，再立起背板。
		if (last.print.parentElement !== postcard) {
			postcard.append(last.print);
			flock.style.removeProperty("transform");
			flock.append(last.mark);
			paper.append(flock);
		}
		const tilt = smoothstep(progressBetween(outro, 0, 0.34));
		const gather = smoothstep(progressBetween(outro, 0.34, 0.62));
		const center = smoothstep(progressBetween(outro, 0.04, 0.58));
		board.style.transform = `perspective(${sizes.windowHeight * 1.6}px) rotateX(${90 * tilt}deg)`;
		board.style.opacity = String(
			1 - smoothstep(progressBetween(tilt, 0.68, 1)),
		);
		postcard.style.visibility = "visible";
		postcard.style.setProperty("--center", String(center));
		postcard.style.setProperty("--rest", String(1 - center));
		paper.style.setProperty("--gather", String(gather));
		if (gather === 1 && !isWriting) {
			handwriting.play(0);
			isWriting = true;
		} else if (gather === 0 && isWriting) {
			handwriting.pause(0);
			isWriting = false;
		}
	};

	const renderJourney = (position: number): void => {
		const outro = progressBetween(position, OUTRO_START, OUTRO_END);
		renderPostcard(outro);
		const appear = smoothstep(
			progressBetween(position, SETTLE_START, PHOTO_HANDOFF),
		);
		paper.style.opacity = String(appear);
		if (!appear) {
			if (first.scene.classList.contains("is-reading")) {
				for (const { scene } of scenes) scene.classList.remove("is-reading");
			}
			return;
		}

		const progress = progressBetween(position, TRAVEL_START, TRAVEL_END);
		const offset = progress * sizes.travel;
		const width = sizes.windowWidth;
		track.style.transform = `translate3d(${-offset}px, 0, 0)`;
		draft.style.transform = `translate3d(${-progress * width}px, 0, 0)`;
		// 飞行层沿用轨道中的原节点，只有背板倒下时才切换到取景窗坐标。
		const flight = progressBetween(outro, 0, 0.36);
		if (outro > 0) {
			const lift = Math.sin(flight * Math.PI);
			const x = width * 0.68 * flight;
			const y = -sizes.windowHeight * (0.54 * flight + 0.04 * lift);
			last.mark.style.setProperty("--flight", String(flight));
			last.mark.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${lift * 12}deg) scale(${1 + 2.5 * smoothstep(flight)})`;
		} else {
			flock.style.transform = `translate3d(${offset}px, 0, 0)`;
		}
		renderFlock(
			Math.min(position, OUTRO_START) - PHOTO_HANDOFF,
			width,
			sizes.windowHeight,
			flight,
		);
		first.image.style.visibility =
			position < PHOTO_HANDOFF ? "hidden" : "visible";
		// 首屏的两枚图标错开入场，后面按图标自身的位置框选，避免跟着远处的标题提前显现。
		const secondEntry = progressBetween(
			position,
			PHOTO_HANDOFF,
			TRAVEL_START + 0.07,
		);
		for (const shot of scenes) {
			const left = shot.left - offset;
			const right = left + shot.width;
			const textX = shot.textLeft - offset;
			if (textX > width) {
				shot.scene.classList.remove("is-reading");
			} else if (
				textX < width * 0.86 &&
				position >= (shot === first ? 0.965 : PHOTO_HANDOFF)
			) {
				shot.scene.classList.add("is-reading");
			}
			if (right < -width * 0.4 || left > width * 1.28) continue;

			const markEntry =
				shot === first
					? appear
					: Math.min(
							secondEntry,
							progressBetween(
								width - shot.markLeft + offset,
								width * 0.08,
								width * 0.43,
							),
						);
			shot.mark.style.setProperty("--mark-entry", String(markEntry));

			// 首图以居中裁切接住上一幕。其余图片从最右端开始，随框左移向右滑足余量。
			const scan =
				shot === first
					? 0.5 * clamp(right / (shot.left + shot.width), 0, 1)
					: clamp(right / (width + shot.width), 0, 1);
			const pan =
				shot === last && outro > 0
					? `calc(${-shot.overscan * scan}px * var(--rest))`
					: `${-shot.overscan * scan}px`;
			shot.image.style.transform = `translate3d(${pan}, 0, 0)`;
			if (shot.burn) {
				// 画框中心从视口 66% 走到 39% 时完成换图，给两张照片都留出停留区间。
				const { layer, cover } = shot.burn;
				const center = (left + shot.width / 2) / width;
				const burn = shot.image.naturalWidth
					? progressBetween(0.66 - center, 0, 0.27)
					: 0;
				layer.hidden = burn === 1;
				layer.classList.toggle("is-burning", burn > 0 && burn < 1);
				layer.style.setProperty("--burn", String(burn));
				cover.style.transform = shot.image.style.transform;
			}
			if (shot !== first) {
				const entry = smoothstep(
					progressBetween(width - left, 0, width * 0.29),
				);
				shot.print.style.setProperty("--reveal", String(entry * appear));
			}
			if (shot.sticker) {
				const drift = (0.5 - scan) * width * 0.072;
				shot.sticker.style.translate = `${drift}px 0`;
			}
		}
	};

	function renderStage(force = false): void {
		if (signal.aborted) return;
		const position = stageMotion.progress;
		if (
			!force &&
			position === renderedProgress &&
			isInView === wasInView &&
			(position >= PHOTO_HANDOFF || viewportTop === renderedViewportTop)
		)
			return;
		const fan = progressBetween(position, 0, FAN_END);
		renderFans(fan);
		// 扇面下沿留有两块三角空隙，等双扇交叠再从空隙透出下一幕。
		const opacity =
			isInView && position < PHOTO_HANDOFF
				? smoothstep(progressBetween(fan, FAN_BLEND_START, FAN_HANDOFF))
				: 0;
		// 交接期间正文静止，只在进场或重新测量时准备一次排版。
		if (
			opacity > 0 &&
			(force ||
				!wasInView ||
				renderedProgress < FAN_END * FAN_BLEND_START ||
				position > INTRO_START ||
				renderedProgress > INTRO_START)
		) {
			renderBackdrop(position);
		}
		renderedProgress = position;
		renderedViewportTop = viewportTop;
		stage.style.opacity = String(opacity);
		stage.style.visibility = opacity > 0 ? "visible" : "hidden";
		if (!isInView && !wasInView && !force) return;
		wasInView = isInView;

		if (isInView) renderJourney(position);
	}

	const advanceStage = gsap.quickTo(stageMotion, "progress", {
		duration: REVEAL_CATCH_UP_DURATION,
		ease: "power3.out",
		onUpdate: () => renderStage(),
	});
	const syncScroll = (trigger: ScrollTriggerInstance, settle = false): void => {
		if (signal.aborted) return;
		const scroll = window.scrollY;
		// 第一幕占 REVEAL_SCREENS 屏，进入时一屏，粘滞后余下几屏给正文与展开。
		galleryStart =
			trigger.start +
			(REVEAL_SCREENS - 1) * sizes.stageHeight +
			sizes.viewportHeight;
		galleryEnd = trigger.end - sizes.viewportHeight;
		// 快速跨过粘滞边界时，首幅取景框会随页面离场。
		viewportTop =
			Math.max(0, galleryStart - sizes.viewportHeight - scroll) +
			Math.min(0, galleryEnd - scroll);
		stage.style.clipPath =
			viewportTop < 0 ? `inset(0 0 ${-viewportTop}px 0)` : "";
		isInView = scroll > trigger.start && scroll < trigger.end;
		const outroStart = galleryEnd - sizes.outroDistance;
		const gallery = progressBetween(scroll, galleryStart, outroStart);
		const reveal = progressBetween(scroll, trigger.start, galleryStart);
		const outro = progressBetween(scroll, outroStart, galleryEnd);
		renderForeground(
			progressBetween(PHOTO_HANDOFF + gallery, TRAVEL_START, TRAVEL_END),
		);
		let target = reveal + gallery + (OUTRO_END - OUTRO_START) * outro;
		// 图片没就位时先停在展开之前：正文和列表可以照常滚动，别让图片带着空底张开
		if (isInView && pendingImages.size > 0)
			target = Math.min(target, LINE_START);

		if (target !== stageTarget) {
			stageTarget = target;
			advanceStage(target).duration(
				Math.min(
					STAGE_MAX_DURATION,
					Math.max(
						STAGE_MIN_DURATION,
						Math.abs(target - stageMotion.progress) * REVEAL_CATCH_UP_DURATION,
					),
				),
			);
		}
		// 离屏时落到对应端点。页脚刚出现时舞台仍在屏内，补间继续收场。
		if ((settle || !isInView) && stageMotion.progress !== target) {
			advanceStage.tween.progress(1, true).pause();
		}
		renderStage(settle);
	};

	measure();
	const rootTrigger = ScrollTrigger.create({
		id: "home-blinds-fixed-stage",
		trigger: section,
		start: "top bottom",
		end: "bottom top",
		onUpdate: (self) => syncScroll(self),
	});
	syncScroll(rootTrigger, true);

	for (const image of pendingImages) {
		const finish = (): void => {
			pendingImages.delete(image);
			requestScrollTriggerRefresh(ScrollTrigger);
		};
		image.addEventListener("load", finish, { once: true, signal });
		image.addEventListener("error", finish, { once: true, signal });
	}

	for (const { burn, image } of scenes) {
		if (burn && !image.naturalWidth)
			image.addEventListener("load", () => renderStage(true), {
				once: true,
				signal,
			});
	}

	const handleRefresh = (): void => {
		measure();
		syncScroll(rootTrigger);
		renderStage(true);
	};
	ScrollTrigger.addEventListener("refresh", handleRefresh);

	let lastWheelTime = Number.NEGATIVE_INFINITY;
	let horizontalGesture = false;
	viewport.addEventListener(
		"wheel",
		(event) => {
			if (event.ctrlKey || !event.cancelable || scrollConsumedBy(event.target))
				return;
			const scroll = window.scrollY;
			if (event.timeStamp - lastWheelTime > WHEEL_AXIS_IDLE) {
				horizontalGesture =
					scroll >= galleryStart &&
					scroll <= galleryEnd &&
					Math.abs(event.deltaX) > 1.2 * Math.abs(event.deltaY);
			}
			lastWheelTime = event.timeStamp;
			if (!horizontalGesture || scroll < galleryStart || scroll > galleryEnd)
				return;
			// 一次双轴手势锁定主方向，余下的纵向抖量不在临界点改变页面坐标。
			const unit =
				event.deltaMode === WheelEvent.DOM_DELTA_LINE
					? 16
					: event.deltaMode === WheelEvent.DOM_DELTA_PAGE
						? sizes.stageHeight
						: 1;
			event.preventDefault();
			window.scrollTo({
				top: clamp(
					scroll + event.deltaX * unit * 1.8,
					Math.ceil(galleryStart),
					Math.floor(galleryEnd),
				),
				behavior: "instant",
			});
		},
		{ passive: false, signal },
	);

	return () => {
		restorePrint();
		for (const { element } of passes)
			element.style.removeProperty("visibility");
		foreground.style.removeProperty("transform");
		for (const name of [
			"--from-x",
			"--from-y",
			"--from-width",
			"--from-height",
			"--rest",
			"--center",
		]) {
			postcard.style.removeProperty(name);
		}
		advanceStage.tween.kill();
		rootTrigger.kill();
		ScrollTrigger.removeEventListener("refresh", handleRefresh);
		stage.style.opacity = "0";
		stage.style.visibility = "hidden";
		stage.style.removeProperty("clip-path");
		backdrop.style.opacity = "1";
		backdrop.style.visibility = "visible";
		paper.style.removeProperty("opacity");
		track.style.removeProperty("transform");
		draft.style.removeProperty("transform");
		first.image.style.removeProperty("visibility");
		for (const { scene, print, image, sticker, mark, burn } of scenes) {
			scene.classList.remove("is-reading");
			print.style.removeProperty("--reveal");
			mark.style.removeProperty("--mark-entry");
			image.style.removeProperty("transform");
			if (burn) {
				burn.layer.hidden = false;
				burn.layer.classList.remove("is-burning");
				burn.layer.style.removeProperty("--burn");
				burn.cover.style.removeProperty("transform");
			}
			sticker?.style.removeProperty("translate");
		}
		flock.style.removeProperty("transform");
		flock.style.removeProperty("--mark");
		renderFlock(0, 0, 0);
	};
}

type IntroController = {
	/** 量一次技术栈 FLIP 终点、横排终点与两侧时间轴行距，返回列表空隙中线 y */
	measure: (imageWidth: number, imageHeight: number) => number;
	render: (progress: number, imageCenter: number, imageHeight: number) => void;
	destroy: () => void;
};

/**
 * 第一幕技术陈述：正文固定不动，普通词按阅读顺序逐个消失；
 * 全部消失后，主题色技术栈从正文原位飞向中央列表（FLIP）。
 * 图片张开后，两半列表被推向上下两侧；图片放大成 hero 尺寸时，
 * 技术栈再缩成图片上下的两行横排，左右 AI/绘图从上下弹入，
 * 最后所有字朝图片掉落退场。两侧时间轴按顺序在左右边缘轮询显示。
 */
function setupIntro(context: SetupContext): IntroController {
	const { root, gsap } = context;
	const intro = selectRequired<HTMLElement>(root, "[data-home-blinds-intro]");
	const normalWords = Array.from(
		intro.querySelectorAll<HTMLElement>("[data-intro-word]"),
	);
	const keyWords = Array.from(
		intro.querySelectorAll<HTMLElement>("[data-intro-key]"),
	);
	const list = selectRequired<HTMLElement>(intro, "[data-intro-list]");
	const halves = Array.from(
		intro.querySelectorAll<HTMLElement>("[data-intro-half]"),
	);
	const items = Array.from(
		intro.querySelectorAll<HTMLElement>("[data-intro-item]"),
	);
	const rowWords = Array.from(
		intro.querySelectorAll<HTMLElement>("[data-intro-row-word]"),
	);
	const timeline = selectRequired<HTMLElement>(intro, "[data-intro-timeline]");
	const timelineTrack = selectRequired<HTMLElement>(
		timeline,
		"[data-intro-timeline-track]",
	);
	const timelineItems = Array.from(
		timeline.querySelectorAll<HTMLElement>("[data-intro-timeline-item]"),
	);
	const alsoLabels = Array.from(
		root.querySelectorAll<HTMLElement>("[data-intro-also]"),
	);
	const asides = Array.from(
		intro.querySelectorAll<HTMLElement>("[data-intro-aside]"),
		(label) => ({ label, line: selectRequired<SVGPathElement>(label, "path") }),
	);

	// 每个技术栈从正文原位飞向列表终点的 FLIP 参数，量尺寸后重建
	type KeyPlan = { dx: number; dy: number; scale: number };
	// 列表条目缩向图片上下横排的落位；y 在渲染时按图片当前高度动态贴合
	type RowPlan = {
		targetX: number;
		restX: number;
		restY: number;
		wordCenterInRow: number;
		rowHeight: number;
		scale: number;
		direction: -1 | 1;
	};
	let keyPlans: KeyPlan[] = [];
	let rowPlans: RowPlan[] = [];
	let rowGap = 0;
	let trackHeight = 0;
	let renderedIntro = Number.NaN;
	/** 「以 / 及」上一次写进 filter 的模糊半径，避免稳态逐帧重绘大字号字形 */
	const alsoBlur: number[] = [];

	gsap.set(intro, { autoAlpha: 1 });
	gsap.set(normalWords, { autoAlpha: 1 });
	gsap.set(keyWords, { autoAlpha: 1, x: 0, y: 0, scale: 1 });
	gsap.set(list, { autoAlpha: 0 });

	/**
	 * 正文与技术栈共用一条时间轴：
	 * ① 普通词按阅读顺序逐个消失（正文本身不移动）；
	 * ② 剩下的技术栈从原位飞到列表终点，边飞边放大到列表字号；
	 * ③ 飞抵后隐藏正文里的副本，换上静态列表。
	 * 时间轴整体映射到 INTRO_START～INTRO_END 这段滚动：
	 * 逐词消失靠 stagger 摊开、单字动作很轻，可以走快一点；
	 * 技术栈的 FLIP 是一次跨半屏的位移，必须占掉这段的大半，否则像被拽过去。
	 */
	const motion = gsap.timeline({ paused: true });
	motion
		.to(
			normalWords,
			{
				autoAlpha: 0,
				scale: 0.58,
				duration: 0.14,
				stagger: { amount: 0.38, from: "start" },
				ease: "power1.in",
			},
			0.02,
		)
		.to(
			keyWords,
			{
				x: (index: number) => keyPlans[index]?.dx ?? 0,
				y: (index: number) => keyPlans[index]?.dy ?? 0,
				scale: (index: number) => keyPlans[index]?.scale ?? 1,
				duration: 0.24,
				stagger: 0.018,
				ease: "power2.inOut",
			},
			0.58,
		)
		.set(keyWords, { autoAlpha: 0 }, 0.95)
		.set(list, { autoAlpha: 1 }, 0.95);
	motion.duration(1);

	const measure = (imageWidth: number, imageHeight: number): number => {
		// invalidate 会让 GSAP 从元素「当前状态」重新记录起点：刷新（图片就绪 / 字体就绪 /
		// 窗口尺寸变化）若发生在列表态，时间轴还停在末尾，起点就会被记成终态——正文的词
		// 记成已消失、列表记成已显示，之后怎么回滚都回不到正文，只剩列表。先倒回起点再量。
		motion.progress(0);
		// 先清掉上一轮 FLIP / 横排位移，否则量到的源位置会包含 transform
		gsap.set(keyWords, { x: 0, y: 0, scale: 1 });
		gsap.set(halves, { x: 0, y: 0 });
		gsap.set(items, { x: 0, y: 0, scale: 1, opacity: 1 });

		const introRect = intro.getBoundingClientRect();
		trackHeight = introRect.height;
		// 图片展开后才描线，根据未变形的原图和两侧余白确定起点、折点及文字基线。
		const gutter = (introRect.width - imageWidth) / 2;
		const margin = introRect.width * 0.018;
		const elbow = gutter * 0.76;
		for (const { label, line } of asides) {
			const isRight = label.dataset.side === "right";
			const isTop = label.dataset.side === "top-left";
			const x = (fromEdge: number) =>
				isRight ? introRect.width - fromEdge : fromEdge;
			const pinX = x(gutter + imageWidth * (isTop ? 0.23 : 0.29));
			const pinY =
				trackHeight / 2 +
				imageHeight * (isTop ? -0.37 : isRight ? -0.19 : 0.17);
			const labelY =
				pinY + imageHeight * (isTop ? 0.09 : isRight ? 0.22 : 0.14);
			label.style.setProperty("--pin-x", `${pinX}px`);
			label.style.setProperty("--pin-y", `${pinY}px`);
			label.style.setProperty("--label-x", `${x(isRight ? elbow : margin)}px`);
			label.style.setProperty("--label-y", `${labelY}px`);
			label.style.setProperty("--label-width", `${elbow - margin}px`);
			line.setAttribute(
				"d",
				`M${pinX} ${pinY}H${x(gutter * 0.91)}L${x(elbow)} ${labelY}H${x(margin)}`,
			);
		}
		const firstRow = timelineItems[0];
		const secondRow = timelineItems[1];
		rowGap =
			firstRow && secondRow ? secondRow.offsetTop - firstRow.offsetTop : 0;

		// 图片从两半列表之间的空隙里长出
		const above = halves[0]?.getBoundingClientRect();
		const below = halves[1]?.getBoundingClientRect();
		const gapY =
			above && below
				? (above.bottom + below.top) / 2 - introRect.top
				: introRect.height / 2;

		keyPlans = keyWords.map((key, index) => {
			const target = items[index];
			if (!target) return { dx: 0, dy: 0, scale: 1 };
			const sourceRect = key.getBoundingClientRect();
			const targetRect = target.getBoundingClientRect();
			const sourceSize = Number.parseFloat(getComputedStyle(key).fontSize);
			const targetSize = Number.parseFloat(getComputedStyle(target).fontSize);
			return {
				dx:
					targetRect.left +
					targetRect.width / 2 -
					(sourceRect.left + sourceRect.width / 2),
				dy:
					targetRect.top +
					targetRect.height / 2 -
					(sourceRect.top + sourceRect.height / 2),
				scale: sourceSize > 0 ? targetSize / sourceSize : 1,
			};
		});

		rowPlans = items.map((item, index) => {
			const target = rowWords[index];
			if (!target)
				return {
					targetX: 0,
					restX: 0,
					restY: 0,
					wordCenterInRow: 0,
					rowHeight: 0,
					scale: 1,
					direction: 1,
				};
			const sourceRect = item.getBoundingClientRect();
			const targetRect = target.getBoundingClientRect();
			const sourceSize = Number.parseFloat(getComputedStyle(item).fontSize);
			const targetSize = Number.parseFloat(getComputedStyle(target).fontSize);
			const half = item.closest<HTMLElement>("[data-intro-half]");
			const row = target.parentElement as HTMLElement | null;
			return {
				targetX: targetRect.left + targetRect.width / 2,
				restX: sourceRect.left + sourceRect.width / 2,
				restY: sourceRect.top + sourceRect.height / 2,
				wordCenterInRow: target.offsetTop + target.offsetHeight / 2,
				rowHeight: row?.offsetHeight ?? target.offsetHeight,
				scale: sourceSize > 0 ? targetSize / sourceSize : 1,
				direction: half?.dataset.introHalf === "above" ? -1 : 1,
			};
		});

		motion.invalidate();
		renderedIntro = Number.NaN;
		return gapY;
	};

	const render = (
		progress: number,
		imageCenter: number,
		imageHeight: number,
	): void => {
		const text = progressBetween(progress, INTRO_START, INTRO_END);
		if (text !== renderedIntro) {
			renderedIntro = text;
			motion.progress(text);
		}

		// 两侧时间轴：整列从视口底部一路滑到顶部，只在经过中线附近时显形；
		// 图片开始横向展开时整层退场
		const timelineFade =
			1 - smoothstep(progressBetween(progress, LINE_START, LINE_START + 0.03));
		timeline.style.opacity = String(timelineFade);
		const slots = Math.max(0, timelineItems.length - 1);
		const travel = trackHeight + slots * rowGap;
		timelineTrack.style.transform = `translate3d(0, ${-text * travel}px, 0)`;
		for (const [index, item] of timelineItems.entries()) {
			// 从视口底部升到顶部：只在上下边缘做短淡出，进入视口后保持清晰
			const itemCenter =
				trackHeight + index * rowGap - text * travel + item.offsetHeight / 2;
			const edge = Math.max(24, trackHeight * 0.1);
			const fade = clamp(
				Math.min(itemCenter, trackHeight - itemCenter) / edge,
				0,
				1,
			);
			item.style.opacity = String(fade);
		}

		const open = smoothstep(progressBetween(progress, OPEN_START, OPEN_END));
		const half = Math.max(0, imageHeight / 2);
		const imageTop = imageCenter - half;
		const imageBottom = imageCenter + half;

		// 图片每长高一点，两半文字就往外让一点，始终贴在图片上下边缘之外
		const push = half + INTRO_PUSH_GAP * open;
		for (const half of halves) {
			const direction = half.dataset.introHalf === "below" ? 1 : -1;
			half.style.transform = `translate3d(0, ${direction * push}px, 0)`;
		}

		// 「以 / 及」在编号入场时退开，给两侧批注腾出位置。
		const alsoIn = smoothstep(progressBetween(open, 0.28, 0.48));
		const alsoOut = smoothstep(
			progressBetween(progress, ASIDE_ENTER_START, ASIDE_ENTER_START + 0.06),
		);
		for (const [index, label] of alsoLabels.entries()) {
			const isTopLeft = label.dataset.side === "top-left";
			const slide = (isTopLeft ? -1 : 1) * 48 * alsoOut;
			label.style.opacity = String(alsoIn * (1 - alsoOut));
			// 模糊只在这两个窗口里真的在变，其余时候 blur(0) 也在逐帧重绘两个
			// 大字号字形；量化到 0.5px 并在归零时直接摘掉 filter，稳态一帧都不写
			const blur = Math.round(((1 - alsoIn) * 16 + alsoOut * 16) * 2) / 2;
			if (alsoBlur[index] !== blur) {
				alsoBlur[index] = blur;
				label.style.filter = blur > 0 ? `blur(${blur}px)` : "";
			}
			label.style.transform = `translate(${slide}px, ${slide}px) translateY(-50%)`;
		}

		// 技术栈从竖排缩向图片上下的两条横排；全部就位后逐字朝图片掉落退场
		const row = smoothstep(progressBetween(progress, ROW_START, ROW_END));
		const exit = progressBetween(progress, EXIT_START, EXIT_END);
		for (const [index, item] of items.entries()) {
			const plan = rowPlans[index];
			if (!plan) continue;
			// 横排贴着图片当前的上 / 下边缘，图片继续长高时文字跟着一起走
			const rowTop =
				plan.direction === -1
					? imageTop - ROW_EDGE_GAP - plan.rowHeight
					: imageBottom + ROW_EDGE_GAP;
			const targetY = rowTop + plan.wordCenterInRow;
			const sourceY = plan.restY + plan.direction * push;
			const delay = (index % 3) * 0.16;
			const itemExit = smoothstep(
				progressBetween(exit, delay, Math.min(1, delay + 0.55)),
			);
			const dx = (plan.targetX - plan.restX) * row;
			const dy = (targetY - sourceY) * row;
			const exitY = -plan.direction * TEXT_EXIT_DISTANCE * itemExit;
			const scale = 1 + (plan.scale - 1) * row;
			item.style.transform = `translate3d(${dx}px, ${dy + exitY}px, 0) scale(${scale})`;
			item.style.opacity = String(1 - itemExit);
			item.style.setProperty("--row-capsule", String(row));
		}

		// 先让文字失焦消失，再沿原路径从外端擦回编号，最后收掉编号。
		const asideIn = progressBetween(
			progress,
			ASIDE_ENTER_START,
			ASIDE_ENTER_END,
		);
		const asideOut = progressBetween(
			progress,
			ASIDE_EXIT_START,
			ASIDE_EXIT_END,
		);
		for (const [index, { label }] of asides.entries()) {
			const delay = index * ASIDE_STAGGER;
			const local = progressBetween(
				asideIn,
				delay,
				1 - (asides.length - 1) * ASIDE_STAGGER + delay,
			);
			const pin =
				easeOutBack(progressBetween(local, 0, 0.25)) *
				(1 - smoothstep(progressBetween(asideOut, 0.84, 1)));
			const trace =
				smoothstep(progressBetween(local, 0.19, 0.74)) *
				(1 - smoothstep(progressBetween(asideOut, 0.32, 0.87)));
			const caption =
				smoothstep(progressBetween(local, 0.74, 1)) *
				(1 - smoothstep(progressBetween(asideOut, 0, 0.32)));
			label.style.setProperty("--pin", String(pin));
			label.style.setProperty("--trace", String(trace));
			label.style.setProperty("--caption", String(caption));
		}
	};

	const destroy = (): void => {
		motion.kill();
		for (const { label, line } of asides) {
			label.removeAttribute("style");
			line.removeAttribute("d");
		}
		gsap.killTweensOf([...normalWords, ...keyWords, ...items, ...halves]);
		gsap.set(intro, { autoAlpha: 0 });
	};

	return { measure, render, destroy };
}

/** 固定且隐藏的图片不能依赖原生 lazy 的几何判断，改为观察正常文档流中的整层。 */
function setupStageImages({
	root,
	signal,
	ScrollTrigger,
}: SetupContext): () => void {
	const images = root.querySelectorAll<HTMLImageElement>(
		"img[data-home-blinds-src]",
	);
	const observer = new IntersectionObserver(
		(entries) => {
			if (signal.aborted || !entries.some((entry) => entry.isIntersecting))
				return;
			observer.disconnect();
			let assigned = false;
			for (const image of images) {
				const source = image.dataset.homeBlindsSrc;
				if (!source) continue;
				image.src = source;
				delete image.dataset.homeBlindsSrc;
				assigned = true;
			}
			// 图片补进来后文档高度可能变化，攒到下一帧统一重量 pin 起止点。
			if (assigned) requestScrollTriggerRefresh(ScrollTrigger);
		},
		// 提前一屏启用，历史坐标直接落进舞台时也会立即收到相交回调。
		{ rootMargin: `${window.innerHeight}px 0px` },
	);
	observer.observe(root);
	return () => observer.disconnect();
}

async function initializeHomeBlinds(root: HTMLElement, generation: number) {
	const [{ gsap }, { ScrollTrigger }] = await Promise.all([
		import("gsap"),
		import("gsap/ScrollTrigger"),
	]);

	if (generation !== bootGeneration || !root.isConnected || activeRoot !== root)
		return null;
	gsap.registerPlugin(ScrollTrigger);

	const abortController = new AbortController();
	const context: SetupContext = {
		root,
		gsap,
		ScrollTrigger,
		signal: abortController.signal,
	};

	/**
	 * 三层按序搭建，各自返回自己的 cleanup。
	 * 每层都用 selectRequired 取节点，缺一个就 throw，所以必须边搭边记：
	 * 若后面的层抛错而前面的层已经建好，那些 ScrollTrigger 再没有引用能清掉，
	 * 会一直挂在 ScrollTrigger 全局列表里对着游离节点更新（Swup 下每次导航都还在）。
	 * 逆序回滚，重复调用无副作用（栈已清空）。
	 */
	const cleanups: Array<() => void> = [];
	const teardown = () => {
		abortController.abort();
		while (cleanups.length > 0) cleanups.pop()?.();
	};

	try {
		const intro = setupIntro(context);
		cleanups.push(intro.destroy);
		cleanups.push(setupScenes(context, intro));
		cleanups.push(setupStageImages(context));
	} catch (error) {
		teardown();
		throw error;
	}

	// 字体替换会改变正文换行与列表行高，列表缝隙和图片几何都要重新量一次
	void document.fonts.ready.then(() => {
		if (!abortController.signal.aborted && root.isConnected)
			requestScrollTriggerRefresh(ScrollTrigger);
	});

	root.dataset.homeBlindsReady = "ready";
	// 与 hero 的 refresh 合并到同一帧：hero 是同步建 pin，这一层要等
	// await import("gsap") 之后才建，各自 refresh 会让先跑的那次量到还缺一层 pin-spacer
	// 的文档高度，pin 起止点因此偏掉（进首页后第二幕与影像层的滚动进度对不上）
	requestScrollTriggerRefresh(ScrollTrigger);

	return () => {
		teardown();
		delete root.dataset.homeBlindsReady;
	};
}

/**
 * Swup 容器被替换之前拆掉整层。
 * 只挂 astro:page-load 的话，清理会推迟到 content:replace 之后 ——
 * 那时被 pin 的 section 和 ScrollTrigger 自己插的 .pin-spacer 已经随容器一起摘掉，
 * 递增 generation 同时作废尚未完成的异步初始化。
 * 复位 activeRoot 后，下一次 bootHomeBlinds 会照常重建（非首页时两者同为 null，直接短路）。
 */
export function teardownHomeBlinds(): void {
	bootGeneration += 1;
	activeCleanup?.();
	activeCleanup = null;
	activeRoot = null;
}

export async function bootHomeBlinds(): Promise<void> {
	const nextRoot = document.getElementById("home-blinds");
	if (nextRoot === activeRoot) return;

	bootGeneration += 1;
	activeCleanup?.();
	activeCleanup = null;
	activeRoot = nextRoot;

	if (!nextRoot || !canInitialize(nextRoot)) {
		if (nextRoot) nextRoot.dataset.homeBlindsReady = "inactive";
		return;
	}

	// 断点重启或失败后再启用时，先恢复占位，ScrollTrigger 才能量到真实尺寸。
	delete nextRoot.dataset.homeBlindsReady;
	const generation = bootGeneration;
	try {
		// 只等 pin 建立，不等入场动画，供导航恢复历史坐标使用。
		const cleanup = await initializeHomeBlinds(nextRoot, generation);
		if (!cleanup) return;
		if (
			generation !== bootGeneration ||
			activeRoot !== nextRoot ||
			!nextRoot.isConnected
		) {
			cleanup();
			return;
		}
		activeCleanup = cleanup;
	} catch {
		// 初始化已逆序回滚；CSS 折叠整层，不让故障留下空白滚动区。
		if (
			generation === bootGeneration &&
			activeRoot === nextRoot &&
			nextRoot.isConnected
		) {
			nextRoot.dataset.homeBlindsReady = "fallback";
		}
	}
}
