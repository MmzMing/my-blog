import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { HeroMosaicConfig } from "@/types/config";
import { initHomeHeroDialogue } from "@/utils/home-hero-dialogue";
import {
	getHeroPinEndDistance,
	HERO_DOLL_END_SHARE,
} from "@/utils/home-hero-motion";
import { lerp, smooth } from "@/utils/island-physics";
import {
	isPageLoaderVisible,
	waitForPageLoaderHidden,
} from "@/utils/page-loader-controller.js";
import { requestScrollTriggerRefresh } from "@/utils/scroll-trigger-refresh";
import { scrollConsumedBy } from "@/utils/scroll-utils";

gsap.registerPlugin(ScrollTrigger);

const ALBUM_INTERVAL = 2500;
/**
 * elastic.out(0.8, 0.4) 走到 62% 时卡牌已经贴在背面（差值 0.15°），之后只剩 ±1° 的微弹，
 * 肉眼几乎看不出。只取到落点这一段：缓动取前 62%，时长同比从 1.3s 缩到 0.81s，
 * 翻面的速度与弧度与原来逐帧一致，但卡牌落平即交接，不再空等尾巴。
 */
const COVER_FLIP_LAND_RATIO = 0.62;
const COVER_FLIP_ELASTIC = gsap.parseEase("elastic.out(0.8, 0.4)");
const COVER_FLIP_DURATION = 1.3 * COVER_FLIP_LAND_RATIO;
const COVER_FLIP_STAGGER = 0.006;
const COVER_FLIP_EASE = (progress: number): number =>
	COVER_FLIP_ELASTIC(progress * COVER_FLIP_LAND_RATIO);
const COVER_CLOSE_TIME = 0.4;
const COVER_CLOSE_DURATION = 0.2;
const COVER_CORNER_DURATION = 0.1;
const COVER_FLIP_FADE = 0.26;
/** 舞台缝线随翻面浮出的时长 */
const COVER_SEAM_FADE = 0.5;
/** 翻牌刚侧过来就让舞台上的句子接住卡背。 */
const COVER_STAGE_SHOW = 0.06;
/** 翻回封面时，等卡面快转正再收掉句子。 */
const COVER_STAGE_HIDE_TIME = COVER_FLIP_FADE;
const COVER_STAGE_HIDE = 0.18;
const COVER_HOVER_DURATION = 1000;
const COVER_HOVER_KEYFRAMES: Keyframe[] = [
	{ offset: 0, transform: "rotateX(0deg)" },
	{ offset: 0.22, transform: "rotateX(-180deg)" },
	{ offset: 0.47, transform: "rotateX(-400deg)" },
	{ offset: 0.8, transform: "rotateX(-350deg)" },
	{ offset: 1, transform: "rotateX(-360deg)" },
];
/** 拼合后画面铺开，回纹沿着纸边展开。 */
const GUIDE_REVEAL_TIME = 0.75;
const GUIDE_REVEAL_DURATION = 0.16;
const PHOTO_SETTLE_DURATION = 0.36;
const PHOTO_SETTLE_END = GUIDE_REVEAL_TIME + PHOTO_SETTLE_DURATION;
const INTRO_REVEAL_TIME = PHOTO_SETTLE_END - 0.045;
/** 玩偶紧接整图铺满淡入，与放大收尾衔接，不留无补间的滚动空档 */
const DIALOGUE_REVEAL_TIME = PHOTO_SETTLE_END;
const DIALOGUE_REVEAL_DURATION = 0.11;
const GREETING_REVEAL_TIME = DIALOGUE_REVEAL_TIME + 0.03;
const INTERACTION_HOLD_START = DIALOGUE_REVEAL_TIME + DIALOGUE_REVEAL_DURATION;
// 翻面后先留给文字一拍。横条成形、拉开、分行与归位分别占用独立的滚动距离。
const STRIP_READY = 0.09;
const STRIP_OPEN = 0.2;
const ROWS_OPEN = 0.38;
const ASSEMBLE_START = 0.4;
const ASSEMBLE_END = 0.72;
const GROUP_SIZE = 4;
const GROUP_STAGGER = 0.055;
const GROUP_DURATION = 1.2;
/**
 * [时间线时刻, 占预算基准长度 head 的滚动占比]
 * 整图铺满（0.794）之前的占比与基准长度保持原值，前半段各动画的滚动位置不受影响；
 * 玩偶淡入压在铺满之后的一小段内完成，最后一项占比即玩偶入场的终点。
 */
const HERO_SCROLL_BUDGET: ReadonlyArray<readonly [number, number]> = [
	[0, 0],
	[STRIP_READY, 0.08],
	[STRIP_OPEN, 0.17],
	[ROWS_OPEN, 0.32],
	[ASSEMBLE_START, 0.34],
	[ASSEMBLE_END, 0.58],
	[GUIDE_REVEAL_TIME, 0.6],
	// 纸面开始显现
	[0.91, 0.686],
	// 整图铺满纸面
	[PHOTO_SETTLE_END, 0.794],
	[INTERACTION_HOLD_START, HERO_DOLL_END_SHARE],
];
/** 追赶补间与底部横向画卷同一手感：时长随差值伸缩，小幅滚动约 0.14s 贴上，不拖尾也不瞬跳 */
const CATCH_UP_RATE = 1.02;
const MIN_CATCH_UP_DURATION = 0.14;
const MAX_CATCH_UP_DURATION = 0.62;
let initialReloadHandled = false;

