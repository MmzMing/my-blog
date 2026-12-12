import {
	type BubbleMessage,
	loadCommentBubbles,
	startBubbleWall,
} from "@/utils/home-blinds-bubble-controller";
import { startBlindsImageRail } from "@/utils/home-blinds-image-rail-controller";
import { startBlindsMarquee } from "@/utils/home-blinds-marquee-controller";
import { requestScrollTriggerRefresh } from "@/utils/scroll-trigger-refresh";
import { scrollConsumedBy } from "@/utils/scroll-utils";

type Gsap = typeof import("gsap")["gsap"];
type ScrollTriggerPlugin = typeof import("gsap/ScrollTrigger")["ScrollTrigger"];
type ScrollTriggerInstance = ReturnType<ScrollTriggerPlugin["create"]>;
type GsapTimeline = ReturnType<Gsap["timeline"]>;

type HomeBlindsRuntimeConfig = {
	scenes: {
		sceneCount: number;
		bubbleMessages: BubbleMessage[];
		commentBubble: {
			enabled: boolean;
			serverURL: string;
			lang: string;
			weight: number;
		};
	};
};

type SetupContext = {
	root: HTMLElement;
	gsap: Gsap;
	ScrollTrigger: ScrollTriggerPlugin;
	config: HomeBlindsRuntimeConfig;
	signal: AbortSignal;
};

const DESKTOP_MEDIA_QUERY = "(min-width: 769px)";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const BLIND_COUNT = 8;
const BLIND_STAGGER_SHARE = 0.52;
const REVEAL_CATCH_UP_DURATION = 1.02;
const STAGE_MIN_DURATION = 0.14;
/* 一次跨度再大也在这个时长内收尾，减速曲线前段本来就快，不必拖长 */
const STAGE_MAX_DURATION = 0.62;
/* 第一幕滚动区间（0～1 对应「遮罩揭开 → 图片交给首张明信片」）：
   遮罩退场 → 正文逐词消失、技术栈飞入列表 →
   图片从两半列表的缝隙里横向展开 → 纵向张开 → 扩张 → 收进明信片图框。
   每段占多少滚动由「这一段有多少动作」决定：正文、碎片这类连续运动给长，
   淡入淡出与交接给短，避免「滚半屏没动静、再滚一下连跳三拍」。 */
const ENTRY_END = 0.07;
/** 站点数据交接后的磨砂百叶揭示：横条从下往上错峰打开 */
const GLASS_OPEN_START = 0.07;
const GLASS_OPEN_END = 0.18;
const INTRO_START = 0.22;
const INTRO_END = 0.46;
const LINE_START = 0.49;
const LINE_END = 0.555;
const OPEN_START = 0.555;
const OPEN_END = 0.675;
/** 竖向扩张到 1/3、左右「以 / 及」入场时，技术栈就开始缩成横排 */
const ROW_START = 0.6;
const ROW_END = 0.765;
/** 三颗批注气泡错峰入场：同一帧一起弹出来，才是「突兀」的根源 */
const ASIDE_ENTER_START = 0.665;
const ASIDE_ENTER_END = 0.81;
/** 留一小段静止区间，等全部字就位后再统一退场，避免末尾抖动 */
const EXIT_START = 0.85;
const EXIT_END = 0.905;
/** 气泡比正文晚半步退场，让批注在场时间足够读完 */
const ASIDE_EXIT_START = 0.868;
const ASIDE_EXIT_END = 0.918;
const SETTLE_START = 0.92;
const SETTLE_END = 0.978;
const PHOTO_HANDOFF = 0.985;
const PAPER_START = 0.92;
/** 图片开始时的水平细条高度（px） */
const IMAGE_STRIP_HEIGHT = 3;
/** hero 照片实际约 58vw，图片按这个宽度展开，完整原图不裁切 */
const HERO_WIDTH_SHARE = 0.58;
const HERO_HEIGHT_SHARE = 0.86;
/** 横排文字与图片边缘保持的固定间距（px），图片长高时跟着一起走 */
const ROW_EDGE_GAP = 20;
/** 技术栈退场时朝图片方向掉落的距离（px） */
const TEXT_EXIT_DISTANCE = 84;
/** 左右 AI/绘图弹入 / 收向图片的距离（px） */
const SIDE_ENTER_DISTANCE = 96;
const SIDE_EXIT_DISTANCE = 140;
/** 三颗气泡的起跑间隔（占入场窗口的比例）：错峰才有先后，不是整排一起蹦出来 */
const ASIDE_STAGGER = 0.09;
/** 技术栈两半被图片推到上下两侧时，与图片边缘保留的呼吸缝（px） */
const INTRO_PUSH_GAP = 26;
const SCENES_INTRO_SHARE = 0.18;
const SCENES_OUTRO_START = 0.82;
// 给成形和收场留出独立的播放时间，即使一次滚轮事件跨过整段也能按顺序跟上。
const GALLERY_START = 1;
const GALLERY_TRAVEL_START = 1.34;
const GALLERY_OUTRO_START = 1.88;
const GALLERY_END = 2.22;
const GALLERY_SIDE_SCALE = 0.8;
const GALLERY_OUTRO_SCALE = 0.9;
/** 真实留言达到这个条数才整池替换内置文案，否则混排 */
const COMMENT_MIN_FOR_PURE = 10;
const WHEEL_AXIS_IDLE = 150;
const SWAY_MAX_ANGLE = 6;
const SWAY_SPRING = 125;
/* 阻尼比 ≈ 0.67（临界值 2√k）：停手后几乎不过冲，摆回一次就稳住；
   原来是 11（≈0.49），收尾会反向多摆一下，看着像卡片在抖 */
const SWAY_DAMPING = 15;
const SWAY_RELEASE_DELAY = 48;
let activeRoot: HTMLElement | null = null;
let activeCleanup: (() => void) | null = null;
let bootGeneration = 0;

/** 一幕之内需要分层显示的所有元素 */
type SceneRefs = {
	card: HTMLElement;
	photo: HTMLElement;
	swing: HTMLElement;
	isVisible: boolean;
};

function clamp(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value));
}

/** 平滑收边：两端缓、中段快，入场行程不直来直去 */
function smoothstep(value: number) {
	return value * value * (3 - 2 * value);
}

/** 轻微过冲的弹跳曲线，给左右 AI/绘图做丝滑入场 */
function easeOutBack(value: number): number {
	const c1 = 1.70158;
	const c3 = c1 + 1;
	const x = clamp(value, 0, 1);
	return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2;
}

function progressBetween(value: number, start: number, end: number): number {
	return clamp((value - start) / (end - start), 0, 1);
}

/** 让同一块遮罩在左边缘串起各横条，整层只需一个 clip-path。 */
function renderShutter(element: HTMLElement, progress: number): void {
	element.style.visibility = progress === 1 ? "hidden" : "visible";
	if (progress === 0 || progress === 1) {
		element.style.clipPath = "none";
		return;
	}

	const points = Array.from({ length: BLIND_COUNT }, (_, index) => {
		const delay =
			((BLIND_COUNT - 1 - index) / (BLIND_COUNT - 1)) * BLIND_STAGGER_SHARE;
		const open = smoothstep(
			clamp((progress - delay) / (1 - BLIND_STAGGER_SHARE), 0, 1),
		);
		const top = (index / BLIND_COUNT) * 100;
		const bottom = ((index + 1 - open) / BLIND_COUNT) * 100;
		return `0 ${top}%, 100% ${top}%, 100% ${bottom}%, 0 ${bottom}%`;
	});
	element.style.clipPath = `polygon(${points.join(", ")})`;
}

function selectRequired<T extends Element>(
	root: ParentNode,
	selector: string,
): T {
	const element = root.querySelector<T>(selector);
	if (!element) throw new Error(`缺少首页影像交互节点：${selector}`);
	return element;
}

function parseRuntimeConfig(root: HTMLElement): HomeBlindsRuntimeConfig {
	const configNode = selectRequired<HTMLScriptElement>(
		root,
		"[data-home-blinds-config]",
	);
	return JSON.parse(configNode.textContent ?? "{}") as HomeBlindsRuntimeConfig;
}

function canInitialize(root: HTMLElement) {
	return (
		root.dataset.homeBlindsEnabled === "true" &&
		window.matchMedia(DESKTOP_MEDIA_QUERY).matches &&
		!window.matchMedia(REDUCED_MOTION_QUERY).matches
	);
}