/**
 * navigation.type 描述的是「当前 document 是怎么来的」，Swup 导航不会改它：
 * 在别的页面按了 F5，之后再跳进首页，这里读到的仍然是 "reload"。而本模块恰好是在
 * 「进首页」那次导航里才第一次执行，于是 hero 的首次挂载会误判成「刚刷新了首页」。
 * 用 navigation.name（document 首次加载的 URL）与当前路径比对即可排除这种情况。
 */
function isInitialDocumentPath(navigationName: string) {
	try {
		return (
			new URL(navigationName, location.href).pathname === location.pathname
		);
	} catch {
		return false;
	}
}

/**
 * 刷新首页要从第一帧重播入场编排，所以把滚动位置按回顶部。
 * 这一步必须由持有 ScrollTrigger 的本模块做：ScrollTrigger 初始化时会记住
 * 加载时的滚动位置并在首帧后回灌，只 scrollTo(0,0) 会被它盖回去。
 */
function resetHeroScrollOnReload() {
	if (initialReloadHandled) return false;
	initialReloadHandled = true;
	const navigation = performance.getEntriesByType("navigation")[0] as
		| PerformanceNavigationTiming
		| undefined;
	if (navigation?.type !== "reload") return false;
	if (!isInitialDocumentPath(navigation.name)) return false;

	history.scrollRestoration = "manual";
	ScrollTrigger.clearScrollMemory("manual");
	window.scrollTo(0, 0);
	return true;
}

type HeroRuntimeConfig = {
	mosaic: Omit<HeroMosaicConfig, "seed">;
};

function parseRuntimeConfig(hero: HTMLElement): HeroRuntimeConfig | null {
	try {
		return JSON.parse(hero.dataset.heroConfig ?? "") as HeroRuntimeConfig;
	} catch {
		return null;
	}
}

/** 固定布局会搬动 Hero，用文档时间轴接续首帧的 CSS 入场。 */
function keepCoverTextEntrance(cover: HTMLElement): () => void {
	const animations: Animation[] = [];
	for (const source of cover.getAnimations({ subtree: true })) {
		if (
			!(source instanceof CSSAnimation) ||
			source.animationName !== "home-hero-cover-text-in" ||
			!(source.effect instanceof KeyframeEffect)
		)
			continue;

		// 加载页还在时 CSS 停在首帧，固定布局搬动节点后仍由 CSS 接续。
		if (source.playState === "paused") return () => {};

		const animation = new Animation(
			new KeyframeEffect(source.effect),
			document.timeline,
		);
		animation.play();
		animation.startTime = source.startTime ?? document.timeline.currentTime;
		animations.push(animation);
	}
	cover.dataset.coverTextStarted = "";
	return () => {
		for (const animation of animations) animation.cancel();
		delete cover.dataset.coverTextStarted;
	};
}

/** 拼合与退回只用第一幅，轮播从落位开始，离开首屏后停止计时。 */
function setupAlbum(hero: HTMLElement, signal: AbortSignal, reduced: boolean) {
	const poems = hero.querySelectorAll<HTMLElement>("[data-hero-poem]");
	const alternate = hero.querySelector<HTMLImageElement>(
		"[data-hero-alternate]",
	);
	// 两张照片共用画框，原生 lazy 会把第二幅也当成首屏资源。
	if (alternate && !reduced) {
		void waitForPageLoaderHidden({ signal }).then(() => {
			if (signal.aborted || !alternate.dataset.src) return;
			alternate.src = alternate.dataset.src;
			delete alternate.dataset.src;
		});
	}
	let current = 0;
	let isReady = false;
	let isVisible = false;
	let timer = 0;

	const schedule = (): void => {
		window.clearTimeout(timer);
		if (!isReady || !isVisible || reduced || document.hidden || !alternate)
			return;
		timer = window.setTimeout(() => select(1 - current), ALBUM_INTERVAL);
	};
	const select = (index: number): void => {
		if (index !== 0 && !alternate?.naturalWidth) {
			schedule();
			return;
		}
		current = index;
		hero.dataset.plate = String(index);
		poems.forEach((poem, i) => {
			poem.toggleAttribute("data-current", i === index);
		});
		schedule();
	};

	const observer = new IntersectionObserver(([entry]) => {
		isVisible = entry.isIntersecting;
		schedule();
	});
	observer.observe(hero);
	document.addEventListener("visibilitychange", schedule, { signal });
	signal.addEventListener(
		"abort",
		() => {
			isReady = false;
			observer.disconnect();
			window.clearTimeout(timer);
			delete hero.dataset.albumReady;
			delete hero.dataset.plate;
		},
		{ once: true },
	);

	select(0);
	return (ready: boolean): void => {
		if (isReady === ready) return;
		isReady = ready;
		hero.toggleAttribute("data-album-ready", ready);
		if (ready) schedule();
		else select(0);
	};
}