function collectScene(card: HTMLElement): SceneRefs {
	return {
		card,
		photo: selectRequired<HTMLElement>(card, "[data-scene-frame]"),
		swing: selectRequired<HTMLElement>(card, "[data-scene-swing]"),
		isVisible: false,
	};
}

/** 字幕沿纸边依次露出，滚回去和退场时都复用同一组裁切。 */
function createSceneCaption(gsap: Gsap, card: HTMLElement): GsapTimeline {
	const title = selectRequired<HTMLElement>(card, "[data-scene-title]");
	const date = card.querySelector<HTMLElement>("[data-scene-date]");
	const divider = selectRequired<HTMLElement>(
		card,
		"[data-scene-band-divider]",
	);
	const note = selectRequired<HTMLElement>(card, "[data-scene-note]");
	const hidden = { yPercent: 75, clipPath: "inset(0% 0% 100% 0%)" };
	const shown = {
		yPercent: 0,
		clipPath: "inset(0% 0% 0% 0%)",
		duration: 0.48,
		ease: "power2.out",
	};
	const caption = gsap.timeline({ paused: true });
	caption.fromTo(title, hidden, shown, 0);
	if (date) caption.fromTo(date, hidden, shown, 0.1);
	return caption
		.fromTo(
			divider,
			{ scaleY: 0 },
			{ scaleY: 1, duration: 0.34, ease: "power2.out" },
			0.16,
		)
		.fromTo(note, hidden, shown, 0.23);
}