export function mountHomeHero(): () => void {
	const hero = document.querySelector<HTMLElement>("[data-home-hero]");
	if (!hero || hero.dataset.heroMounted === "true") return () => undefined;

	const config = parseRuntimeConfig(hero);
	if (!config) return () => undefined;
	const resetAfterReload = resetHeroScrollOnReload();

	hero.dataset.heroMounted = "true";
	let disposed = false;
	// revert 既回收动画也恢复挂载前样式，断点切换会在同一批 DOM 上重新挂载。
	const animationContext = gsap.context(() => {}, hero);
	const abortController = new AbortController();
	// 角色气泡渲染在第二层之后（sticky 才能一路停到第二层底部），不在 hero 里
	const dialogueRoot = document.querySelector<HTMLElement>(
		"[data-hero-dialogue]",
	);
	const dialogueAnchor = dialogueRoot?.querySelector<HTMLElement>(
		"[data-dialogue-anchor]",
	);
	const dialogue = initHomeHeroDialogue(dialogueRoot);
	const reducedMotionQuery = window.matchMedia(
		"(prefers-reduced-motion: reduce)",
	);
	const mosaic = hero.querySelector<HTMLElement>("[data-hero-mosaic]");
	const mosaicComplete = hero.querySelector<HTMLElement>(
		"[data-hero-mosaic-complete]",
	);
	const mosaicGrid = hero.querySelector<HTMLElement>("[data-hero-mosaic-grid]");
	const mosaicImage = mosaicComplete?.querySelector("img");
	const backdrop = hero.querySelector<HTMLElement>(".home-hero__backdrop");
	const guides = hero.querySelector<HTMLElement>(".home-guide__guides");
	const album = hero.querySelector<HTMLElement>("[data-hero-album]");
	const credit = hero.querySelector<HTMLElement>("[data-hero-credit]");
	const setAlbumReady = setupAlbum(
		hero,
		abortController.signal,
		reducedMotionQuery.matches,
	);
	const paper = hero.querySelector<HTMLElement>("[data-hero-paper]");
	const cover = hero.querySelector<HTMLElement>("[data-hero-cover]");
	const stopCoverTextEntrance =
		cover && !reducedMotionQuery.matches ? keepCoverTextEntrance(cover) : null;
	// 第一形态的整块背景是纯色：舞台那层缝线先藏起来，翻面时再浮出来接第二形态。
	// 隐藏的是包在外面的容器，不是路径本身 —— 卡背 <use> 克隆的正是路径，
	// 直接改路径透明度会把卡背的图案一起弄没
	const puzzleSeams = hero.querySelector<SVGGElement>(
		".home-hero__puzzle-seams-stage",
	);
	const mosaicLine = hero.querySelector<HTMLElement>("[data-hero-mosaic-line]");
	const links = hero.querySelector<SVGPathElement>("[data-hero-mosaic-links]");
	const { rows, columns } = config.mosaic;
	const tiles = Array.from(
		hero.querySelectorAll<HTMLElement>("[data-hero-tile]"),
		(element, index) => ({
			element,
			strip: element.hasAttribute("data-strip")
				? element.querySelector<HTMLElement>(".home-hero__mosaic-tile-image")
				: null,
			row: Math.floor(index / columns),
			lane: index % columns,
			column: Number(element.dataset.column),
			order: Number(element.dataset.order),
			origin: Number(element.dataset.origin),
			connections: [element.dataset.origin, element.dataset.link]
				.map(Number)
				.filter((index) => index >= 0),
			depth: Number(element.dataset.depth),
			openX: Number(element.dataset.x) / 100,
			openY: Number(element.dataset.y) / 100,
			x: 0,
			y: 0,
			scale: 0,
		}),
	);
	let timeline: ReturnType<typeof gsap.timeline> | null = null;
	const scrollMotion = { progress: 0 };
	let measuredPinDistance = 0;
	let syncHeroScroll: (() => void) | null = null;
	/** 翻面期间冻住拼合进度，翻完才解冻 */
	let coverFrozen = false;
	/** 由 setupCoverFlip 写入，滚动一有进度就由 ScrollTrigger 兜底触发 */
	let startCoverFlip: (() => void) | null = null;
	/** 封面自己的清理（悬停补间、冻结帧、翻面时间线） */
	let coverCleanup: (() => void) | null = null;
	const mosaicGeometry = {
		heroWidth: 0,
		heroHeight: 0,
		width: 1,
		height: 1,
		scale: 1,
		x: 0,
	};

	const updateSceneState = (progress: number) => {
		if (disposed) return;
		const timelineTime = progress * (timeline?.duration() ?? 1);
		setAlbumReady(timelineTime >= INTRO_REVEAL_TIME);
		const dialogueVisible = timelineTime >= DIALOGUE_REVEAL_TIME;
		const greetingWanted = timelineTime >= GREETING_REVEAL_TIME;
		// 先摘掉问候再同步角色可见性：快速滚动时两个阈值会在同一帧一起跨过，
		// 若先把 scene 置 true，greeting 的 false→true 会被「角色不可见」挡掉，气泡就再也不冒了
		if (!greetingWanted) dialogue.setGreetingVisible(false);
		dialogue.setSceneVisible(dialogueVisible);
		if (greetingWanted) dialogue.setGreetingVisible(true);
	};

	// computed width / height 不受 transform 影响且保留小数；只在挂载和 refresh 时读布局。
	const measureMosaic = (): boolean => {
		if (!mosaic) return false;
		const style = getComputedStyle(mosaic);
		const heroWidth = hero.clientWidth;
		const heroHeight = hero.clientHeight;
		const width = Math.max(1, Number.parseFloat(style.width));
		const height = Math.max(1, Number.parseFloat(style.height));
		// 主图上下各有约 13% 的内嵌黑边，取景高度与减弱动效下的静态裁切共用。
		const printHeight = Number(style.getPropertyValue("--hero-print-height"));
		const scale = Math.max(
			heroWidth / width,
			(heroHeight * printHeight) / height,
		);
		const hasChanged =
			heroWidth !== mosaicGeometry.heroWidth ||
			heroHeight !== mosaicGeometry.heroHeight ||
			width !== mosaicGeometry.width ||
			height !== mosaicGeometry.height ||
			scale !== mosaicGeometry.scale;
		Object.assign(mosaicGeometry, {
			heroWidth,
			heroHeight,
			width,
			height,
			scale,
			// 画面中心略向右取景，窄屏也能看到撑伞的人。
			x: (heroWidth - width * scale) * 0.06,
		});
		return hasChanged;
	};

	// 路径和图片共用画框坐标，每帧只写一个 SVG path，避免逐片读取变换后的 DOM。
	const stripRow = Math.floor((rows - 1) / 2);
	const groupCount = Math.ceil(tiles.length / GROUP_SIZE);
	const groupSpan =
		groupCount - 1 + GROUP_DURATION + (GROUP_SIZE - 1) * GROUP_STAGGER;
	const drawLinks = (opacity: number) => {
		if (!links) return;
		links.style.opacity = String(opacity);
		if (!opacity) return;
		let path = "";
		for (const tile of tiles) {
			if (!tile.scale) continue;
			for (const index of tile.connections) {
				const neighbor = tiles[index];
				if (!neighbor?.scale) continue;
				path += `M${tile.x.toFixed(1)} ${tile.y.toFixed(1)}L${neighbor.x.toFixed(1)} ${neighbor.y.toFixed(1)}`;
			}
		}
		links.setAttribute("d", path);
	};

	// 按离横条的距离从内到外算，下一排总是从上一排当下的位置长出来。
	const unfoldOrder = [...tiles].sort(
		(a, b) => Math.abs(a.row - stripRow) - Math.abs(b.row - stripRow),
	);
	let lastTileTime = -1;
	const renderTiles = (time: number) => {
		const t = Math.min(time, ASSEMBLE_END);
		if (t === lastTileTime) return;
		lastTileTime = t;
		const { heroWidth, heroHeight, width, height } = mosaicGeometry;
		const tileWidth = width / columns;
		const tileHeight = height / rows;
		// 参考画面 1670×934：居中横条约 738×174，横向展开后两端中心相距 53.5vw。
		const stripWidth = (heroWidth * 0.442) / columns;
		const stripHeight = Math.max(
			(stripWidth * tileHeight) / tileWidth,
			Math.min(heroHeight * 0.186, stripWidth * 1.42),
		);
		const reveal = smooth((t - 0.035) / (STRIP_READY - 0.035));
		const spread = smooth((t - STRIP_READY) / (STRIP_OPEN - STRIP_READY));
		const unfold = (t - STRIP_OPEN) / (ROWS_OPEN - STRIP_OPEN);
		const assemble = (t - ASSEMBLE_START) / (ASSEMBLE_END - ASSEMBLE_START);
		const fit = Math.min(1, (heroHeight * 0.2) / tileHeight);
		const step = lerp(
			stripWidth,
			(heroWidth * 0.535) / Math.max(1, columns - 1),
			spread,
		);
		const wideScale = Math.min(fit, (step * 0.79) / tileWidth);
		const wideHeight = Math.max(
			wideScale * tileHeight,
			Math.min(stripHeight, wideScale * tileWidth),
		);
		const sx = lerp(stripWidth / tileWidth, wideScale, spread);
		const sy = lerp(stripHeight / tileHeight, wideHeight / tileHeight, spread);

		for (const tile of unfoldOrder) {
			const { element, lane, row, depth, strip, order } = tile;
			const band = row - stripRow;
			const delay = Math.abs(lane - (columns - 1) / 2) * 0.035;
			const start = band === 0 ? 0 : band < 0 ? 0.27 : band * 0.2;
			const open = smooth((unfold - start - delay) / 0.5);
			// 同组四片只错开起落，下一组接在前一组的减速段。
			const group = Math.floor(order / GROUP_SIZE);
			const lag = (order % GROUP_SIZE) * GROUP_STAGGER;
			const join = smooth(
				(assemble * groupSpan - group - lag) / GROUP_DURATION,
			);
			const targetX = (tile.column + 0.5) * tileWidth;
			const targetY = (row + 0.5) * tileHeight;
			const openX = width / 2 + (tile.openX - 0.5) * heroWidth;
			const openY = height / 2 + (tile.openY - 0.5) * heroHeight;
			const openScale = fit * (1.12 - depth * 0.825);
			let scaleY: number;
			if (strip) {
				const offset = lane - (columns - 1) / 2;
				const x = width / 2 + offset * step;
				const y = height / 2 + (tile.openY - 0.44) * heroHeight * spread * 0.12;
				tile.x = lerp(lerp(x, openX, open), targetX, join);
				tile.y = lerp(lerp(y, openY, open), targetY, join);
				tile.scale = lerp(lerp(sx, openScale, open), 1, join);
				scaleY = lerp(lerp(sy, openScale, open), 1, join);
				// 外框横向分离时同步还原底片取景，始终保持照片的宽高比。
				strip.style.transform =
					scaleY !== tile.scale ? `scaleX(${scaleY / tile.scale})` : "";
				element.style.clipPath =
					reveal < 1 ? `inset(${(1 - reveal) * 50}% 0)` : "";
				element.style.opacity = String(Math.min(1, reveal * 5));
			} else {
				const parent = tiles[tile.origin];
				tile.x = lerp(lerp(parent.x, openX, open), targetX, join);
				tile.y = lerp(lerp(parent.y, openY, open), targetY, join);
				tile.scale = lerp(openScale * open, 1, join);
				scaleY = tile.scale;
				element.style.opacity = String(smooth(open * 3));
			}
			const distance = depth * open * (1 - join);
			element.style.transform =
				join === 1
					? ""
					: `translate3d(${tile.x - targetX}px,${tile.y - targetY}px,0) scale(${tile.scale},${scaleY})`;
			element.style.filter =
				distance > 0
					? `blur(${distance ** 2 * 3}px) brightness(${1 - distance * 0.32})`
					: "";
		}
		drawLinks(
			smooth((unfold - 0.06) / 0.32) * (1 - smooth(assemble * groupCount)),
		);
	};

	const getBaseScrollDistance = () =>
		getHeroPinEndDistance(
			config.mosaic.desktopScrollDistance,
			window.innerHeight,
			config.mosaic.desktopMinViewports,
		);

	/** head 是预算表占比的基准长度（保持原公式），tail 是玩偶入场完成后的固定驻留距离 */
	const getScrollBudget = () => {
		const total = getBaseScrollDistance();
		const tail = Math.min(
			Math.max(0, config.mosaic.desktopDialogueTailDistance),
			total * 0.4,
		);
		return { total, head: total - tail, tail };
	};

	const mapScrollProgressToTimelineProgress = (scrollProgress: number) => {
		const progress = Math.min(1, Math.max(0, scrollProgress));
		const duration = Math.max(0.001, timeline?.duration() ?? 1);
		const { head } = getScrollBudget();
		const lastBudget = HERO_SCROLL_BUDGET[HERO_SCROLL_BUDGET.length - 1];
		// 用实际滚动像素换算占 head 的比例：整图铺满之前的映射与原先逐像素一致
		const distance = progress * Math.max(1, measuredPinDistance);
		const ratio = Math.min(
			lastBudget[1],
			Math.max(0, distance / Math.max(1, head)),
		);

		// ratio 到最后一项后停在玩偶入场完成时刻，尾部驻留不再推进空时间线
		for (let index = 1; index < HERO_SCROLL_BUDGET.length; index += 1) {
			const [endTime, endShare] = HERO_SCROLL_BUDGET[index];
			if (ratio > endShare) continue;
			const [startTime, startShare] = HERO_SCROLL_BUDGET[index - 1];
			const span = endShare - startShare;
			const local = span > 0 ? (ratio - startShare) / span : 1;
			const time = startTime + (endTime - startTime) * local;
			return Math.min(1, Math.max(0, time / duration));
		}
		return Math.min(1, Math.max(0, lastBudget[0] / duration));
	};

	const renderTimelineForScroll = (scrollProgress: number) => {
		// 仅封面正向翻面期间把拼合进度钉在 0；翻回封面交给 scrub 平滑收回，避免瞬移跳帧
		if (coverFrozen) {
			timeline?.totalProgress(0);
			renderTiles(0);
			updateSceneState(0);
			return;
		}
		const progress = mapScrollProgressToTimelineProgress(scrollProgress);
		timeline?.totalProgress(progress);
		renderTiles(timeline?.time() ?? 0);
		updateSceneState(progress);
	};

	const refreshMosaicGeometry = () => {
		if (!timeline || !measureMosaic()) return;
		const progress = timeline.totalProgress();
		timeline.totalProgress(0, true);
		lastTileTime = -1;
		timeline.invalidate();
		timeline.totalProgress(progress, true);
	};

	const buildTimeline = () => {
		if (!mosaic || !mosaicComplete || !mosaicGrid || tiles.length === 0) return;
		const track = hero.closest<HTMLElement>("[data-hero-track]");

		measureMosaic();
		gsap.set(mosaic, { scale: 1 });
		gsap.set(mosaicComplete, { autoAlpha: 0 });
		// 先记录 CSS 的 display，卸载时才能清掉延迟 fromTo 留下的内联起点。
		// 句子与碎片整层先藏起来，卡片翻过来后再接手。
		gsap.set(mosaicGrid, { display: "block", autoAlpha: 0 });
		timeline = gsap.timeline({
			defaults: { ease: "none" },
			paused: true,
		});

		if (mosaicLine) {
			// 文字和准星先收成一线，横条从同一条中线向上下揭开。
			timeline.to(
				mosaicLine,
				{ scaleY: 0.04, scaleX: 0.88, duration: 0.047, ease: "power1.inOut" },
				0.006,
			);
			timeline.to(mosaicLine, { autoAlpha: 0, duration: 0.018 }, 0.035);
		}
		timeline.fromTo(
			mosaicComplete,
			{ autoAlpha: 0 },
			{ autoAlpha: 1, duration: GUIDE_REVEAL_TIME - ASSEMBLE_END },
			ASSEMBLE_END,
		);
		// 整图与碎片完全对齐后隐藏碎片 DOM，避免 24 个合成层随整图缩放继续绘制。
		timeline.fromTo(
			mosaicGrid,
			{ display: "block" },
			{ display: "none", duration: 0, immediateRender: false },
			GUIDE_REVEAL_TIME,
		);

		if (dialogueAnchor) {
			timeline.fromTo(
				dialogueAnchor,
				{ autoAlpha: 0 },
				{
					autoAlpha: 1,
					duration: DIALOGUE_REVEAL_DURATION,
					ease: "power3.out",
				},
				DIALOGUE_REVEAL_TIME,
			);
		}

		// 拼图与首幅共用一层，反向滚动时同样能严丝合缝地回到原位。
		timeline.fromTo(
			mosaic,
			{ scale: 1, x: 0 },
			{
				scale: () => mosaicGeometry.scale,
				x: () => mosaicGeometry.x,
				duration: PHOTO_SETTLE_DURATION,
				ease: "power2.inOut",
			},
			GUIDE_REVEAL_TIME,
		);
		if (paper) {
			timeline.fromTo(
				paper,
				{ opacity: 0 },
				{ opacity: 1, duration: PHOTO_SETTLE_DURATION, ease: "power1.in" },
				GUIDE_REVEAL_TIME,
			);
		}
		if (backdrop && guides) {
			timeline.fromTo(
				[backdrop, guides],
				{ opacity: 0 },
				{ opacity: 1, duration: GUIDE_REVEAL_DURATION, ease: "power2.out" },
				GUIDE_REVEAL_TIME,
			);
			timeline.fromTo(
				guides,
				{ "--corner-draw": 0 },
				{
					"--corner-draw": 1,
					duration: GUIDE_REVEAL_DURATION,
					ease: "power1.inOut",
				},
				GUIDE_REVEAL_TIME,
			);
			timeline.fromTo(
				guides,
				{ "--rule-growth": 0 },
				{
					"--rule-growth": 1,
					duration: PHOTO_SETTLE_DURATION,
					ease: "power2.out",
				},
				GUIDE_REVEAL_TIME,
			);
		}
		if (album && credit) {
			timeline.fromTo(
				[album, credit],
				{ autoAlpha: 0 },
				{ autoAlpha: 1, duration: 0.045, ease: "power2.out" },
				INTRO_REVEAL_TIME,
			);
		}

		timeline.to(
			{},
			{ duration: Math.max(0, config.mosaic.interactionHold) },
			INTERACTION_HOLD_START,
		);

		// 钉住交给原生 position: sticky，ScrollTrigger 不再搬动 hero；进度直接读 window.scrollY，
		// 追赶用与底部横向画卷一致的 quickTo 自适应时长，避免固定时长 scrub 反复重启造成的顿挫
		const pinRange = { start: 0, end: 1, height: hero.offsetHeight };
		const measureStickyRange = (): void => {
			if (!track) {
				measuredPinDistance = Math.max(
					1,
					getScrollBudget().head * HERO_DOLL_END_SHARE,
				);
			} else {
				measuredPinDistance = Math.max(
					1,
					track.offsetHeight - hero.offsetHeight,
				);
			}
			pinRange.start = track
				? track.getBoundingClientRect().top + window.scrollY
				: 0;
			pinRange.height = hero.offsetHeight;
			pinRange.end = pinRange.start + measuredPinDistance;
		};
		measureStickyRange();

		let stageTarget = 0;
		const advanceStage = gsap.quickTo(scrollMotion, "progress", {
			duration: MAX_CATCH_UP_DURATION,
			ease: "power3.out",
			onUpdate: () => renderTimelineForScroll(scrollMotion.progress),
		});

		const syncScroll = (): void => {
			if (disposed || !timeline) return;
			// 兜底：滚动离开顶端就播封面翻面，不依赖滚轮拦截是否生效
			if (window.scrollY > pinRange.start + 2) startCoverFlip?.();
			if (coverFrozen) return;
			const y = window.scrollY;
			const target = Math.min(
				1,
				Math.max(0, (y - pinRange.start) / Math.max(1, measuredPinDistance)),
			);
			if (target !== stageTarget) {
				stageTarget = target;
				advanceStage(target).duration(
					Math.min(
						MAX_CATCH_UP_DURATION,
						Math.max(
							MIN_CATCH_UP_DURATION,
							Math.abs(target - scrollMotion.progress) * CATCH_UP_RATE,
						),
					),
				);
			}
			// 整段滚出视口后直接落到端点，不在屏外继续追赶
			if (
				scrollMotion.progress !== target &&
				(y >= pinRange.end + pinRange.height || y < pinRange.start)
			) {
				advanceStage.tween.progress(1, true).pause();
				renderTimelineForScroll(scrollMotion.progress);
			}
		};
		syncHeroScroll = syncScroll;

		scrollMotion.progress = Math.min(
			1,
			Math.max(
				0,
				(window.scrollY - pinRange.start) / Math.max(1, measuredPinDistance),
			),
		);
		stageTarget = scrollMotion.progress;
		renderTimelineForScroll(scrollMotion.progress);

		const handleRefresh = (): void => {
			measureStickyRange();
			refreshMosaicGeometry();
			renderTimelineForScroll(scrollMotion.progress);
		};
		ScrollTrigger.addEventListener("refresh", handleRefresh);
		window.addEventListener("scroll", syncScroll, {
			passive: true,
			signal: abortController.signal,
		});
		abortController.signal.addEventListener(
			"abort",
			() => {
				ScrollTrigger.removeEventListener("refresh", handleRefresh);
				advanceStage.tween.kill();
				syncHeroScroll = null;
			},
			{ once: true },
		);

		// 影像层在异步 import("gsap") 后自建触发器，攒到下一帧统一 refresh 对齐各层文档坐标
		requestScrollTriggerRefresh(ScrollTrigger);
	};

	/**
	 * 封面翻面：停在顶端时往下滑 = 整面卡翻成背景；往上滑 = 翻回第一形态。
	 *
	 * 正向翻面期间锁住顶端，避免卡片未翻完时拼合进度先跑；翻回封面不锁滚动，
	 * 继续往下滚会立即中止翻回并回到舞台态，各卡以随机顺序起转并收拢卡缝。
	 */
	const setupCoverFlip = () => {
		if (!cover) return;
		const cards = Array.from(
			cover.querySelectorAll<HTMLElement>("[data-hero-cover-card]"),
		);
		if (cards.length === 0) return;

		// 监听统一挂在挂载级的 abortController 上：卸载时一次性解绑。
		// 不能用 animationContext.add(() => gate.abort()) —— context.add 会立即执行，
		// 那样挂载瞬间就把自己刚绑的监听全删了。
		const signal = abortController.signal;
		let form: "cover" | "stage" = "cover";
		let isAnimating = false;
		let flippingToStage = true;
		let touchStartY = 0;

		const hoverAnimations = new Map<HTMLElement, Animation>();
		const spinCard = (card: HTMLElement) => {
			if (form !== "cover" || isAnimating || hoverAnimations.has(card)) return;
			const animation = card.animate(
				COVER_HOVER_KEYFRAMES,
				COVER_HOVER_DURATION,
			);
			hoverAnimations.set(card, animation);
			animation.onfinish = () => hoverAnimations.delete(card);
		};

		const stopHover = () => {
			for (const animation of hoverAnimations.values()) animation.cancel();
			hoverAnimations.clear();
		};

		let freezeFrame = 0;
		const freezeScroll = () => {
			freezeFrame = 0;
			if (!isAnimating || !flippingToStage) return;
			if (window.scrollY !== 0) window.scrollTo(0, 0);
			freezeFrame = requestAnimationFrame(freezeScroll);
		};

		const lock = (toStage: boolean) => {
			isAnimating = true;
			flippingToStage = toStage;
			coverFrozen = toStage;
			stopHover();
			window.scrollTo(0, 0);
			// 只有正向翻面需要把拼合钉在 0 并锁住滚动；翻回封面由追赶补间跟随 scrollY 平滑归位
			if (toStage) {
				scrollMotion.progress = 0;
				renderTimelineForScroll(0);
				// 只靠 preventDefault 不够稳：不可取消的滚轮、键盘、拖滚动条都能绕过，
				// 所以动画期间每帧再把位置按回 0，舞台停住时视觉本来就停在原处
				if (!freezeFrame) freezeFrame = requestAnimationFrame(freezeScroll);
			} else {
				syncHeroScroll?.();
			}
		};

		const unlock = () => {
			isAnimating = false;
			coverFrozen = false;
			if (freezeFrame) {
				cancelAnimationFrame(freezeFrame);
				freezeFrame = 0;
			}
			syncHeroScroll?.();
		};

		if (puzzleSeams) gsap.set(puzzleSeams, { opacity: 0 });

		// 两个方向都让卡片越过落点再回弹。返回时先显露铺平的背面再翻开。
		const createCoverTurn = (toStage: boolean) => {
			const turnAt = toStage ? 0 : COVER_FLIP_FADE;
			const spacing = toStage ? 0 : 1;
			const flip = gsap.timeline({
				paused: true,
				onComplete: () => {
					form = toStage ? "stage" : "cover";
					unlock();
				},
			});
			flip.to(
				cards,
				{
					rotateX: toStage ? -180 : 0,
					duration: COVER_FLIP_DURATION,
					ease: COVER_FLIP_EASE,
					stagger: { each: COVER_FLIP_STAGGER, from: "random" },
				},
				turnAt,
			);
			flip.to(
				cover,
				{
					"--cover-spacing": spacing,
					duration: COVER_CLOSE_DURATION,
					ease: "power3.inOut",
				},
				toStage ? COVER_CLOSE_TIME : turnAt,
			);
			flip.to(
				cover,
				{ "--cover-corners": spacing, duration: COVER_CORNER_DURATION },
				toStage ? COVER_CLOSE_TIME + COVER_CLOSE_DURATION : turnAt,
			);
			flip.to(
				cover,
				{
					autoAlpha: toStage ? 0 : 1,
					duration: COVER_FLIP_FADE,
					ease: "power1.out",
				},
				toStage ? flip.duration() : 0,
			);
			if (puzzleSeams) {
				flip.to(
					puzzleSeams,
					{
						opacity: toStage ? 1 : 0,
						duration: COVER_SEAM_FADE,
						ease: "power1.out",
					},
					toStage ? 0 : flip.duration() - COVER_SEAM_FADE,
				);
			}
			// 舞台只接住卡背上的句子，图片由滚动进度控制。
			if (mosaicGrid) {
				flip.to(
					mosaicGrid,
					{
						autoAlpha: toStage ? 1 : 0,
						duration: toStage ? COVER_STAGE_SHOW : COVER_STAGE_HIDE,
						ease: "power1.out",
					},
					toStage ? 0 : COVER_STAGE_HIDE_TIME,
				);
			}
			return flip;
		};
		const forward = createCoverTurn(true);
		const back = createCoverTurn(false);
		const skipToStage = () => {
			stopHover();
			forward.pause(0, true).progress(1, true);
			form = "stage";
		};

		// 恢复到页面中段时直接落在翻面后的状态，回到顶部仍可翻回封面。
		if (window.scrollY > window.innerHeight * 0.5) skipToStage();

		const playForward = () => {
			if (form !== "cover" || isAnimating) return;
			if (window.scrollY > window.innerHeight * 0.5) {
				skipToStage();
				return;
			}
			lock(true);
			forward.restart();
		};

		const playBack = () => {
			if (form !== "stage" || isAnimating) return;
			lock(false);
			back.restart();
		};

		// 翻回封面途中用户又往下滚：立即停掉回翻并恢复到舞台终态，让滚动无缝继续
		const abortBackToStage = () => {
			back.pause();
			skipToStage();
			unlock();
		};
		startCoverFlip = playForward;

		for (const card of cards) {
			card.parentElement?.addEventListener(
				"pointerenter",
				(event) => {
					if (event.pointerType !== "touch") spinCard(card);
				},
				{ signal },
			);
		}

		const handleWheel = (event: WheelEvent) => {
			// 指针停在可滚列表（歌单、站点浮层、导航菜单）上时，这一下归列表消化
			if (scrollConsumedBy(event.target)) return;
			if (isAnimating) {
				if (flippingToStage) event.preventDefault();
				return;
			}
			if (window.scrollY > 1) return;
			if (event.deltaY > 0) {
				if (form !== "cover") return;
				event.preventDefault();
				playForward();
				return;
			}
			if (event.deltaY < 0 && form === "stage") {
				event.preventDefault();
				playBack();
			}
		};

		const handleTouchStart = (event: TouchEvent) => {
			touchStartY = event.touches[0]?.clientY ?? 0;
		};

		const handleTouchMove = (event: TouchEvent) => {
			// 触点落在可滚列表里，纵向滑动同样交给列表
			if (scrollConsumedBy(event.target)) return;
			if (isAnimating) {
				if (flippingToStage) event.preventDefault();
				return;
			}
			if (window.scrollY > 1) return;
			const currentY = event.touches[0]?.clientY ?? touchStartY;
			const delta = currentY - touchStartY;
			if (delta < 0 && form === "cover") {
				event.preventDefault();
				playForward();
				return;
			}
			if (delta > 0 && form === "stage") {
				event.preventDefault();
				playBack();
			}
		};

		const forwardKeys = [" ", "PageDown", "ArrowDown", "End"];
		const backKeys = ["PageUp", "ArrowUp", "Home"];
		const handleKeydown = (event: KeyboardEvent) => {
			const wantsForward = forwardKeys.includes(event.key);
			const wantsBack = backKeys.includes(event.key);
			if (!wantsForward && !wantsBack) return;
			// 焦点在按钮/链接/输入框上时，这些键归控件
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(
					"button, a, input, textarea, select, [contenteditable='true']",
				)
			) {
				return;
			}
			if (isAnimating) {
				if (flippingToStage) event.preventDefault();
				return;
			}
			if (window.scrollY > 1) return;
			if (wantsForward && form === "cover") {
				event.preventDefault();
				playForward();
				return;
			}
			if (wantsBack && form === "stage") {
				event.preventDefault();
				playBack();
			}
		};

		window.addEventListener("wheel", handleWheel, { passive: false, signal });
		window.addEventListener("touchstart", handleTouchStart, {
			passive: true,
			signal,
		});
		window.addEventListener("touchmove", handleTouchMove, {
			passive: false,
			signal,
		});
		window.addEventListener("keydown", handleKeydown, { signal });

		// 正向翻面期间不管滚动从哪来都按回顶端；翻回封面时不拦截，一旦向下滚离顶端就交还滚动
		const handleScroll = () => {
			if (isAnimating) {
				if (flippingToStage) {
					if (window.scrollY !== 0) window.scrollTo(0, 0);
				} else if (window.scrollY > 1) {
					abortBackToStage();
				}
				return;
			}
			if (window.scrollY > 0) playForward();
		};
		window.addEventListener("scroll", handleScroll, { passive: true, signal });

		// 交给挂载入口在卸载时调用（不能走 animationContext.add —— 它会立即执行）
		coverCleanup = () => {
			if (freezeFrame) cancelAnimationFrame(freezeFrame);
			stopHover();
		};
	};

	animationContext.add(() => {
		// 直出由加载页等主图解码，站内返回或无加载页时在翻牌前预解码。
		if (!isPageLoaderVisible() && !reducedMotionQuery.matches) {
			void mosaicImage?.decode().catch(() => {
				// 离开页面会取消解码，预解码失败时仍由浏览器按正常加载流程绘制。
			});
		}
		if (reducedMotionQuery.matches) {
			setAlbumReady(true);
			dialogue.setSceneVisible(true);
			dialogue.setGreetingVisible(true);
		} else {
			buildTimeline();
			// 慢速图片撑出自然高度后再统一刷新几何。
			if (mosaicImage && !mosaicImage.complete) {
				mosaicImage.addEventListener(
					"load",
					() => requestScrollTriggerRefresh(ScrollTrigger),
					{ once: true, signal: abortController.signal },
				);
			}
			// 翻面是独立的一次性动画，不挂在滚动时间线上，放在轨道与滚动驱动建好之后
			setupCoverFlip();
		}
	});

	// 复位要等轨道与时间线都建好之后的那一帧，且必须可被卸载取消：
	// 快速离开首页时这一帧若还跑着，会在新页面上 scrollTo(0,0) 并改全局恢复模式。
	let reloadResetFrame = 0;
	if (resetAfterReload) {
		reloadResetFrame = requestAnimationFrame(() => {
			reloadResetFrame = 0;
			if (disposed) return;
			window.scrollTo(0, 0);
			scrollMotion.progress = 0;
			renderTimelineForScroll(0);
			requestScrollTriggerRefresh(ScrollTrigger);
			history.scrollRestoration = "auto";
		});
	}

	return () => {
		if (disposed) return;
		disposed = true;
		if (reloadResetFrame) cancelAnimationFrame(reloadResetFrame);
		dialogue.destroy();
		coverCleanup?.();
		coverCleanup = null;
		stopCoverTextEntrance?.();
		abortController.abort();
		syncHeroScroll = null;
		animationContext.revert();
		for (const { element, strip } of tiles) {
			element.style.removeProperty("opacity");
			element.style.removeProperty("transform");
			element.style.removeProperty("filter");
			element.style.removeProperty("clip-path");
			strip?.style.removeProperty("transform");
		}
		links?.removeAttribute("d");
		links?.style.removeProperty("opacity");
		timeline = null;
		delete hero.dataset.heroMounted;
	};
}