/** 第一幕、明信片墙和页脚共用同一段滚动，场地由 sticky 固定在原来的文档流中。 */
function setupScenes(
	context: SetupContext,
	intro: IntroController,
): () => void {
	const { root, gsap, ScrollTrigger, config, signal } = context;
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
	const entryShutter = selectRequired<HTMLElement>(
		stage,
		"[data-blinds-entry-shutter]",
	);
	const glass = selectRequired<HTMLElement>(stage, "[data-reveal-glass]");
	const backdrop = selectRequired<HTMLElement>(stage, "[data-blinds-backdrop]");
	const scenes = Array.from(
		section.querySelectorAll<HTMLElement>("[data-home-blinds-scene]"),
		collectScene,
	).slice(0, config.scenes.sceneCount);
	const first = scenes[0];
	const lastIndex = scenes.length - 1;
	const captions = scenes.map(({ card }) => createSceneCaption(gsap, card));
	// 字幕只入场一次：播完就停在终态，往回滚或横向滑走都不再重播 / 消失
	const captionPlayed = scenes.map(() => false);
	const stands = selectRequired<HTMLElement>(section, "[data-scenes-stands]");
	const standsTrack = selectRequired<HTMLElement>(
		stands,
		"[data-scenes-stands-track]",
	);
	const standImages = Array.from(
		stands.querySelectorAll<HTMLElement>("[data-scenes-stand-image]"),
	);
	const marqueeLayer = selectRequired<HTMLElement>(
		section,
		"[data-scenes-marquee]",
	);
	const bubbleLayer = selectRequired<HTMLElement>(
		section,
		"[data-scenes-bubbles]",
	);
	const bubbleSlots = Array.from(
		bubbleLayer.querySelectorAll<HTMLElement>("[data-scene-bubble]"),
		(root) => ({
			root,
			body: selectRequired<HTMLElement>(root, "[data-scene-bubble-body]"),
			text: selectRequired<HTMLElement>(root, "[data-scene-bubble-text]"),
		}),
	);
	const marquee = startBlindsMarquee({ layer: marqueeLayer, gsap, signal });
	const setImageRailPaused = startBlindsImageRail(stands, standsTrack, signal);
	const bubbleWall = startBubbleWall({
		container: bubbleLayer,
		bubbles: bubbleSlots,
		messages: config.scenes.bubbleMessages,
		signal,
	});
	const stageMotion = { progress: 0 };
	let stageTarget = 0;
	let isInView = false;
	let renderedProgress = Number.NaN;
	let wasInView = false;
	let lastGalleryPosition = 0;
	let marqueeProgress = 0;
	let foregroundProgress = Number.NaN;
	let requestedComment = false;
	let galleryStart = 0;
	let galleryEnd = 0;
	let viewportTop = 0;
	let renderedViewportTop = Number.NaN;
	let swayAngle = 0;
	let swayVelocity = 0;
	let swayTarget = 0;
	let swayStrength = 0;
	let lastSwayInput = 0;
	let isSwaying = false;

	function renderSway(scene: SceneRefs): void {
		scene.swing.style.transform = `rotate(${swayAngle * swayStrength}deg)`;
	}

	function stopSway(): void {
		if (!isSwaying) return;
		gsap.ticker.remove(tickSway);
		isSwaying = false;
		swayAngle = 0;
		swayVelocity = 0;
		swayTarget = 0;
		lastSwayInput = 0;
	}

	function tickSway(_time: number, deltaMs: number): void {
		const target =
			performance.now() - lastSwayInput < SWAY_RELEASE_DELAY ? swayTarget : 0;
		const step = Math.min(deltaMs / 1000, 1 / 30);
		// 欠阻尼弹簧让卡片在停手后越过中线一次，再摆回静止。
		swayVelocity +=
			((target - swayAngle) * SWAY_SPRING - swayVelocity * SWAY_DAMPING) * step;
		swayAngle += swayVelocity * step;
		if (
			target === 0 &&
			Math.abs(swayAngle) < 0.02 &&
			Math.abs(swayVelocity) < 0.1
		)
			stopSway();
		for (const scene of scenes) {
			if (scene.isVisible) renderSway(scene);
		}
	}

	const driveSway = (distance: number): void => {
		if (Math.abs(distance) < 0.1 || swayStrength === 0 || document.hidden)
			return;
		const now = performance.now();
		const elapsed = clamp(now - lastSwayInput, 8, 34);
		swayTarget = clamp(
			(-distance / elapsed) * 4,
			-SWAY_MAX_ANGLE,
			SWAY_MAX_ANGLE,
		);
		lastSwayInput = now;
		if (!isSwaying) {
			isSwaying = true;
			gsap.ticker.add(tickSway);
		}
	};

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
		outroOffsetY: 0,
		step: 0,
	};
	const measure = (): void => {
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

		const gapY = intro.measure();
		sizes.gapY = gapY;
		// 横向一次展开到位：之后只做垂直扩张，不再改变宽度
		sizes.bandWidth = sizes.heroWidth;
		stage.style.setProperty(
			"--home-blinds-band-half",
			`${sizes.bandWidth / 2}px`,
		);
		stage.style.setProperty("--home-blinds-gap-y", `${sizes.gapY}px`);
		// 卡的局部定位不随挂卡摆动变化。保留分数像素，切换两张图时边缘才能重合。
		const frame = getComputedStyle(first.photo);
		const card = getComputedStyle(first.card);
		const cardHeight = Number.parseFloat(card.height);
		// 按原先上收结束时的间距折半，页脚提前接近卡片底边。
		const previousOutroOffsetY = -sizes.stageHeight * 0.12;
		const centeredGap =
			(sizes.viewportHeight - cardHeight * GALLERY_OUTRO_SCALE) / 2;
		sizes.outroOffsetY = (previousOutroOffsetY + centeredGap) / 2;
		const paperFrame = getComputedStyle(
			first.photo.parentElement ?? first.card,
		);
		const frameTop =
			Number.parseFloat(paperFrame.paddingTop) +
			Number.parseFloat(paperFrame.borderTopWidth);
		sizes.photoWidth = Number.parseFloat(frame.width);
		sizes.photoHeight = Number.parseFloat(frame.height);
		sizes.photoX =
			viewportBounds.left +
			viewportBounds.width / 2 -
			(stageBounds.left + stageBounds.width / 2);
		sizes.photoY =
			frameTop +
			sizes.photoHeight / 2 -
			cardHeight / 2 +
			(sizes.viewportHeight - sizes.stageHeight) / 2;
		// 卡与卡之间留呼吸缝，但缝不能比卡宽太多：卡片放大后原来的 24vw 会把
		// 左右两张邻卡整张推出视口，「一排挂在绳上」的观感就没了
		sizes.step = sizes.photoWidth + Math.max(160, viewportBounds.width * 0.16);

		const { naturalWidth, naturalHeight } = portalImage;
		if (!naturalWidth || !naturalHeight) return;
		sizes.viewportScale = Math.max(
			sizes.stageWidth / naturalWidth,
			sizes.stageHeight / naturalHeight,
		);
		portalImage.style.width = `${naturalWidth * sizes.viewportScale}px`;
		portalImage.style.height = `${naturalHeight * sizes.viewportScale}px`;
	};

	const images = [portalImage, first.photo.querySelector("img")].filter(
		(image): image is HTMLImageElement => image !== null,
	);
	const pendingImages = new Set(
		images.filter((image) => !image.hasAttribute("src") || !image.complete),
	);

	/**
	 * 真实留言与内置文案的取舍：
	 * - 没加载完 / 加载失败：一直用内置的（气泡墙启动时就是内置池，什么都不做即可）；
	 * - 加载到足够多（≥ COMMENT_MIN_FOR_PURE 条）：整池换成真实留言；
	 * - 只捞到几条：与内置文案混排，避免屏幕只剩三两句话来回飘。
	 */
	const requestCommentBubble = (): void => {
		if (requestedComment) return;
		requestedComment = true;
		const source = config.scenes.commentBubble;
		if (!source.enabled) return;
		void loadCommentBubbles({
			serverURL: source.serverURL,
			lang: source.lang,
			weight: source.weight,
			signal,
		})
			.then((messages) => {
				if (signal.aborted || messages.length === 0) return;
				if (messages.length >= COMMENT_MIN_FOR_PURE) {
					bubbleWall.replaceMessages(messages);
					return;
				}
				bubbleWall.addMessages(messages);
			})
			.catch(() => {
				// 评论服务失败时继续使用本地留言。
			});
	};

	const syncPlayback = (): void => {
		const running = isInView && document.visibilityState === "visible";
		marquee.setPaused(!running || marqueeProgress === 0);
		bubbleWall.setPaused(!running || foregroundProgress === 0);
		setImageRailPaused(!running || foregroundProgress === 0);
		if (!running && isSwaying) {
			stopSway();
			for (const scene of scenes) {
				if (scene.isVisible) renderSway(scene);
			}
		}
	};

	/** 把过渡图片裁到指定矩形；图片本身始终按「覆盖该矩形」重新缩放 */
	const renderPortal = (
		width: number,
		height: number,
		centerX: number,
		centerY: number,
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
			width / (naturalWidth * sizes.viewportScale),
			height / (naturalHeight * sizes.viewportScale),
		);
		portalImage.style.transform = `translate(-50%, -50%) translate(${centerX - sizes.stageWidth / 2}px, ${centerY - sizes.stageHeight / 2}px) scale(${scale})`;
	};

	/**
	 * 第一幕：图片先从两半列表的缝隙里一次性横向展开到最终宽度，
	 * 之后只做垂直扩张，长到完整 hero 图片时左右「以 / 及」退场；
	 * 技术栈随后缩成图片上下的两行，最后所有字朝图片掉落，图片再收进明信片。
	 */
	const renderBackdrop = (progress: number): void => {
		const entry = progressBetween(progress, 0, ENTRY_END);
		const opening = progressBetween(progress, GLASS_OPEN_START, GLASS_OPEN_END);
		renderShutter(entryShutter, entry);
		renderShutter(glass, opening);

		// 纸面出现前把纯色底让开，下方 sticky 的首张明信片才能接上
		const backdropOpacity =
			1 - smoothstep(progressBetween(progress, EXIT_START, PAPER_START + 0.01));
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
			// photoY 是相对舞台中线的偏移，转成舞台内的绝对纵坐标再插值
			const handoffY = sizes.stageHeight / 2 + sizes.photoY + viewportTop;
			width += (sizes.photoWidth - width) * settle;
			height += (sizes.photoHeight - height) * settle;
			centerX += (sizes.stageWidth / 2 + sizes.photoX - centerX) * settle;
			centerY += (handoffY - centerY) * settle;
		}

		renderPortal(width, height, centerX, centerY);
		// 左右「以 / 及」「AI / 绘图」始终贴着当前图片边缘，收进明信片时也一起跟过去
		stage.style.setProperty("--home-blinds-image-half", `${width / 2}px`);
		stage.style.setProperty("--home-blinds-image-height", `${height}px`);
		stage.style.setProperty("--home-blinds-image-center", `${centerY}px`);
		intro.render(progress, centerY, height);
	};

	const renderDecoration = (position: number, outro: number): void => {
		marqueeProgress =
			progressBetween(position, 0.91, GALLERY_TRAVEL_START) *
			(1 - progressBetween(outro, 0.26, 0.94));
		marquee.render(marqueeProgress);

		const foreground =
			progressBetween(position, 1.15, GALLERY_TRAVEL_START + 0.11) *
			(1 - progressBetween(outro, 0.04, 0.67));
		if (foreground === foregroundProgress) return;
		foregroundProgress = foreground;
		bubbleLayer.style.visibility = foreground > 0 ? "visible" : "hidden";
		stands.style.visibility = foreground > 0 ? "visible" : "hidden";
		if (foreground > 0) requestCommentBubble();
		for (const [index, slot] of bubbleSlots.entries()) {
			const delay = (index % 6) * 0.045;
			const reveal = smoothstep(
				progressBetween(foreground, delay, delay + 0.65),
			);
			slot.body.style.setProperty("--bubble-reveal", String(reveal));
		}
		for (const [index, image] of standImages.entries()) {
			const delay = (index % 3) * 0.08;
			const remaining =
				1 - smoothstep(progressBetween(foreground, delay, delay + 0.76));
			image.style.transform = `translateY(${remaining * 105}%) rotateX(${remaining * 55}deg)`;
		}
	};

	const renderCards = (
		position: number,
		galleryPosition: number,
		outro: number,
	): void => {
		const scrollOffset = galleryPosition * sizes.step;
		const pull = smoothstep(progressBetween(outro, 0.23, 1));
		const outroScale = 1 + (GALLERY_OUTRO_SCALE - 1) * pull;
		const y = sizes.outroOffsetY * pull;
		for (const [index, scene] of scenes.entries()) {
			const distance = Math.abs(index - galleryPosition);
			const entryDelay = Math.min(index, 4) * 0.035;
			const assembly =
				index === 0
					? progressBetween(position, PAPER_START, 1.18)
					: progressBetween(position, 0.98 + entryDelay, 1.29 + entryDelay);
			const assembled = smoothstep(assembly);
			const sideExit =
				index === lastIndex ? 0 : smoothstep(progressBetween(outro, 0, 0.72));
			const x =
				index * sizes.step -
				scrollOffset +
				(index === 0 ? 0 : 42 * (1 - assembled)) -
				64 * sideExit;
			if (
				assembly === 0 ||
				sideExit === 1 ||
				Math.abs(x) > sizes.stageWidth / 2 + sizes.step
			) {
				scene.isVisible = false;
				scene.card.style.visibility = "hidden";
				continue;
			}

			scene.isVisible = true;
			scene.card.style.visibility = "visible";
			scene.card.style.opacity = String(
				(index === 0 ? 1 : assembled) * (1 - sideExit),
			);
			const side = smoothstep(progressBetween(distance, 0, 1));
			const scale = outroScale * (1 - (1 - GALLERY_SIDE_SCALE) * side);
			scene.card.style.transform = `translate(-50%, -50%) translate3d(${x}px, ${y}px, 0) scale(${scale})`;
			scene.card.style.zIndex = String(Math.round(20 - distance * 3));
			renderSway(scene);

			scene.swing.style.setProperty(
				"--scene-hanger-reveal",
				String(smoothstep(progressBetween(assembly, 0.4, 0.72))),
			);
			if (index === 0) {
				// 纸面在图片收进图框时同步铺开，交接前完整露出
				const paper = smoothstep(
					progressBetween(position, PAPER_START, PHOTO_HANDOFF - 0.01),
				);
				scene.swing.style.setProperty("--scene-paper-reveal", String(paper));
				scene.photo.style.visibility =
					position >= PHOTO_HANDOFF ? "" : "hidden";
			}

			// 卡片靠近中线且整排已就位时，字幕播一次就定格；
			// 之后不再随滚动 scrub，省掉反复重排，也不会滑到左侧时被“删掉”
			if (!captionPlayed[index]) {
				const focus = 1 - smoothstep(progressBetween(distance, 0.23, 0.94));
				const ready = smoothstep(progressBetween(position, 1.02, 1.3));
				if (focus * ready > 0.02) {
					captionPlayed[index] = true;
					captions[index].play();
				}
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
		renderedProgress = position;
		renderedViewportTop = viewportTop;
		const showingBackdrop = isInView && position < PHOTO_HANDOFF;
		stage.style.opacity = showingBackdrop ? "1" : "0";
		stage.style.visibility = showingBackdrop ? "visible" : "hidden";
		if (showingBackdrop) renderBackdrop(position);
		if (!isInView && !wasInView && !force) return;
		wasInView = isInView;

		const galleryPosition =
			lastIndex *
			smoothstep(
				progressBetween(position, GALLERY_TRAVEL_START, GALLERY_OUTRO_START),
			);
		const outro = progressBetween(position, GALLERY_OUTRO_START, GALLERY_END);
		swayStrength =
			smoothstep(
				progressBetween(position, PHOTO_HANDOFF, GALLERY_TRAVEL_START),
			) *
			(1 - smoothstep(progressBetween(outro, 0, 0.46)));
		renderDecoration(isInView ? position : 0, outro);
		syncPlayback();
		if (isInView) {
			renderCards(position, galleryPosition, outro);
			if (!force) {
				const distance = (galleryPosition - lastGalleryPosition) * sizes.step;
				marquee.nudge(distance);
				driveSway(distance);
			}
		} else {
			for (const scene of scenes) {
				scene.isVisible = false;
				scene.card.style.visibility = "hidden";
			}
		}
		lastGalleryPosition = galleryPosition;
	}

	/* 滚动与动画进度之间是一段「追赶」：ease 不能是 none。
	   none 是匀速逼近，手指一停就原地急刹，明信片墙看着像被卡住；
	   换成减速曲线后末段自动收力，停下时是滑进去而不是撞停。
	   时长也压短并封顶，滚动过程中跟手不会因为缓动而拖影 */
	const advanceStage = gsap.quickTo(stageMotion, "progress", {
		duration: REVEAL_CATCH_UP_DURATION,
		ease: "power3.out",
		onUpdate: () => renderStage(),
	});
	const syncScroll = (trigger: ScrollTriggerInstance, settle = false): void => {
		if (signal.aborted) return;
		const scroll = window.scrollY;
		// 第一幕占四屏：进入时一屏 + 粘滞后三屏，之后才是横向明信片墙
		galleryStart = trigger.start + 3 * sizes.stageHeight + sizes.viewportHeight;
		galleryEnd = trigger.end - sizes.viewportHeight;
		// 一次跳过粘滞边界时，过渡图片也要跟上正在离场的首张明信片。
		viewportTop =
			Math.max(0, galleryStart - sizes.viewportHeight - scroll) +
			Math.min(0, galleryEnd - scroll);
		stage.style.clipPath =
			viewportTop < 0 ? `inset(0 0 ${-viewportTop}px 0)` : "";
		isInView = scroll > trigger.start && scroll < trigger.end;
		const gallery = progressBetween(scroll, galleryStart, galleryEnd);
		const reveal = progressBetween(scroll, trigger.start, galleryStart);
		let target = reveal;
		if (gallery > 0) {
			target =
				reveal +
				(GALLERY_TRAVEL_START - GALLERY_START) *
					progressBetween(gallery, 0, SCENES_INTRO_SHARE) +
				(GALLERY_OUTRO_START - GALLERY_TRAVEL_START) *
					progressBetween(gallery, SCENES_INTRO_SHARE, SCENES_OUTRO_START) +
				(GALLERY_END - GALLERY_OUTRO_START) *
					progressBetween(gallery, SCENES_OUTRO_START, 1);
		}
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
		trigger: root,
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

	const handleRefresh = (): void => {
		measure();
		marquee.refresh();
		syncScroll(rootTrigger);
		renderStage(true);
	};
	ScrollTrigger.addEventListener("refresh", handleRefresh);
	document.addEventListener("visibilitychange", syncPlayback, { signal });

	let lastWheelTime = Number.NEGATIVE_INFINITY;
	let horizontalGesture = false;
	viewport.addEventListener(
		"wheel",
		(event) => {
			if (
				event.ctrlKey ||
				!event.cancelable ||
				scrollConsumedBy(event.target) ||
				(event.target instanceof Node && stands.contains(event.target))
			)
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
		advanceStage.tween.kill();
		stopSway();
		rootTrigger.kill();
		ScrollTrigger.removeEventListener("refresh", handleRefresh);
		setImageRailPaused(true);
		marquee.destroy();
		for (const caption of captions) caption.revert();
		stage.style.opacity = "0";
		stage.style.visibility = "hidden";
		stage.style.removeProperty("clip-path");
		backdrop.style.opacity = "1";
		backdrop.style.visibility = "visible";
		for (const { card, swing } of scenes) {
			card.style.visibility = "hidden";
			swing.style.removeProperty("transform");
		}
		bubbleLayer.style.visibility = "hidden";
		stands.style.visibility = "hidden";
	};
}

type IntroController = {
	/** 量一次技术栈 FLIP 终点、横排终点与两侧时间轴行距，返回列表空隙中线 y */
	measure: () => number;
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
	const asideLabels = Array.from(
		intro.querySelectorAll<HTMLElement>("[data-intro-aside]"),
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

	const measure = (): number => {
		// 先清掉上一轮 FLIP / 横排位移，否则量到的源位置会包含 transform
		gsap.set(keyWords, { x: 0, y: 0, scale: 1 });
		gsap.set(halves, { x: 0, y: 0 });
		gsap.set(items, { x: 0, y: 0, scale: 1, opacity: 1 });

		const introRect = intro.getBoundingClientRect();
		trackHeight = introRect.height;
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

		// 「以 / 及」：垂直张开到约 1/3 时模糊入场，等技术栈排成横排后再模糊滑出
		const alsoIn = smoothstep(progressBetween(open, 0.28, 0.48));
		const alsoOut = smoothstep(
			progressBetween(progress, ROW_END, Math.min(1, ROW_END + 0.06)),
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

		// 左右 AI / 绘图：三颗气泡按序号错峰弹入，退场统一朝图片方向淡出
		const asideIn = progressBetween(
			progress,
			ASIDE_ENTER_START,
			ASIDE_ENTER_END,
		);
		const asideOut = smoothstep(
			progressBetween(progress, ASIDE_EXIT_START, ASIDE_EXIT_END),
		);
		for (const [index, label] of asideLabels.entries()) {
			const side = label.dataset.side;
			const isLeftSide = side !== "right";
			// 错峰只推迟起跑，收尾仍对齐到同一时刻，三颗气泡不会拖成一条长尾
			const delay = index * ASIDE_STAGGER;
			const local = clamp(
				(asideIn - delay) / Math.max(0.0001, 1 - delay),
				0,
				1,
			);
			const enter = easeOutBack(local);
			// 左上气泡从上方弹入，左下和右侧气泡从下方弹入
			const startY =
				side === "top-left" ? -SIDE_ENTER_DISTANCE : SIDE_ENTER_DISTANCE;
			const y = (1 - enter) * startY;
			const x = (isLeftSide ? 1 : -1) * SIDE_EXIT_DISTANCE * asideOut;
			// easeOutBack 的过冲用来做 Q 弹：放大一点再回弹；退场只淡出与漂移，不再缩一档
			const scale = 0.72 + 0.28 * enter;
			const rotate = (isLeftSide ? -4 : 4) * (1 - enter);
			label.style.opacity = String(clamp(local * 1.5, 0, 1) * (1 - asideOut));
			label.style.transform = `translate(${x}px, ${y + 18 * asideOut}px) translateY(-50%) scale(${scale}) rotate(${rotate}deg)`;
		}
	};

	const destroy = (): void => {
		motion.kill();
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
	const config = parseRuntimeConfig(root);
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
		config,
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
 * kill() 变成在游离节点上做 revert；而离场淡出期间背景循环与图片轨道还在跑。递增 generation 同时作废仍在飞的异步初始化。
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
		// 只等 pin 建立，不等入场动画与无限循环播放，供导航恢复历史坐标使用。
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
