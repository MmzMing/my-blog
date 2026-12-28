/**
 * 黑猫跟随控制器（CatController）：处理指针跟踪、转身、行走/奔跑步态、坐下—趴下—睡觉节奏、
 * 拍爪、抓握、喵叫、打滚、转圈摔倒、呼噜转圈、加载姿态等全部状态机。
 * 常量表 TUNE、弹簧参数、判定阈值与状态切换顺序均保持原样；不含原引擎的触控 attach()。
 */

import {
	names as CLIP_NAMES,
	clips,
	MEOW,
	meowAt,
	scream,
	stretchAt,
	strideLength,
} from "./clips";
import { clamp, frac, mix, smoothstep, wrapAngle } from "./math";
import {
	type CatPose,
	type CatPosePart,
	makePose,
	mergePose,
	restPose,
} from "./pose";
import { ELEVATION } from "./rig-solve";

const SIN_ELEV = Math.sin(ELEVATION);
/** 屏幕纵向压缩的 0.62 次幂（尾巴摆动幅度用） */
const Y_SQUASH = SIN_ELEV ** 0.62;
const mixNum = mix;
const frac01 = frac;
const wrap = wrapAngle;
const softLimit = (v: number, limit: number): number =>
	limit * Math.tanh(v / limit);

/** 默认朝向（左上 45°） */
const HEADING_REST = -Math.PI / 4;
/** 跟随指针时的最大追赶速度（世界单位/秒）：防止大距离追赶时一帧瞬移 */
const MAX_CHASE_SPEED = 1450;
const PAW_CLIP: Record<string, "pawLeft" | "pawRight" | "pawBoth"> = {
	left: "pawLeft",
	right: "pawRight",
	both: "pawBoth",
};
const PAW_LEGS: Record<string, string[]> = {
	left: ["legFL"],
	right: ["legFR"],
	both: ["legFL", "legFR"],
};
const LEG_NAMES = ["legFL", "legFR", "legBL", "legBR"];
const OPPOSITE_LEG: Record<string, string> = {
	legFL: "legFR",
	legFR: "legFL",
	legBL: "legBR",
	legBR: "legBL",
};

/** 可运行时调整的参数表（博客用它把自动睡觉关掉） */
export const TUNE = {
	tow: 0.026,
	towMax: 34,
	back: 200,
	backLag: 0.06,
	lead: [0.045, 0.115],
	look: 0.12,
	turn: 21,
	turnMax: 17,
	dash: 0.3,
	jumpPx: 150,
	walkOn: 20,
	walkOff: 9,
	runOn: 185,
	runOff: 130,
	walkRate: 3.5,
	runRate: 4.6,
	stretch: [1.32, 1.8],
	ease: { walk: 2.4, run: 2.9 },
	stepAt: 9,
	stepMax: 17,
	settleAt: 2.2,
	sitAfter: 1,
	sleepAfter: 2.2,
	faceAfter: 0.5,
	wakePx: 5,
	runWakePx: 26,
	fastWake: 0.26,
	hard: {
		strokes: 4,
		within: 1,
		len: 55,
		speed: 1100,
		each: 420,
		even: 0.25,
	},
	soft: {
		strokes: 3,
		min: 0.45,
		within: 2.6,
		lenMin: 7,
		lenMax: 200,
		durMin: 0.06,
		dur: 0.36,
		speedMin: 40,
		speed: 1100,
		even: 0.3,
		grow: 1.5,
	},
	straight: 1.27,
	cooldown: 1.2,
	quiet: 0.35,
	roll: {
		rate: [1.15, 3],
		px: [250, 4500],
		quiet: 0.16,
		finish: 3.3,
		up: 0.9,
		demo: 1.6,
	},
	touchLift: 44,
	tapMs: 260,
	longPressMs: 480,
	slop: 10,
};

interface StrokeSample {
	len: number;
	dur: number;
	path: number;
	ux: number;
	uy: number;
	t0: number;
	t: number;
	mx: number;
	my: number;
}

interface StrokeReading {
	kind: "hard" | "soft" | null;
	n: number;
	x: number;
	y: number;
	len: number;
}

/** 指针划动追踪：把连续的鼠标轨迹切成短划，并识别"快速来回划"与"缓慢抚摸" */
export class StrokeTracker {
	samples: StrokeSample[] = [];
	last: { x: number; y: number; t: number } | null = null;
	cur: {
		px: number;
		py: number;
		pt: number;
		ex: number;
		ey: number;
		et: number;
		path: number;
		pathE: number;
	} | null = null;

	reset(): void {
		this.samples = [];
		this.last = null;
		this.cur = null;
	}

	/** 追加一个点；产生了完整一划时返回 true */
	add(x: number, y: number, t: number): boolean {
		const last = this.last;
		if (!last) {
			this.last = { x, y, t };
			this.cur = {
				px: x,
				py: y,
				pt: t,
				ex: x,
				ey: y,
				et: t,
				path: 0,
				pathE: 0,
			};
			return false;
		}
		const dist = Math.hypot(x - last.x, y - last.y);
		const cur = this.cur;
		if (!cur) return false;
		if (dist < 2.5) {
			if (Math.hypot(cur.ex - cur.px, cur.ey - cur.py) < 4) cur.pt = t;
			return false;
		}
		this.last = { x, y, t };
		cur.path += dist;
		const dx = cur.ex - cur.px;
		const dy = cur.ey - cur.py;
		const segLen = Math.hypot(dx, dy);
		if (segLen < 4) {
			cur.ex = x;
			cur.ey = y;
			cur.et = t;
			cur.pathE = cur.path;
			return false;
		}
		const along = ((x - cur.ex) * dx + (y - cur.ey) * dy) / segLen;
		if (along >= 0) {
			cur.ex = x;
			cur.ey = y;
			cur.et = t;
			cur.pathE = cur.path;
			return false;
		}
		if (-along < Math.max(5, 0.1 * segLen)) return false;
		this.samples.push({
			len: segLen,
			dur: Math.max(0.004, (cur.et - cur.pt) / 1e3),
			path: cur.pathE,
			ux: dx / segLen,
			uy: dy / segLen,
			t0: cur.pt,
			t: cur.et,
			mx: (cur.ex + cur.px) / 2,
			my: (cur.ey + cur.py) / 2,
		});
		if (this.samples.length > 24) this.samples.shift();
		this.cur = {
			px: cur.ex,
			py: cur.ey,
			pt: cur.et,
			ex: x,
			ey: y,
			et: t,
			path: Math.hypot(x - cur.ex, y - cur.ey),
			pathE: Math.hypot(x - cur.ex, y - cur.ey),
		};
		return true;
	}

	/** 从最新的划动往回收集满足长度/时长/直线度/方向连续性的划 */
	chain(minLen: number, maxDur: number): StrokeSample[] {
		const out: StrokeSample[] = [];
		for (let i = this.samples.length - 1; i >= 0; i--) {
			const s = this.samples[i];
			const prev = out[out.length - 1];
			if (
				s.len < minLen ||
				s.dur > maxDur ||
				s.path / s.len > TUNE.straight + (s.len < 32 ? 4.5 : 1.5) / s.len
			) {
				break;
			}
			if (
				prev &&
				(s.ux * prev.ux + s.uy * prev.uy > -0.78 || prev.t0 - s.t > 60)
			) {
				break;
			}
			out.push(s);
		}
		return out;
	}

	/** 读取最近的划动，判断是快速来回（hard）还是缓慢抚摸（soft） */
	read(now: number): StrokeReading {
		const hard = TUNE.hard;
		const soft = TUNE.soft;
		const chain = this.chain(soft.lenMin, 0.6);
		const latest = this.cur;
		const recent = chain.length && now - chain[0].t < 420 ? chain : [];
		const out: StrokeReading = {
			kind: null,
			n: recent.length,
			x: 0,
			y: 0,
			len: 0,
		};
		if (!recent.length || !latest) return out;
		const first = recent.slice(0, 2);
		for (const s of first) {
			out.x += s.mx / first.length;
			out.y += s.my / first.length;
			out.len = Math.max(out.len, s.len);
		}
		const sum = (
			list: StrokeSample[],
			pick: (s: StrokeSample) => number,
		): number => list.reduce((acc, s) => acc + pick(s), 0);
		const evenness = (list: StrokeSample[]): number =>
			Math.min(...list.map((s) => s.len)) / Math.max(...list.map((s) => s.len));
		if (recent.length >= hard.strokes) {
			const group = recent.slice(0, hard.strokes);
			const totalLen = sum(group, (s) => s.len);
			const totalDur = sum(group, (s) => s.dur);
			if (
				totalDur <= hard.within &&
				totalLen / group.length >= hard.len &&
				totalLen / totalDur >= hard.speed &&
				group.every((s) => s.len / s.dur >= hard.each) &&
				evenness(group) >= hard.even
			) {
				out.kind = "hard";
				return out;
			}
		}
		const softGroup = recent.filter(
			(s) =>
				now - s.t0 < 1e3 * soft.within &&
				s.len <= soft.lenMax &&
				s.dur >= soft.durMin,
		);
		if (
			softGroup.length >= soft.strokes &&
			softGroup.length === recent.slice(0, softGroup.length).length &&
			softGroup[softGroup.length - 1] === recent[softGroup.length - 1]
		) {
			const totalLen = sum(softGroup, (s) => s.len);
			const totalDur = sum(softGroup, (s) => s.dur);
			const count = softGroup.length;
			const rate = (list: StrokeSample[]): number =>
				sum(list, (s) => s.len) / sum(list, (s) => s.dur);
			const head = softGroup.slice(0, soft.strokes);
			const spread = Math.hypot(
				head[0].mx - head[head.length - 1].mx,
				head[0].my - head[head.length - 1].my,
			);
			const tailDur = Math.max(0.03, (latest.et - latest.pt) / 1e3);
			const tailLen = Math.hypot(latest.ex - latest.px, latest.ey - latest.py);
			const speedingUp =
				rate(softGroup.slice(0, 2)) > soft.grow * rate(softGroup.slice(2)) ||
				(tailLen > 0.6 * softGroup[0].len &&
					tailLen / tailDur > (1.25 * soft.grow * totalLen) / totalDur);
			if (
				(now - softGroup[count - 1].t0) / 1e3 >= soft.min &&
				totalDur / count <= soft.dur &&
				totalLen / totalDur >= soft.speedMin &&
				totalLen / totalDur < soft.speed &&
				rate(softGroup.slice(0, 2)) < soft.speed &&
				evenness(head) >= soft.even &&
				spread < (1.1 * totalLen) / count &&
				!speedingUp
			) {
				out.kind = "soft";
			}
		}
		return out;
	}
}

/** 参与弹簧过渡与蒙皮的字段：按 restPose 的遍历顺序收集 */
const FIELD_TABLE: [CatPosePart, string, boolean][] = [];
const WRAPPED_FIELD = new Set([
	"root.yaw",
	"root.roll",
	"root.pitch",
	"head.yaw",
	"tail.phase",
]);
const SKIPPED_FIELD = new Set([
	"eyes.phase",
	"fx.phase",
	"spinner.phase",
	"spinner.alpha",
]);
{
	const rest = restPose();
	for (const part of Object.keys(rest) as CatPosePart[]) {
		for (const field of Object.keys(
			(rest as unknown as Record<string, Record<string, number>>)[part],
		)) {
			if (!SKIPPED_FIELD.has(`${part}.${field}`)) {
				FIELD_TABLE.push([part, field, WRAPPED_FIELD.has(`${part}.${field}`)]);
			}
		}
	}
}
const FIELD_COUNT = FIELD_TABLE.length;

function sampleFields(pose: CatPose, out: Float64Array): Float64Array {
	for (let i = 0; i < FIELD_COUNT; i++) {
		const entry = FIELD_TABLE[i];
		out[i] = (pose as unknown as Record<string, Record<string, number>>)[
			entry[0]
		][entry[1]];
	}
	return out;
}

/** 五阶 Hermite 弹簧权重 [位移系数, 速度系数] */
function springWeights(duration: number, time: number): [number, number] {
	const t = Math.min(1, time / duration);
	const t3 = t * t * t;
	const t4 = t3 * t;
	const t5 = t4 * t;
	return [
		1 - 10 * t3 + 15 * t4 - 6 * t5,
		(t - 6 * t3 + 8 * t4 - 3 * t5) * duration,
	];
}

function clampFields(record: Record<string, number>, fields: string[]): void {
	for (const field of fields) {
		record[field] = clamp(record[field], 0, 1);
	}
}

export interface PointerOptions {
	heading?: number;
	reducedMotion?: boolean;
}

export interface CatFrame {
	pose: CatPose;
	x: number;
	y: number;
	scale: number;
	state: string;
	hotspot: { x: number; y: number };
	grip: { x: number; y: number; g: number; on: boolean } | null;
	away: number;
}

export interface CatControllerApi {
	pointerMove(x: number, y: number, t?: number): void;
	press(
		side: "left" | "right" | "both",
		x: number,
		y: number,
		t?: number,
	): void;
	scroll(dx: number, dy: number, t?: number): void;
	meow(volume?: number): void;
	grab(options?: { height?: number; dy?: number; until?: number }): boolean;
	drop(): void;
	trigger(name: string): void;
	pointerLeave(): void;
	setLoading(on: boolean): void;
	setBounds(w: number, h: number): void;
	setScale(scale: number): void;
	setReducedMotion(reduced: boolean): void;
	on(event: "state" | "hit" | "meow", cb: (payload: never) => void): () => void;
	update(dt: number, t?: number): CatFrame;
}

export interface CatControllerFactory {
	create(options: {
		x: number;
		y: number;
		scale?: number;
		reducedMotion?: boolean;
		heading?: number;
	}): CatControllerApi;
	TUNE: typeof TUNE;
	Shake: typeof StrokeTracker;
}

export const createCatController: CatControllerFactory = {
	TUNE,
	Shake: StrokeTracker,
	create(options) {
		const config = Object.assign(
			{ x: 0, y: 0, scale: 1, reducedMotion: false, heading: HEADING_REST },
			options,
		);
		const facts = (() => {
			const allClips = clips;
			const data: {
				sitAt: number;
				riseAt: number;
				gait: Record<
					string,
					{
						stride: number;
						mid: Record<string, number>;
						air: number[];
						airAt: (phase: number) => number;
					}
				>;
				hit: number;
				reach: number;
				spin: number;
				spin0: number;
			} = {
				sitAt: 0,
				riseAt: 0.35,
				gait: {},
				hit: 0.4,
				reach: 0,
				spin: 0,
				spin0: 0,
			};
			// 趴下动画里最接近坐姿的时刻（无缝从坐姿切到趴下）
			{
				let best = 0;
				let bestDist = 1e9;
				const target = allClips.sit.pose(0);
				for (let i = 0; i <= 80; i++) {
					const t = mixNum(0, 0.6, i / 80);
					const pose = allClips.lieDown.pose(t);
					let dist = 0;
					for (const part of ["pelvis", "chest", "head"] as const) {
						const a = (
							pose as unknown as Record<string, Record<string, number>>
						)[part];
						const b = (
							target as unknown as Record<string, Record<string, number>>
						)[part];
						for (const f of ["x", "y", "z"]) {
							dist += (a[f] - b[f]) ** 2;
						}
					}
					if (dist < bestDist) {
						bestDist = dist;
						best = t;
					}
				}
				data.sitAt = best;
			}
			const idle0 = allClips.idle.pose(0);
			data.riseAt = 0.35;
			for (let i = 0; i <= 100; i++) {
				if (allClips.wake.pose(i / 100).pelvis.y > 0.8 * idle0.pelvis.y) {
					data.riseAt = i / 100;
					break;
				}
			}
			for (const name of ["walk", "run"] as const) {
				const steps = 72;
				const gait = {
					stride:
						(allClips[name] as { strideLength?: number }).strideLength ||
						strideLength[name] ||
						60,
					mid: {} as Record<string, number>,
					air: [] as number[],
					down: {},
					airAt: (_phase: number): number => 0,
				};
				for (const leg of LEG_NAMES) gait.mid[leg] = -1;
				// 每只脚离地高度与前后摆动范围：求出悬空相位
				const legRange: Record<string, [number, number]> = {};
				for (const leg of LEG_NAMES) legRange[leg] = [1e9, -1e9];
				const airborne: boolean[] = [];
				const frames: CatPose[] = [];
				for (let i = 0; i < steps; i++) {
					const pose = allClips[name].pose(i / steps);
					frames.push(pose);
					let minY = 1e9;
					for (const leg of LEG_NAMES) {
						const l = (
							pose as unknown as Record<string, Record<string, number>>
						)[leg];
						minY = Math.min(minY, l.y);
						legRange[leg][0] = Math.min(legRange[leg][0], l.z);
						legRange[leg][1] = Math.max(legRange[leg][1], l.z);
					}
					airborne.push(minY > 0.4);
				}
				for (const leg of LEG_NAMES) {
					gait.mid[leg] = (legRange[leg][0] + legRange[leg][1]) / 2;
				}
				for (let i = 0; i < steps; i++) {
					if (!airborne[i]) {
						gait.air.push(-1);
						continue;
					}
					let before = 0;
					let after = 0;
					while (before < steps && airborne[(i - before - 1 + steps) % steps])
						before++;
					while (after < steps && airborne[(i + after + 1) % steps]) after++;
					gait.air.push((before + 0.5) / (before + after + 1));
				}
				gait.airAt = (phase: number): number =>
					gait.air[Math.floor(frac01(phase) * steps) % steps];
				data.gait[name] = gait;
			}
			const pawLeft = allClips.pawLeft;
			data.hit = (pawLeft as { hit?: number }).hit || 0.4;
			const pawReach = (pawLeft as { reach?: { z: number } }).reach;
			data.reach = (pawReach?.z || pawLeft.pose(data.hit).legFL.z) + 1.8;
			data.spin =
				((clips.loading.pose(0.02).spinner.phase -
					clips.loading.pose(0).spinner.phase +
					1) %
					1) /
				0.02 /
				clips.loading.duration;
			data.spin0 = clips.loading.pose(0).spinner.phase;
			return data;
		})();
		const reach = facts.reach;
		let scale = config.scale;
		let reducedMotion = Boolean(config.reducedMotion);
		let boundsW = Number.POSITIVE_INFINITY;
		let boundsH = Number.POSITIVE_INFINITY;
		const listeners: Record<string, Set<(payload: unknown) => void>> = {
			state: new Set(),
			hit: new Set(),
			meow: new Set(),
		};
		const emit = (event: string, payload: unknown): void => {
			for (const cb of [...(listeners[event] ?? [])]) cb(payload);
		};
		const toWorldX = (px: number): number => px / scale;
		const toWorldZ = (py: number): number => py / (scale * SIN_ELEV);
		const toScreenX = (x: number): number => x * scale;
		const toScreenY = (z: number): number => z * scale * SIN_ELEV;

		const pointer = {
			x: config.x,
			y: config.y,
			t: null as number | null,
			hist: [] as { x: number; y: number; t: number }[],
			seen: false,
		};
		const tracker = new StrokeTracker();

		let now = 0;
		let gazeW = 0;
		let gazeX = 0;
		let gazeZ = 0;
		let stroke: StrokeReading = { kind: null, n: 0, x: 0, y: 0, len: 0 };
		let spinArmed = true;
		let strokeAt = -1e9;
		let quietUntil = -1e9;
		let softUntil = -1e9;
		let pendingAction: string | null = null;
		let inAction = false;
		const pos = { x: 0, z: 0 };
		const vel = { x: 0, z: 0 };
		let yaw = config.heading;
		let yawVel = 0;
		let turnFlip = 0;
		let targetYaw = config.heading;
		pos.x = toWorldX(pointer.x) - reach * Math.sin(yaw);
		pos.z = toWorldZ(pointer.y) - reach * Math.cos(yaw);
		let follow = { x: toWorldX(pointer.x), z: toWorldZ(pointer.y) };
		let dash: { v: number; max: number } | null = null;
		let momentum = 0;
		let braced = false;
		let strafeDir = 0;
		let yawSteer: { to: number; w: number } | null = null;
		let scriptedPath: {
			t: number;
			dur: number;
			r: number;
			s: number;
			yaw: number;
			x: number;
			z: number;
			px: number;
			py: number;
		} | null = null;
		let pendingSit: string | null = null;
		let speed = 0;
		let gait = "idle";
		let gaitPhase = 0;
		let idleClock = 0;
		let slowTimer = 0;
		let runCharge = 0;
		let wakeHop = 0;
		let hopOffset = 0;
		let stillTime = 0;
		const stillAnchor = { x: pointer.x, y: pointer.y };
		let fidget = 0;
		const clipState: {
			name: string;
			t: number;
			full?: boolean;
			hx?: number;
			hz?: number;
			len?: number;
			far?: number;
			v?: number;
			sum?: number;
		} = { name: "idle", t: 0 };
		let externalLoading = false;
		let loadingUntil = 0;
		let spinnerPhase = 0;
		let loadingBlend = 0;
		let swipe: {
			side: string;
			t: number;
			hit: boolean;
			now?: boolean;
			hx?: number;
			hz?: number;
			chained?: boolean;
			mv?: number;
			cx?: number;
			cz?: number;
		} | null = null;
		let clickQueue: string[] = [];
		let burstQueue: string[] | null = null;
		let lastState = "idle";
		let meowState: {
			t: number;
			clock: number;
			loud: number;
			to: number;
		} | null = null;
		let grabState: {
			on: boolean;
			g: number;
			h: number;
			dy: number;
			off: number;
			t: number;
			until: number;
			x: number;
			z: number;
			c: number;
			s: number;
		} | null = null;
		const wheel = { d: 0, dir: 1, rate: 0, until: -1e9, demo: -1e9 };
		const poseTarget = new Float64Array(FIELD_COUNT);
		const poseTargetPrev = new Float64Array(FIELD_COUNT);
		const poseAnim = new Float64Array(FIELD_COUNT);
		const springInit = new Float64Array(FIELD_COUNT);
		const springVel = new Float64Array(FIELD_COUNT);
		let spring: { dur: number; t: number; fresh: boolean } | null = null;
		let lastDt = 1 / 60;
		let fxPhase = 0;
		let eyesPhase = 0;
		const motion = { vx: 0, vz: 0, tx: 0, tz: 0, ax: 0, az: 0 };
		const tailSpring = { x: 0, v: 0 };
		const lookSpring = { yaw: 0, ex: 0, ey: 0, w: 1 };
		interface PawState {
			x: number;
			z: number;
			y: number;
			bx: number;
			bz: number;
			by: number;
			rx: number;
			rz: number;
			h: number;
			curl: number;
			down: boolean;
			step: {
				u: number;
				dur: number;
				x: number;
				z: number;
				h: number;
				tx?: number;
				tz?: number;
			} | null;
			lx?: number;
			lz?: number;
			wasHit?: boolean;
		}
		const paws: Record<string, PawState> = {};
		let frame: CatFrame | null = null;
		const isSpinClip = (name: string): boolean =>
			name === "spinFall" || name === "purr360";
		const isResting = (name: string): boolean =>
			name === "sit" || name === "lieDown" || name === "sleep";
		const yawFieldIndex = FIELD_TABLE.findIndex(
			(entry) => entry[0] === "root" && entry[1] === "yaw",
		);

		const startSpring = (dur: number): void => {
			spring = { dur, t: 0, fresh: true };
		};
		const enterClip = (name: string, blend: number, jumpTo?: number): void => {
			if (isSpinClip(clipState.name) || clipState.name === "lieDown") {
				const yawOffset = poseTarget[yawFieldIndex];
				yaw = wrap(yaw + yawOffset);
				targetYaw = wrap(targetYaw + yawOffset);
				poseTargetPrev[yawFieldIndex] =
					poseTargetPrev[yawFieldIndex] - yawOffset;
				poseTarget[yawFieldIndex] = 0;
				yawVel = 0;
			}
			clipState.name = name;
			clipState.t = jumpTo || 0;
			startSpring(blend);
		};

		/** 画圈甩鼠标的旋转手势：累计运动方向的同向转角，满一圈且路径够长就触发转圈摔倒 */
		const circleGesture = {
			active: false,
			lastDir: 0,
			lastT: 0,
			startT: 0,
			angle: 0,
			len: 0,
			prevX: 0,
			prevY: 0,
		};
		const noteCircleStep = (x: number, y: number, stamp: number): void => {
			const dx = x - circleGesture.prevX;
			const dy = y - circleGesture.prevY;
			const step = Math.hypot(dx, dy);
			if (step < 2.5) return;
			const dir = Math.atan2(dy, dx);
			const gap = stamp - circleGesture.lastT;
			if (
				!circleGesture.active ||
				gap > 260 ||
				Math.abs(wrap(dir - circleGesture.lastDir)) > 1.2
			) {
				circleGesture.active = true;
				circleGesture.startT = stamp;
				circleGesture.angle = 0;
				circleGesture.len = 0;
			} else {
				const delta = wrap(dir - circleGesture.lastDir);
				if (
					circleGesture.angle !== 0 &&
					Math.sign(delta) !== Math.sign(circleGesture.angle)
				) {
					circleGesture.angle = 0;
					circleGesture.len = 0;
					circleGesture.startT = stamp;
				}
				circleGesture.angle += delta;
				circleGesture.len += step;
				if (
					Math.abs(circleGesture.angle) >= Math.PI * 2 &&
					circleGesture.len >= 150 &&
					stamp - circleGesture.startT <= 1500 &&
					clipState.name !== "spinFall" &&
					!grabState &&
					spinArmed &&
					stamp >= quietUntil
				) {
					pendingAction = "spinFall";
					spinArmed = false;
					circleGesture.active = false;
					circleGesture.angle = 0;
					circleGesture.len = 0;
				}
			}
			circleGesture.lastDir = dir;
			circleGesture.lastT = stamp;
			circleGesture.prevX = x;
			circleGesture.prevY = y;
		};

		const pointerMove = (x: number, y: number, t?: number): void => {
			if (!Number.isFinite(x) || !Number.isFinite(y)) return;
			let stamp = t != null && Number.isFinite(t) ? t : now;
			const nx = clamp(x, 0, boundsW);
			const ny = clamp(y, 0, boundsH);
			const dist = Math.hypot(nx - pointer.x, ny - pointer.y);
			const gap = pointer.t == null ? 1e9 : stamp - pointer.t;
			if (gap < 0 && pointer.t != null) stamp = pointer.t;
			const jumped = dist > TUNE.jumpPx && (gap > 70 || !pointer.seen);
			pointer.x = nx;
			pointer.y = ny;
			pointer.t = stamp;
			pointer.seen = true;
			if (jumped) {
				startDash();
				tracker.reset();
				pointer.hist.length = 0;
				circleGesture.active = false;
				circleGesture.angle = 0;
			}
			pointer.hist.push({ x: nx, y: ny, t: stamp });
			noteCircleStep(nx, ny, stamp);
			if (pointer.hist.length > 400) pointer.hist.splice(0, 200);
			if (
				scriptedPath &&
				Math.hypot(nx - scriptedPath.px, ny - scriptedPath.py) > 18
			) {
				scriptedPath = null;
			}
			if (jumped || scriptedPath) return;
			if (
				tracker.add(nx, ny, stamp) &&
				(() => {
					const reading = tracker.read(stamp);
					stroke = reading;
					if (reading.n >= 2) strokeAt = stamp;
					if (reading.kind) {
						if (
							clipState.name === "spinFall" ||
							grabState ||
							!spinArmed ||
							stamp < quietUntil
						) {
							return false;
						}
						if (
							reading.kind === "soft" &&
							(inAction || stamp < softUntil || clipState.name === "purr360")
						) {
							return false;
						}
						pendingAction = reading.kind === "hard" ? "spinFall" : "purr360";
						spinArmed = false;
					}
					return true;
				})()
			) {
				return;
			}
		};

		const startDash = (): void => {
			const dist =
				Math.hypot(toWorldX(pointer.x) - pos.x, toWorldZ(pointer.y) - pos.z) -
				reach;
			dash = { v: 0, max: clamp(dist / TUNE.dash, 450, 1600) };
		};

		const scroll = (dx: number, dy: number, t?: number): void => {
			const amount = Math.abs(dy) >= Math.abs(dx) ? +dy : +dx;
			if (!amount || !Number.isFinite(amount)) return;
			wheel.d += clamp(amount, -600, 600);
			wheel.dir = Math.sign(amount);
			wheel.until = Math.max(
				wheel.until,
				(t != null && Number.isFinite(t) ? Math.min(t, now + 100) : now) +
					1e3 * TUNE.roll.quiet,
			);
		};

		const pointerLeave = (): void => {
			tracker.reset();
			stroke = { kind: null, n: 0, x: 0, y: 0, len: 0 };
			pointer.seen = false;
		};

		const press = (side: string, x: number, y: number, t?: number): void => {
			const pawSide = PAW_CLIP[side] ? side : "left";
			if (Number.isFinite(x) && Number.isFinite(y) && x != null && y != null) {
				pointerMove(x, y, t);
			}
			scriptedPath = null;
			pendingSit = null;
			stillTime = 0;
			stillAnchor.x = pointer.x;
			stillAnchor.y = pointer.y;
			fidget = 0;
			if (clipState.name === "spinFall" || grabState?.on) return;
			if (burstQueue) {
				burstQueue.push(pawSide);
				if (burstQueue.length > 3) burstQueue.shift();
				return;
			}
			if (dash) {
				releaseToIdle(true);
				burstQueue = [pawSide];
				return;
			}
			queueClick(pawSide);
		};

		const releaseToIdle = (instant: boolean): void => {
			const prev = clipState.name;
			const backToIdle = (blend: number): void => {
				enterClip("idle", blend);
				gait = "idle";
				idleClock = 0;
			};
			if (
				prev === "sit" ||
				prev === "loading" ||
				prev === "roll" ||
				(prev === "lieDown" && clipState.t < facts.sitAt + 0.12)
			) {
				backToIdle(0.17);
			} else if (prev === "purr360") {
				backToIdle(0.14);
			} else if (prev === "lieDown" || prev === "sleep") {
				enterClip("wake", prev === "sleep" ? 0.05 : 0.12);
				clipState.full = !instant;
				if (instant && !reducedMotion) wakeHop = 1;
			} else if (prev === "wake" && instant && clipState.full) {
				if (clipState.t > facts.riseAt) backToIdle(0.16);
				else clipState.full = false;
			}
		};

		const queueClick = (side: string): void => {
			if (clipState.name === "purr360") enterClip("idle", 0.12);
			if (
				isResting(clipState.name) ||
				clipState.name === "wake" ||
				clipState.name === "loading" ||
				clipState.name === "roll"
			) {
				enterClip("idle", 0.13);
				idleClock = 0;
				gait = "idle";
			}
			if (!swipe) {
				swipe = { side, t: 0, hit: false };
				clickQueue = [];
				return;
			}
			if (clickQueue.length < 3) clickQueue.push(side);
			else clickQueue[2] = side;
		};

		const meow = (volume?: number): void => {
			if (clipState.name === "spinFall") return;
			const loud =
				volume != null && Number.isFinite(volume) ? clamp(+volume, 0, 1) : 1;
			stillTime = 0;
			fidget = 0;
			stillAnchor.x = pointer.x;
			stillAnchor.y = pointer.y;
			emit("meow", { loud });
			if (
				clipState.name === "lieDown" ||
				clipState.name === "sleep" ||
				clipState.name === "wake"
			) {
				enterClip("idle", 0.16);
				idleClock = 0;
				gait = "idle";
			}
			if (!meowState) {
				meowState = { t: 0, clock: 0, loud, to: loud };
				return;
			}
			meowState.to = loud;
			if (meowState.t > MEOW.down) {
				// 在包络下降段找到同等强度的较早相位，避免重新张嘴边鼻
				const level = meowAt(meowState.t);
				let lo = 0.05;
				let hi = MEOW.up;
				for (let i = 0; i < 12; i++) {
					const mid = (lo + hi) / 2;
					if (meowAt(mid) < level) lo = mid;
					else hi = mid;
				}
				meowState.t = lo;
			} else if (meowState.t > MEOW.up) {
				meowState.t = MEOW.up;
			}
		};

		const grab = (opts?: {
			height?: number;
			dy?: number;
			until?: number;
		}): boolean => {
			if (clipState.name === "spinFall") return false;
			const grabOpts = opts ?? {};
			scriptedPath = null;
			yawSteer = null;
			pendingSit = null;
			burstQueue = null;
			swipe = null;
			clickQueue = [];
			fidget = 0;
			if (clipState.name !== "idle") {
				enterClip("idle", 0.16);
				idleClock = 0;
				gait = "idle";
			}
			const prev = grabState;
			grabState = {
				on: true,
				g: prev ? prev.g : 0,
				h: grabOpts.height || 0,
				dy: grabOpts.dy || 0,
				off: prev ? prev.off : 0,
				t: prev ? prev.t : 0,
				until: grabOpts.until || Number.POSITIVE_INFINITY,
				x: 0,
				z: 0,
				c: 0,
				s: 0,
			};
			return true;
		};

		const drop = (): void => {
			if (grabState) grabState.on = false;
		};

		const settle = (name: string): void => {
			pendingSit = null;
			stillTime = name === "sleep" ? TUNE.sleepAfter : TUNE.sitAfter;
			enterClip(name, name === "lieDown" ? 0.16 : 0.32);
		};

		/** 找一个不面向屏幕边缘的朝向 */
		const faceYaw = (): number => {
			const current = wrap(yaw);
			const penalty = (angle: number): number => {
				const wx = toWorldX(pointer.x) - reach * Math.sin(angle);
				const wz = toWorldZ(pointer.y) - reach * Math.cos(angle);
				const px = wx * scale;
				const pz = wz * scale * SIN_ELEV;
				return (
					0.06 *
						Math.max(0, 20 - px / scale, px / scale - (boundsW / scale - 20)) +
					(pz > 60 * scale && pz < boundsH ? 0 : 50)
				);
			};
			if (current > -1.35 && current < -0.5 && !penalty(current))
				return current;
			let best: number | null = null;
			let bestCost = 1e9;
			for (let i = -20; i <= 20; i++) {
				const candidate = (i * Math.PI) / 20;
				const cost =
					Math.abs(wrap(candidate - current)) +
					3 * Math.abs(wrap(candidate - clamp(candidate, -1.1, -0.75))) +
					penalty(candidate);
				if (cost < bestCost) {
					bestCost = cost;
					best = candidate;
				}
			}
			return best as number;
		};

		/** 每帧物理：朝指针靠拢、转身、后退、横向挪步与惯性 */
		const steerStep = (
			dt: number,
			target: { x: number; z: number },
			dir: { x: number; z: number },
		): void => {
			let dx = target.x - pos.x;
			let dz = target.z - pos.z;
			let dist = Math.hypot(dx, dz) || 1e-6;
			const pointerSpeed = Math.hypot(dir.x, dir.z * Y_SQUASH);
			if (
				!braced &&
				momentum > 7 &&
				pointerSpeed > 110 &&
				!gazeW &&
				!yawSteer
			) {
				braced = true;
			}
			if (
				braced &&
				(pointerSpeed < 70 ||
					gazeW > 0 ||
					dx * dir.x + dz * dir.z > 0.3 * reach * Math.hypot(dir.x, dir.z))
			) {
				braced = false;
			}
			const lead =
				mixNum(TUNE.lead[0], TUNE.lead[1], smoothstep(150, 420, pointerSpeed)) *
				(1 - gazeW);
			let shiftX = dir.x * lead;
			let shiftZ = dir.z * lead;
			const shiftLen = Math.hypot(shiftX, shiftZ);
			const maxShift = 1.6 * reach;
			if (shiftLen > maxShift) {
				shiftX *= maxShift / shiftLen;
				shiftZ *= maxShift / shiftLen;
			}
			const aheadX = dx + shiftX;
			const aheadZ = dz + shiftZ;
			if (yawSteer) {
				targetYaw = wrap(
					targetYaw +
						clamp(
							wrap(yawSteer.to - targetYaw),
							-yawSteer.w * dt,
							yawSteer.w * dt,
						),
				);
			} else if (braced) {
				targetYaw = Math.atan2(dir.x, dir.z);
			} else if (
				gazeW < 0.3 &&
				Math.hypot(aheadX, aheadZ) >
					mixNum(0.45, 0.2, smoothstep(150, 420, pointerSpeed)) * reach
			) {
				targetYaw = Math.atan2(aheadX, aheadZ);
			}
			let yawError = wrap(targetYaw - yaw);
			if (Math.abs(yawError) > 2.6 && !turnFlip) {
				turnFlip = Math.sin(yaw) > 0 ? -1 : 1;
			}
			if (
				Math.abs(yawError) > 2.4 &&
				turnFlip &&
				Math.sign(yawError) !== turnFlip
			) {
				yawError += 2 * Math.PI * turnFlip;
			} else {
				turnFlip = Math.abs(yawError) > 0.6 ? Math.sign(yawError) : 0;
			}
			const turnRate = TUNE.turn;
			yawVel = clamp(
				yawVel + (turnRate * turnRate * yawError - 2 * turnRate * yawVel) * dt,
				-TUNE.turnMax,
				TUNE.turnMax,
			);
			yaw = wrap(yaw + yawVel * dt);
			const prevX = pos.x;
			const prevZ = pos.z;
			if (yawSteer) {
				const ox = target.x - reach * Math.sin(yaw) - pos.x;
				const oz = target.z - reach * Math.cos(yaw) - pos.z;
				const pull = Math.min(1, (700 * dt) / (Math.hypot(ox, oz) || 1));
				pos.x += ox * pull;
				pos.z += oz * pull;
			} else if (dist > reach) {
				let remaining: number;
				const gap = dist - reach;
				if (dash) {
					dash.max = Math.max(dash.max, gap / 0.35);
					dash.v = Math.min(
						dash.v + (dash.max / 0.07) * dt,
						dash.max,
						gap / 0.055 + 40,
					);
					remaining = Math.max(0, gap - dash.v * dt);
					if (remaining < 5) dash = null;
				} else {
					// 平滑追赶：保留原来的指数贴近手感，但限制单帧位移上限，
					// 避免指针连续快速移动时猫一帧内瞬移到目标附近
					const advance = Math.min(
						gap * (1 - Math.exp(-dt / TUNE.tow)),
						MAX_CHASE_SPEED * dt,
					);
					remaining = gap - advance;
				}
				pos.x += (dx / dist) * (gap - remaining);
				pos.z += (dz / dist) * (gap - remaining);
			} else {
				dash = null;
			}
			if (!yawSteer && !dash) {
				dx = target.x - pos.x;
				dz = target.z - pos.z;
				dist = Math.hypot(dx, dz) || 1e-6;
				const sinY = Math.sin(yaw);
				const cosY = Math.cos(yaw);
				const toward =
					dist < 0.45 * reach
						? 1
						: smoothstep(-0.1, 0.7, (dx * sinY + dz * cosY) / dist);
				const relX = dx - reach * sinY;
				const relZ = dz - reach * cosY;
				const relLen = Math.hypot(relX, relZ);
				const backVelocity =
					TUNE.back *
					(relLen / (Math.hypot(relX, relZ * Y_SQUASH) || 1)) *
					toward *
					(1 - 0.92 * smoothstep(260, 700, pointerSpeed)) *
					(dist < reach + 0.5 ? 1 : 0.4) *
					(braced ? 0.15 : 1);
				const sideFactor =
					smoothstep(4, 13, momentum) * (1 - smoothstep(95, 125, pointerSpeed));
				const forwardVel = dir.x * sinY + dir.z * cosY;
				const push =
					(1 - 0.85 * sideFactor * smoothstep(4, 25, -forwardVel)) *
					Math.min(
						relLen * (1 - Math.exp(-dt / TUNE.backLag)),
						backVelocity * dt,
					);
				if (relLen > 1e-6) {
					pos.x += (relX / relLen) * push;
					pos.z += (relZ / relLen) * push;
				}
				if (forwardVel < -4) {
					momentum = Math.min(
						60,
						momentum - forwardVel * dt * Math.hypot(sinY, cosY * Y_SQUASH),
					);
					const lateral = dir.x * cosY - dir.z * sinY;
					if (
						Math.abs(lateral) > 0.3 * pointerSpeed ? momentum < 10 : !strafeDir
					) {
						strafeDir =
							Math.abs(lateral) > 0.3 * pointerSpeed
								? lateral > 0
									? -1
									: 1
								: sinY > 0
									? 1
									: -1;
					}
					const strafe = Math.min(5.5 * sideFactor * -forwardVel, 430) * dt;
					pos.x += cosY * strafe * strafeDir;
					pos.z -= sinY * strafe * strafeDir;
				} else {
					momentum = Math.max(
						0,
						momentum - 40 * dt - Math.max(0, forwardVel) * dt,
					);
					if (!momentum) strafeDir = 0;
				}
			}
			vel.x = (pos.x - prevX) / dt;
			vel.z = (pos.z - prevZ) / dt;
		};

		const api: CatControllerApi = {
			pointerMove,
			press,
			scroll,
			meow,
			grab,
			drop,
			trigger(name: string) {
				if (grabState && grabState.until < Number.POSITIVE_INFINITY) drop();
				if (!CLIP_NAMES.includes(name)) return;
				scriptedPath = null;
				dash = null;
				yawSteer = null;
				pendingSit = null;
				const resetFidget = (): void => {
					stillTime = 0;
					stillAnchor.x = pointer.x;
					stillAnchor.y = pointer.y;
					fidget = 24;
				};
				const pawClip = Object.keys(PAW_CLIP).find(
					(key) => PAW_CLIP[key] === name,
				);
				if (pawClip) {
					if (clipState.name !== "spinFall") {
						queueClick(pawClip);
						stillTime = 0;
					}
					return;
				}
				swipe = null;
				clickQueue = [];
				burstQueue = null;
				if (isSpinClip(name)) {
					pendingAction = name;
					spinArmed = false;
					resetFidget();
					return;
				}
				if (name === "meow") {
					meow(1);
					return;
				}
				if (name === "stretch") {
					resetFidget();
					grab({ until: now + 2400 });
					return;
				}
				if (name === "roll") {
					wheel.dir = 1;
					wheel.rate = 1800;
					wheel.demo = now + 1e3 * TUNE.roll.demo;
					wheel.until = wheel.demo;
					resetFidget();
					return;
				}
				if (name === "loading") {
					loadingUntil = now + 4e3;
					resetFidget();
					return;
				}
				if (name === "walk" || name === "run") {
					const running = name === "run" && !reducedMotion;
					const rate = running ? 135 : 46;
					const distRate = running ? 340 : 105;
					const targetX = Number.isFinite(boundsW)
						? toWorldX(boundsW / 2) - pos.x
						: 1;
					const targetZ = Number.isFinite(boundsH)
						? toWorldZ(boundsH / 2) - pos.z
						: 0;
					const side =
						targetX * Math.cos(yaw) - targetZ * Math.sin(yaw) >= 0 ? 1 : -1;
					releaseToIdle(true);
					if (clipState.name === "spinFall") return;
					scriptedPath = {
						t: 0,
						dur: (2 * Math.PI * rate) / distRate,
						r: rate,
						s: side,
						yaw,
						x: toWorldX(pointer.x),
						z: toWorldZ(pointer.y),
						px: pointer.x,
						py: pointer.y,
					};
					resetFidget();
					return;
				}
				resetFidget();
				if (isResting(name)) {
					if (
						Math.abs(wrap(faceYaw() - yaw)) > 0.05 ||
						clipState.name === "spinFall"
					) {
						if (clipState.name !== "idle") {
							enterClip("idle", 0.16);
							idleClock = 0;
						}
						gait = "idle";
						pendingSit = name;
						return;
					}
					settle(name);
				} else if (name === "idle") {
					enterClip("idle", 0.16);
					idleClock = 0;
					gait = "idle";
				} else {
					enterClip(name, 0.32);
					clipState.full = true;
				}
			},
			update(rawDt: number, t?: number): CatFrame {
				let dt = clamp(+rawDt || 0, 0, 0.05);
				now = t != null && Number.isFinite(t) ? t : now + 1e3 * dt;
				if (dt < 1e-4) {
					if (frame) return frame;
					dt = 1e-4;
				}
				// 指针速度估计：取 50ms 前的历史位置
				const pointerVelocity = (() => {
					const hist = pointer.hist;
					if (hist.length < 2) return { x: 0, y: 0 };
					const timeCut = Math.max(now, hist[hist.length - 1].t) - 50;
					let idx = hist.length - 1;
					while (idx > 0 && hist[idx].t > timeCut) idx--;
					let sample = hist[idx];
					if (sample.t < timeCut && idx + 1 < hist.length) {
						const next = hist[idx + 1];
						const k = clamp(
							(timeCut - sample.t) / Math.max(1, next.t - sample.t),
							0,
							1,
						);
						sample =
							next.t - sample.t > 120
								? next
								: {
										x: mixNum(sample.x, next.x, k),
										y: mixNum(sample.y, next.y, k),
										t: sample.t,
									};
					}
					const last = hist[hist.length - 1];
					return {
						x: (last.x - sample.x) / 0.05,
						y: (last.y - sample.y) / 0.05,
					};
				})();
				const pointerSpeed = Math.hypot(pointerVelocity.x, pointerVelocity.y);
				const moved = Math.hypot(
					pointer.x - stillAnchor.x,
					pointer.y - stillAnchor.y,
				);
				stillTime += dt;
				const wakeMove =
					moved >
					Math.max(
						fidget,
						clipState.name === "sleep" || clipState.name === "lieDown"
							? TUNE.wakePx
							: isResting(clipState.name)
								? 3.5
								: 2.5,
					);
				if (stroke.n && now - strokeAt > 1e3 * TUNE.quiet) {
					stroke = { kind: null, n: 0, x: 0, y: 0, len: 0 };
				}
				if (
					now - strokeAt > 1e3 * TUNE.quiet &&
					now > quietUntil &&
					!isSpinClip(clipState.name)
				) {
					spinArmed = true;
					inAction = false;
				}
				if (grabState) {
					stillTime = 0;
					if (now > grabState.until) drop();
				}
				if (pendingAction) {
					const next = pendingAction;
					pendingAction = null;
					if (!(next === "purr360" && clipState.name === "spinFall")) {
						swipe = null;
						clickQueue = [];
						burstQueue = null;
						yawSteer = null;
						scriptedPath = null;
						dash = null;
						enterClip(next, 0.1);
						clipState.hx = gazeW > 0 ? gazeX : follow.x;
						clipState.hz = gazeW > 0 ? gazeZ : follow.z;
						clipState.len = toWorldX(stroke.len || 40);
						if (next === "purr360") {
							spinArmed = true;
							clipState.far = 0;
						}
						inAction = true;
					}
				}
				if (dt > 0) {
					wheel.rate +=
						((now < wheel.demo ? 1800 : Math.abs(wheel.d) / dt) - wheel.rate) *
						(1 - Math.exp(-dt / 0.14));
				}
				wheel.d = 0;
				const rolling = now < wheel.until;
				if (
					rolling &&
					clipState.name !== "roll" &&
					clipState.name !== "spinFall" &&
					!swipe &&
					!burstQueue &&
					!grabState
				) {
					scriptedPath = null;
					yawSteer = null;
					pendingSit = null;
					enterClip("roll", 0.15);
					clipState.v = 0;
					clipState.sum = 0;
					const to = ((65 * Math.PI) / 180) * (Math.sin(yaw) > 0 ? 1 : -1);
					if (!dash && speed < TUNE.walkOn) yawSteer = { to, w: 260 / reach };
				}

				const current = clipState;
				const clipDef = clips[current.name as keyof typeof clips];
				const duration =
					reducedMotion && isSpinClip(current.name) ? 1.5 : clipDef.duration;
				if (current.name === "spinFall") {
					current.t += dt / duration;
					stillTime = 0;
					stillAnchor.x = pointer.x;
					stillAnchor.y = pointer.y;
					if (current.t >= 1) {
						enterClip("idle", 0.12);
						gait = "idle";
						idleClock = 0;
						quietUntil = now + 1e3 * TUNE.cooldown;
						spinArmed = false;
					}
				} else if (current.name === "purr360") {
					current.t += dt / duration;
					stillTime = 0;
					stillAnchor.x = pointer.x;
					stillAnchor.y = pointer.y;
					current.far =
						Math.hypot(
							toWorldX(pointer.x) - (current.hx ?? 0),
							toWorldZ(pointer.y) - (current.hz ?? 0),
						) > Math.max(80, 1.2 * (current.len ?? 0))
							? (current.far ?? 0) + dt
							: 0;
					const far = (current.far ?? 0) > 0.14;
					if (current.t >= 1 || far) {
						enterClip("idle", far ? 0.14 : 0.1);
						gait = "idle";
						idleClock = 0;
						softUntil = now + 1e3 * TUNE.cooldown;
					}
				} else if (current.name === "wake") {
					const quick = !current.full;
					current.t +=
						dt / (quick ? TUNE.fastWake / facts.riseAt : clipDef.duration);
					if (
						current.full &&
						(moved > Math.max(TUNE.runWakePx, fidget) ||
							(pointerSpeed > 260 && moved > fidget + 8))
					) {
						releaseToIdle(true);
					}
					if (quick ? current.t >= facts.riseAt : current.t >= 1) {
						enterClip("idle", quick ? 0.18 : 0.05);
						gait = "idle";
						idleClock = 0;
						stillTime = 0;
						stillAnchor.x = pointer.x;
						stillAnchor.y = pointer.y;
						fidget = 0;
					}
				} else if (isResting(current.name)) {
					current.t += dt / clipDef.duration;
					if (wakeMove || (externalLoading && !swipe)) {
						releaseToIdle(
							moved > TUNE.runWakePx || pointerSpeed > 260 || externalLoading,
						);
					} else if (current.name === "lieDown" && current.t >= 1) {
						enterClip("sleep", 0.05);
					} else if (current.name === "sit" && stillTime > TUNE.sleepAfter) {
						enterClip("lieDown", 0.12, facts.sitAt);
					}
				} else if (current.name === "loading") {
					current.t += dt / clipDef.duration;
				} else if (current.name === "roll") {
					const rollCfg = TUNE.roll;
					stillTime = 0;
					const curV = current.v ?? 0;
					const targetRate = rolling
						? wheel.dir *
							mixNum(
								rollCfg.rate[0],
								rollCfg.rate[1],
								smoothstep(rollCfg.px[0], rollCfg.px[1], wheel.rate),
							)
						: (Math.sign(curV) || 1) * Math.max(Math.abs(curV), rollCfg.finish);
					const nextV = curV + (targetRate - curV) * (1 - Math.exp(-dt / 0.07));
					current.v = nextV;
					const prevSpin = current.t - rollCfg.up;
					current.t += nextV * dt;
					current.sum = (current.sum ?? 0) + Math.abs(nextV) * dt;
					const nextSpin = current.t - rollCfg.up;
					const finished =
						Math.floor(prevSpin) !== Math.floor(nextSpin) || reducedMotion;
					if (
						!rolling &&
						finished &&
						((current.sum ?? 0) > 0.6 || reducedMotion)
					) {
						current.t = reducedMotion ? current.t : rollCfg.up;
						enterClip("idle", 0.26);
						gait = "idle";
						idleClock = 0;
						stillAnchor.x = pointer.x;
						stillAnchor.y = pointer.y;
						fidget = 0;
					}
				}
				if (wakeMove && clipState.name !== "wake") {
					stillTime = 0;
					stillAnchor.x = pointer.x;
					stillAnchor.y = pointer.y;
					fidget = 0;
					if (yawSteer && moved > 0) yawSteer = null;
				}
				if (swipe || dash || scriptedPath)
					stillTime = Math.min(stillTime, 0.05);

				const isLoading = externalLoading || now < loadingUntil;
				const gazing =
					!grabState &&
					stroke.n >= 2 &&
					!isSpinClip(clipState.name) &&
					!scriptedPath;
				if (grabState) {
					grabState.off +=
						((grabState.on ? grabState.dy : 0) - grabState.off) *
						(1 - Math.exp(-dt / 0.06));
				}
				const pointerX = toWorldX(pointer.x);
				const pointerZ = toWorldZ(pointer.y + (grabState ? grabState.off : 0));
				let pointerDir = {
					x: pointerVelocity.x / scale,
					z: pointerVelocity.y / (scale * SIN_ELEV),
				};
				let pointerTarget = { x: pointerX, z: pointerZ };
				if (gazing) {
					const gx = toWorldX(stroke.x);
					const gz = toWorldZ(stroke.y);
					if (gazeW < 0.02) {
						gazeX = gx;
						gazeZ = gz;
					}
					gazeX += (gx - gazeX) * (1 - Math.exp(-dt / 0.1));
					gazeZ += (gz - gazeZ) * (1 - Math.exp(-dt / 0.1));
					if (
						Math.hypot(pointerX - gazeX, pointerZ - gazeZ) >
						1.25 * toWorldX(stroke.len) + 40
					) {
						stroke = { kind: null, n: 0, x: 0, y: 0, len: 0 };
					}
				}
				gazeW += ((gazing ? 1 : 0) - gazeW) * (1 - Math.exp(-dt / 0.05));
				if (gazeW < 0.003) gazeW = 0;
				if (gazeW) {
					pointerTarget.x = mixNum(pointerTarget.x, gazeX, gazeW);
					pointerTarget.z = mixNum(pointerTarget.z, gazeZ, gazeW);
					pointerDir.x *= 1 - gazeW;
					pointerDir.z *= 1 - gazeW;
				}
				if (clipState.name === "purr360") {
					pointerTarget.x = clipState.hx ?? 0;
					pointerTarget.z = clipState.hz ?? 0;
					pointerDir.x = 0;
					pointerDir.z = 0;
				}
				if (scriptedPath) {
					scriptedPath.t += dt;
					const t = Math.min(1, scriptedPath.t / scriptedPath.dur);
					const travel =
						(t - (Math.sin(2 * Math.PI * t) / (2 * Math.PI)) * 0.35) *
						2 *
						Math.PI;
					const sp = scriptedPath;
					const centerX = sp.x + sp.s * sp.r * Math.cos(sp.yaw);
					const centerZ = sp.z - sp.s * sp.r * Math.sin(sp.yaw);
					const angle = sp.yaw - (sp.s * Math.PI) / 2 + sp.s * travel;
					const goal = {
						x: centerX + sp.r * Math.sin(angle),
						z: centerZ + sp.r * Math.cos(angle),
					};
					pointerDir = {
						x: (goal.x - follow.x) / dt,
						z: (goal.z - follow.z) / dt,
					};
					pointerTarget = goal;
					if (t >= 1) scriptedPath = null;
				}
				if (pendingSit && (wakeMove || clipState.name !== "idle"))
					pendingSit = null;
				if (
					pendingSit &&
					!yawSteer &&
					Math.hypot(
						pointerX - pos.x - reach * Math.sin(yaw),
						pointerZ - pos.z - reach * Math.cos(yaw),
					) < 6
				) {
					const face = faceYaw();
					if (Math.abs(wrap(face - yaw)) > 0.05)
						yawSteer = { to: face, w: 150 / reach };
					else settle(pendingSit);
				}
				const settled =
					clipState.name === "idle" &&
					!grabState &&
					!swipe &&
					!dash &&
					!gazeW &&
					gait === "idle" &&
					!pendingSit;
				if (
					settled &&
					!yawSteer &&
					!isSpinClip(clipState.name) &&
					stillTime > (isLoading ? 0.2 : TUNE.faceAfter)
				) {
					const face = faceYaw();
					if (Math.abs(wrap(face - yaw)) > 0.25)
						yawSteer = { to: face, w: 95 / reach };
				}
				if (
					settled &&
					!yawSteer &&
					meowState &&
					meowState.t < 0.5 &&
					Math.cos(yaw) < 0.45
				) {
					yawSteer = { to: faceYaw(), w: 330 / reach };
				}
				if (yawSteer && (Math.abs(wrap(yawSteer.to - yaw)) < 0.03 || swipe)) {
					yawSteer = null;
				}
				if (
					clipState.name === "spinFall" &&
					clipState.t > 0.05 &&
					clipState.t < 0.4
				) {
					// 转圈刚开始时把朝向拉回屏幕中心方向（-45°），保证整圈都看得见
					yaw = wrap(
						yaw +
							wrap(-Math.PI / 4 - yaw) *
								Math.min(1, dt / (0.4 - clipState.t) / clips.spinFall.duration),
					);
					targetYaw = yaw;
				}
				if (
					clipState.name === "spinFall" ||
					isResting(clipState.name) ||
					(clipState.name === "wake" && clipState.full)
				) {
					vel.x = 0;
					vel.z = 0;
					yawVel *= Math.exp(-dt / 0.05);
				} else {
					const steps = Math.ceil(dt / 0.006);
					const stepDt = dt / steps;
					let sumX = 0;
					let sumZ = 0;
					for (let i = 1; i <= steps; i++) {
						steerStep(
							stepDt,
							{
								x: mixNum(follow.x, pointerTarget.x, i / steps),
								z: mixNum(follow.z, pointerTarget.z, i / steps),
							},
							pointerDir,
						);
						sumX += vel.x / steps;
						sumZ += vel.z / steps;
					}
					vel.x = sumX;
					vel.z = sumZ;
				}
				follow = pointerTarget;
				const cosY = Math.cos(yaw);
				const sinY = Math.sin(yaw);
				const alongScale = Math.hypot(sinY, 0.72 * cosY);
				const forwardSpeed = vel.x * sinY + vel.z * cosY;
				const velLen = Math.hypot(vel.x, vel.z);
				speed +=
					(Math.hypot(forwardSpeed, 0.45 * (vel.x * cosY - vel.z * sinY)) -
						speed) *
					(1 - Math.exp(-dt / 0.045));
				if (burstQueue) {
					const gap = Math.hypot(pointerX - pos.x, pointerZ - pos.z) - reach;
					const ratio = dash ? gap / Math.max(dash.v, 1) : 0;
					if (!dash || ratio < 0.07) {
						const queued = burstQueue;
						burstQueue = null;
						for (const side of queued) queueClick(side);
					}
				}
				const screenSpeed = speed * alongScale;
				if (clipState.name === "idle") {
					const prevGait = gait;
					if (grabState && gait === "run") gait = "walk";
					slowTimer = screenSpeed < TUNE.walkOff ? slowTimer + dt : 0;
					if (reducedMotion) {
						gait =
							screenSpeed > TUNE.walkOn
								? "walk"
								: slowTimer > 0.05
									? "idle"
									: gait;
					} else if (gait === "run") {
						if (screenSpeed < TUNE.runOff) {
							gait = screenSpeed < TUNE.walkOn ? "idle" : "walk";
						}
					} else if (screenSpeed > TUNE.runOn && !grabState) {
						runCharge += dt;
						if (runCharge > 0.07 * (1 - smoothstep(190, 290, screenSpeed))) {
							gait = "run";
						} else if (gait === "walk") {
							if (slowTimer > 0.05) gait = "idle";
						} else if (screenSpeed > TUNE.walkOn && !yawSteer) {
							gait = "walk";
						}
					} else if (gait === "walk") {
						if (slowTimer > 0.05) gait = "idle";
					} else if (screenSpeed > TUNE.walkOn && !yawSteer) {
						gait = "walk";
					}
					if (screenSpeed <= TUNE.runOn) runCharge = 0;
					if (gait !== prevGait) {
						if (gait === "idle") {
							idleClock = 0;
							startSpring(0.17);
						} else {
							// 新步态从四脚最贴近当前落点的相位开始
							let bestPhase = 0;
							let bestDist = 1e9;
							const cY = Math.cos(yaw);
							const sY = Math.sin(yaw);
							for (let i = 0; i < 24; i++) {
								const pose = (
									clips as unknown as Record<
										string,
										{ pose: (t: number) => CatPose }
									>
								)[gait].pose(i / 24);
								let dist = 0;
								let missing = false;
								for (const leg of LEG_NAMES) {
									const paw = paws[leg];
									if (!paw) {
										missing = true;
										break;
									}
									const p = (
										pose as unknown as Record<string, Record<string, number>>
									)[leg];
									dist +=
										((paw.x - pos.x) * sY + (paw.z - pos.z) * cY - p.z) ** 2 +
										2 * (paw.y - p.y) ** 2;
								}
								if (missing) {
									dist = 0;
									break;
								}
								if (dist < bestDist) {
									bestDist = dist;
									bestPhase = i / 24;
								}
							}
							gaitPhase = bestPhase;
							startSpring(prevGait === "idle" ? 0.13 : 0.11);
						}
					}
					if (gait === "idle") idleClock += dt / clips.idle.duration;
				}
				let strideScale = 1;
				let runAirAmt = 0;
				let tailLift = 0;
				if (clipState.name === "idle" && gait !== "idle") {
					const gaitData = facts.gait[gait];
					const rate = gait === "walk" ? TUNE.walkRate : TUNE.runRate;
					const maxStretch = mixNum(
						TUNE.stretch[0],
						TUNE.stretch[1],
						Math.abs(Math.cos(yaw)) ** 4,
					);
					strideScale = clamp(
						speed / (gaitData.stride * TUNE.ease[gait as "walk" | "run"]),
						1,
						maxStretch,
					);
					let ratePhase =
						(Math.abs(forwardSpeed) > 0.4 * velLen ? forwardSpeed : 0) /
						(gaitData.stride * strideScale);
					const cap = 1.02 * rate;
					runAirAmt =
						gait === "run" || reducedMotion
							? smoothstep(1, 1.25, Math.abs(ratePhase) / cap)
							: 0;
					if (gait === "run" && runAirAmt > 0) {
						const k = clamp(Math.abs(ratePhase) / cap, 1, 4);
						const air = gaitData.airAt(gaitPhase);
						ratePhase =
							Math.sign(ratePhase) *
							(air >= 0
								? mixNum(cap, 2.7, smoothstep(1, 2, k))
								: cap * mixNum(1, 1.45, smoothstep(1, 2, k)));
						tailLift =
							air >= 0
								? 9 * Math.sin(Math.PI * air) * smoothstep(1, 2.4, k)
								: 0;
					} else {
						ratePhase = clamp(ratePhase, -cap, cap);
					}
					if (gait === "run" && Math.abs(ratePhase) < 1.6) {
						ratePhase = ratePhase < -0.3 ? ratePhase : 1.6;
					}
					gaitPhase = frac01(gaitPhase + ratePhase * dt);
				}
				hopOffset += (tailLift - hopOffset) * (1 - Math.exp(-dt / 0.03));
				// 无聊了：坐下、加载、或被外部触发加载
				if (
					clipState.name === "idle" &&
					!swipe &&
					!burstQueue &&
					!dash &&
					!scriptedPath &&
					!yawSteer &&
					!gazeW &&
					gait === "idle" &&
					!pendingSit &&
					(settled || reducedMotion) &&
					(isLoading
						? stillTime > 0.22 && enterClip("loading", 0.3)
						: stillTime > TUNE.sitAfter && enterClip("sit", 0.34))
				) {
					// 进入坐姿（副作用由 enterClip 完成）
				}
				if (clipState.name === "loading") {
					if (wakeMove) {
						enterClip("idle", 0.16);
						gait = "idle";
						idleClock = 0;
					} else if (!isLoading) {
						enterClip("sit", 0.2, clipState.t % 1);
						stillTime = Math.max(stillTime, TUNE.sitAfter);
					}
				}
				const clipName = clipState.name;
				let pose: CatPose;
				if (clipName === "idle") {
					if (gait === "idle") {
						pose = clips.idle.pose(reducedMotion ? 0 : frac01(idleClock));
					} else if (reducedMotion && runAirAmt > 0) {
						pose = clips.idle.pose(0);
					} else {
						pose = (
							clips as unknown as Record<
								string,
								{ pose: (t: number) => CatPose }
							>
						)[gait].pose(gaitPhase);
						if (strideScale > 1) {
							const midMap = facts.gait[gait].mid;
							for (const leg of LEG_NAMES) {
								const part = (
									pose as unknown as Record<string, Record<string, number>>
								)[leg];
								part.z = midMap[leg] + (part.z - midMap[leg]) * strideScale;
							}
						}
					}
				} else if (reducedMotion && clipName === "roll") {
					pose = clips.roll.pose(0.86);
				} else if (reducedMotion && isSpinClip(clipName)) {
					pose = (
						clips as unknown as Record<string, { pose: (t: number) => CatPose }>
					)[clipName].pose(clipName === "spinFall" ? 0.74 : 0.5);
					if (clipName === "purr360") pose.root.yaw = 0;
				} else {
					const def = (
						clips as unknown as Record<
							string,
							{ loop: boolean; pose: (t: number, yaw: number) => CatPose }
						>
					)[clipName];
					pose = def.pose(
						def.loop ? frac01(clipState.t) : Math.min(1, clipState.t),
						yaw,
					);
				}
				// 拍爪叠加在基础姿势上
				if (swipe) {
					const cur = swipe;
					const weight = clickQueue.length ? 1.7 : 1;
					cur.t +=
						(dt / clips[PAW_CLIP[cur.side] as keyof typeof clips].duration) *
						(cur.t < facts.hit ? weight : 1.25 * weight);
					if (cur.t >= facts.hit && !cur.hit) {
						cur.hit = true;
						cur.now = true;
						cur.hx = follow.x;
						cur.hz = follow.z;
					}
					if (
						clickQueue.length &&
						cur.hit &&
						!cur.now &&
						cur.t > facts.hit + 0.08
					) {
						// 连拍：立刻切到下一爪（从命中后的前伸位置继续）
						swipe = {
							side: clickQueue.shift() ?? cur.side,
							t: 0.1,
							hit: false,
							chained: true,
						};
						startSpring(0.07);
					}
					const sw = swipe;
					if (sw.t >= 1) {
						swipe = null;
						stillTime = 0;
					} else {
						const pawClip = clips[PAW_CLIP[sw.side] as keyof typeof clips] as {
							pose: (t: number, yaw: number) => CatPose;
						};
						const moved = pawClip.pose(sw.t, yaw);
						const base = pawClip.pose(0, yaw);
						const blendLegs = PAW_LEGS[sw.side];
						const movingWeight = gait === "idle" ? 0 : 1;
						sw.mv =
							sw.mv == null
								? movingWeight
								: sw.mv + (movingWeight - sw.mv) * (1 - Math.exp(-dt / 0.05));
						const env =
							(sw.chained ? 1 : smoothstep(0, 0.1, sw.t)) *
							(1 - smoothstep(0.76, 1, sw.t));
						const mv = sw.mv;
						const poseRecord = pose as unknown as Record<
							string,
							Record<string, number>
						>;
						const movedRecord = moved as unknown as Record<
							string,
							Record<string, number>
						>;
						const baseRecord = base as unknown as Record<
							string,
							Record<string, number>
						>;
						for (const partKey of Object.keys(movedRecord)) {
							if (partKey === "spinner" || partKey === "shadow") continue;
							if (blendLegs.includes(partKey)) {
								for (const field of Object.keys(movedRecord[partKey])) {
									poseRecord[partKey][field] = mixNum(
										poseRecord[partKey][field],
										movedRecord[partKey][field],
										env,
									);
								}
								continue;
							}
							const w =
								partKey === "fx"
									? 1
									: LEG_NAMES.includes(partKey)
										? 1 - mv
										: partKey === "pelvis"
											? 1 - 0.55 * mv
											: partKey === "root"
												? 1 - 0.6 * mv
												: partKey === "chest"
													? 1 - 0.3 * mv
													: 1 - 0.15 * mv;
							for (const field of Object.keys(movedRecord[partKey])) {
								if (partKey === "fx" && field === "phase") continue;
								poseRecord[partKey][field] =
									poseRecord[partKey][field] +
									(movedRecord[partKey][field] - baseRecord[partKey][field]) *
										w;
							}
						}
					}
				}
				// 抓握 / 拉伸：把姿势混合到伸懒腰动作
				if (grabState) {
					const g = grabState;
					const near =
						!dash &&
						Math.hypot(pointerX - pos.x, pointerZ - pos.z) < reach + 34;
					g.t += dt;
					g.g +=
						((g.on && near && clipName === "idle" ? 1 : 0) - g.g) *
						(1 - Math.exp(-dt / 0.075));
					if (clipName === "spinFall" || (!g.on && g.g < 0.01)) {
						grabState = null;
					} else {
						const stretchPose = stretchAt(
							reducedMotion ? 0 : frac01(g.t / clips.stretch.duration),
							g.h,
						);
						const mixG = g.g;
						const poseRecord = pose as unknown as Record<
							string,
							Record<string, number>
						>;
						const stretchRecord = stretchPose as unknown as Record<
							string,
							Record<string, number>
						>;
						for (const [partKey, factor] of [
							["pelvis", 0.85],
							["chest", 0.9],
							["head", 0.9],
							["earL", 1],
							["earR", 1],
							["tail", 0.9],
						] as const) {
							for (const field of Object.keys(stretchRecord[partKey])) {
								poseRecord[partKey][field] = mixNum(
									poseRecord[partKey][field],
									stretchRecord[partKey][field],
									mixG * factor,
								);
							}
						}
						for (const leg of ["legBL", "legBR"] as const) {
							pose[leg].z += -5 * mixG;
						}
						for (const leg of ["legFL", "legFR"] as const) {
							for (const field of Object.keys(stretchRecord[leg])) {
								poseRecord[leg][field] = mixNum(
									poseRecord[leg][field],
									stretchRecord[leg][field],
									mixG,
								);
							}
						}
					}
				}
				// 喵叫
				if (meowState) {
					const m = meowState;
					m.t += dt / clips.meow.duration;
					m.clock += dt;
					m.loud += (m.to - m.loud) * (1 - Math.exp(-dt / 0.05));
					stillTime = Math.min(stillTime, 0.1);
					if (m.t >= 1 || clipName === "spinFall") {
						meowState = null;
					} else {
						scream(pose, meowAt(m.t), m.loud, reducedMotion ? 0 : m.clock);
					}
				}
				const activeLegs = swipe
					? PAW_LEGS[swipe.side]
					: grabState && grabState.g > 0.02
						? PAW_LEGS.both
						: [];
				sampleFields(pose, poseAnim);
				// 姿势弹簧：把刚采样的目标值做带惯性的五阶 Hermite 过渡
				if (spring) {
					if (spring.fresh) {
						spring.fresh = false;
						for (let i = 0; i < FIELD_COUNT; i++) {
							let delta = poseTarget[i] - poseAnim[i];
							let velocity = poseTarget[i] - poseTargetPrev[i];
							if (FIELD_TABLE[i][2]) {
								delta = wrap(delta);
								velocity = wrap(velocity);
							}
							velocity /= lastDt;
							const reach3 = (3 * Math.abs(delta)) / spring.dur;
							springInit[i] = delta;
							springVel[i] =
								velocity * delta > 0
									? Math.sign(velocity) *
										Math.min(Math.abs(velocity), 0.5 * reach3)
									: Math.sign(velocity) * Math.min(Math.abs(velocity), reach3);
						}
					}
					spring.t += dt;
					const wNormal = springWeights(spring.dur, spring.t);
					const wTail = springWeights(1.6 * spring.dur, spring.t);
					for (let i = 0; i < FIELD_COUNT; i++) {
						const w = FIELD_TABLE[i][0] === "tail" ? wTail : wNormal;
						poseAnim[i] =
							poseAnim[i] + springInit[i] * w[0] + springVel[i] * w[1];
					}
					const poseRecord = pose as unknown as Record<
						string,
						Record<string, number>
					>;
					for (let i = 0; i < FIELD_COUNT; i++) {
						const entry = FIELD_TABLE[i];
						poseRecord[entry[0]][entry[1]] = poseAnim[i];
					}
					clampFields(pose.fx as unknown as Record<string, number>, [
						"zzz",
						"hearts",
						"stars",
						"impactL",
						"impactR",
						"purr",
						"meow",
						"loud",
					]);
					clampFields(pose.eyes as unknown as Record<string, number>, [
						"open",
						"happy",
						"dizzy",
					]);
					for (const leg of LEG_NAMES) {
						const part = (
							pose as unknown as Record<string, Record<string, number>>
						)[leg];
						part.curl = clamp(part.curl, 0, 1);
						if (!pose.root.roll) part.y = Math.max(part.y, 0);
					}
					if (spring.t >= 1.6 * spring.dur) spring = null;
				}
				poseTargetPrev.set(poseTarget);
				poseTarget.set(poseAnim);
				lastDt = dt;
				fxPhase =
					clipName === "sleep" ||
					clipName === "spinFall" ||
					clipName === "purr360"
						? pose.fx.phase
						: frac01(fxPhase + 0.35 * dt);
				pose.fx.phase = fxPhase;
				if (clipName === "spinFall") eyesPhase = pose.eyes.phase;
				else pose.eyes.phase = eyesPhase;
				loadingBlend +=
					((isLoading ? 1 : 0) - loadingBlend) * (1 - Math.exp(-dt / 0.06));
				if (loadingBlend < 0.004) {
					loadingBlend = 0;
					spinnerPhase = 0;
				} else {
					spinnerPhase += dt * facts.spin;
				}
				pose.spinner.alpha = Math.min(1, 1.02 * loadingBlend);
				pose.spinner.phase = frac01(facts.spin0 + spinnerPhase);
				// 身体摆动与视线：弹性脚跟 + 头部看向指针
				(() => {
					const name = clipState.name;
					const relaxed = name === "idle" && !reducedMotion;
					const bounce = motion;
					lookSpring.w +=
						((relaxed ? 1 : name === "sit" || name === "loading" ? 0.25 : 0) -
							lookSpring.w) *
						(1 - Math.exp(-dt / 0.09));
					const sub = dt / 4;
					for (let i = 0; i < 4; i++) {
						bounce.vx += (vel.x - bounce.vx) * (1 - Math.exp(-sub / 0.03));
						bounce.vz += (vel.z - bounce.vz) * (1 - Math.exp(-sub / 0.03));
						bounce.ax += (300 * (bounce.vx - bounce.tx) - 17 * bounce.ax) * sub;
						bounce.az += (300 * (bounce.vz - bounce.tz) - 17 * bounce.az) * sub;
						bounce.tx += bounce.ax * sub;
						bounce.tz += bounce.az * sub;
						tailSpring.v +=
							(210 * (0.075 * clamp(yawVel, -9, 9) - tailSpring.x) -
								13 * tailSpring.v) *
							sub;
						tailSpring.x += tailSpring.v * sub;
					}
					if (reducedMotion) return;
					const cosY2 = Math.cos(yaw);
					const sinY2 = Math.sin(yaw);
					const dvx = bounce.tx - bounce.vx;
					const dvz = bounce.tz - bounce.vz;
					const w = lookSpring.w;
					const lagForward =
						softLimit(0.02 * (dvx * sinY2 + dvz * cosY2), 6) * w;
					const lagSide = softLimit(0.016 * (dvx * cosY2 - dvz * sinY2), 4) * w;
					pose.pelvis.z += 0.4 * lagForward;
					pose.chest.z += 0.8 * lagForward;
					pose.head.z += 1.35 * lagForward;
					pose.head.y -= 0.3 * Math.abs(lagForward);
					pose.chest.y -= 0.15 * Math.abs(lagForward);
					pose.head.pitch += 0.022 * lagForward;
					pose.pelvis.x += 0.3 * lagSide;
					pose.chest.x += 0.6 * lagSide;
					pose.head.x += 1.1 * lagSide;
					pose.head.roll -= 0.02 * lagSide;
					pose.earL.pitch += 0.02 * Math.max(0, -lagForward);
					pose.earR.pitch += 0.02 * Math.max(0, -lagForward);
					const tailDrag = softLimit(tailSpring.x, 0.75) * w;
					pose.tail.side -= 0.6 * tailDrag;
					pose.tail.curlSide -= 1.5 * tailDrag;
					pose.tail.curlUp += softLimit(0.05 * lagForward, 0.3);
					const lookX = pointerX + pointerDir.x * TUNE.look - pos.x;
					const lookZ = pointerZ + pointerDir.z * TUNE.look - pos.z;
					const lookDist = Math.hypot(lookX, lookZ);
					let lookYaw = 0;
					let lookEx = 0;
					let lookEy = 0;
					if (relaxed && lookDist > 0.5 * reach) {
						const angle = wrap(Math.atan2(lookX, lookZ) - yaw);
						lookYaw =
							clamp(angle, -0.85, 0.85) * (Math.abs(angle) > 2.6 ? 0.3 : 1);
						lookEx = clamp(1.4 * angle, -1, 1);
						lookEy =
							-clamp((reach - lookDist) / reach, 0, 0.6) +
							0.35 * (swipe ? 1 : 0) * -1;
					}
					const ease = 1 - Math.exp(-dt / 0.055);
					lookSpring.yaw += (0.8 * lookYaw - lookSpring.yaw) * ease;
					lookSpring.ex += (lookEx - lookSpring.ex) * ease;
					lookSpring.ey += (lookEy - lookSpring.ey) * ease;
					pose.head.yaw += lookSpring.yaw * w;
					pose.head.roll -= 0.12 * lookSpring.yaw * w;
					pose.eyes.lookX = clamp(pose.eyes.lookX + lookSpring.ex * w, -1, 1);
					pose.eyes.lookY = clamp(pose.eyes.lookY + lookSpring.ey * w, -1, 1);
				})();
				wakeHop = Math.max(0, wakeHop - dt / 0.3);
				const wakeBounce = reducedMotion
					? 0
					: 4.5 *
						smoothstep(9, 15, Math.abs(yawVel)) *
						(clipName === "idle" ? 1 : 0);
				const hop = reducedMotion
					? 0
					: hopOffset + 11 * Math.sin(Math.PI * wakeHop) + wakeBounce;
				if (hop > 0) {
					pose.root.y += hop;
					pose.shadow.scale *= 1 - 0.012 * hop;
					pose.shadow.alpha *= 1 - 0.015 * hop;
				}
				// 爪子落点与步态步进（脚踩在屏幕上而不是跟身体刚性移动）
				(() => {
					const totalYaw = yaw + pose.root.yaw;
					const cosT = Math.cos(totalYaw);
					const sinT = Math.sin(totalYaw);
					const baseX = pos.x + pose.root.x;
					const baseZ = pos.z + pose.root.z;
					const groundedClip =
						clipName === "idle" || clipName === "sit" || clipName === "loading";
					const liftFeet = hop > 1.2 || !groundedClip;
					const stepping = LEG_NAMES.filter((leg) => paws[leg]?.step);
					const settledNow = speed < 14 && Math.abs(yawVel) < 0.6;
					const activity =
						Math.hypot(vel.x, vel.z * Y_SQUASH) + 20 * Math.abs(yawVel);
					const stepDur = clamp(0.17 - 2e-4 * activity, 0.09, 0.17);
					const moving: [number, string, PawState][] = [];
					for (const leg of LEG_NAMES) {
						const target = (
							pose as unknown as Record<string, Record<string, number>>
						)[leg];
						const restX = baseX + target.x * cosT + target.z * sinT;
						const restZ = baseZ - target.x * sinT + target.z * cosT;
						let paw = paws[leg];
						if (!paw) {
							paw = {
								x: restX,
								z: restZ,
								y: target.y,
								bx: 0,
								bz: 0,
								by: 0,
								rx: 0,
								rz: 0,
								h: 0,
								curl: 0,
								down: true,
								step: null,
							};
							paws[leg] = paw;
						}
						paw.bx = restX;
						paw.bz = restZ;
						paw.by = target.y;
						paw.curl = target.curl;
						if (liftFeet || target.y > 0.9 || activeLegs.includes(leg)) {
							paw.step = null;
							paw.down = false;
							const decay = Math.exp(
								-dt /
									(activeLegs.includes(leg) ? 0.03 : liftFeet ? 0.05 : 0.04),
							);
							paw.rx *= decay;
							paw.rz *= decay;
							paw.h *= decay;
						} else if (paw.step) {
							const step = paw.step;
							step.u = Math.min(1, step.u + dt / step.dur);
							const ease = smoothstep(0, 1, step.u);
							const followK =
								step.tx == null ? 1 : 1 - smoothstep(0.35, 0.7, step.u);
							const landX = restX + clamp(vel.x * step.dur * 0.6, -14, 14);
							const landZ = restZ + clamp(vel.z * step.dur * 0.6, -14, 14);
							let landTargetX = step.tx ?? landX;
							let landTargetZ = step.tz ?? landZ;
							if (followK === 1) {
								landTargetX = landX;
								landTargetZ = landZ;
							} else {
								landTargetX = mixNum(landTargetX, landX, followK);
								landTargetZ = mixNum(landTargetZ, landZ, followK);
							}
							step.tx = landTargetX;
							step.tz = landTargetZ;
							paw.rx = mixNum(step.x, landTargetX, ease) - restX;
							paw.rz = mixNum(step.z, landTargetZ, ease) - restZ;
							paw.h = step.h * Math.sin(Math.PI * step.u);
							paw.curl = Math.max(paw.curl, 0.5 * Math.sin(Math.PI * step.u));
							if (step.u >= 1) {
								paw.step = null;
								paw.down = true;
								paw.h = 0;
							}
						} else {
							if (paw.down) {
								paw.rx = paw.x - restX;
								paw.rz = paw.z - restZ;
							} else {
								paw.down = true;
							}
							paw.h *= Math.exp(-dt / 0.03);
							if (runAirAmt > 0 && gait !== "idle") {
								const decay = Math.exp((-dt / 0.05) * runAirAmt);
								paw.rx *= decay;
								paw.rz *= decay;
							}
							moving.push([Math.hypot(paw.rx, paw.rz * Y_SQUASH), leg, paw]);
						}
					}
					moving.sort((a, b) => b[0] - a[0]);
					const stepAt =
						settledNow && gait === "idle" ? TUNE.settleAt : TUNE.stepAt;
					const stepMax = TUNE.stepMax * (gait === "run" ? 1.4 : 1);
					let steppingCount = stepping.length;
					for (const [dist, leg, paw] of moving) {
						if (
							dist > stepMax ||
							(dist > stepAt &&
								steppingCount < 2 &&
								!paws[OPPOSITE_LEG[leg]].step)
						) {
							paw.step = {
								u: 0,
								dur: dist > stepMax ? 0.75 * stepDur : stepDur,
								x: paw.x,
								z: paw.z,
								h: clamp(3 + 0.35 * dist, 3, 9),
							};
							steppingCount++;
						}
					}
					for (const leg of LEG_NAMES) {
						const paw = paws[leg];
						const target = (
							pose as unknown as Record<string, Record<string, number>>
						)[leg];
						let px = paw.bx + paw.rx;
						let pz = paw.bz + paw.rz;
						const lift = 0;
						if (grabState && !swipe && activeLegs.includes(leg)) {
							const cosG = Math.cos(yaw);
							const sinG = Math.sin(yaw);
							const g = grabState.g;
							let gx = follow.x - (pos.x + reach * sinG);
							let gz = follow.z - (pos.z + reach * cosG);
							const gDist = Math.hypot(gx, gz);
							if (gDist > 26) {
								gx *= 26 / gDist;
								gz *= 26 / gDist;
							}
							grabState.x = pos.x + reach * sinG + gx;
							grabState.z = pos.z + reach * cosG + gz;
							px += gx * g;
							pz += gz * g;
							pose.chest.x += 0.15 * (gx * cosG - gz * sinG) * g;
							pose.chest.z += 0.15 * (gx * sinG + gz * cosG) * g;
						} else if (activeLegs.includes(leg) && swipe) {
							const pawAtHit = (
								clips[PAW_CLIP[swipe.side] as keyof typeof clips] as {
									pose: (t: number, yaw: number) => CatPose;
								}
							).pose(facts.hit, yaw);
							const targetLeg = (
								pawAtHit as unknown as Record<string, Record<string, number>>
							)[leg];
							const local = {
								x: activeLegs.length > 1 ? 0 : targetLeg.x,
								z: targetLeg.z,
							};
							const weight = 0.25 / activeLegs.length;
							const reachAmt =
								smoothstep(0.12, facts.hit, swipe.t) *
								(1 - smoothstep(0.56, 0.86, swipe.t));
							const cosS = Math.cos(yaw);
							const sinS = Math.sin(yaw);
							const forward = local.z + 1.8;
							const hitX = swipe.hit ? (swipe.hx ?? follow.x) : follow.x;
							const hitZ = swipe.hit ? (swipe.hz ?? follow.z) : follow.z;
							let dx = hitX - (pos.x + local.x * cosS + forward * sinS);
							let dz = hitZ - (pos.z - local.x * sinS + forward * cosS);
							const d = Math.hypot(dx, dz);
							if (d > 26) {
								dx *= 26 / d;
								dz *= 26 / d;
							}
							swipe.cx = dx * reachAmt;
							swipe.cz = dz * reachAmt;
							px += swipe.cx;
							pz += swipe.cz;
							pose.chest.x += (swipe.cx * cosS - swipe.cz * sinS) * weight;
							pose.chest.z += (swipe.cx * sinS + swipe.cz * cosS) * weight;
							paw.lx = px;
							paw.lz = pz;
							paw.wasHit = true;
						} else if (paw.wasHit) {
							paw.wasHit = false;
						}
						paw.x = px;
						paw.z = pz;
						paw.y = target.y + paw.h + lift;
						const rx = px - baseX;
						const rz = pz - baseZ;
						target.x = rx * cosT - rz * sinT;
						target.z = rx * sinT + rz * cosT;
						target.y = paw.y;
						target.curl = paw.curl;
					}
				})();
				pose.root.yaw += yaw;
				const stateName =
					clipName === "spinFall"
						? clipName
						: swipe
							? PAW_CLIP[swipe.side]
							: grabState?.on
								? "stretch"
								: meowState
									? "meow"
									: clipName === "purr360" || clipName === "roll"
										? clipName
										: isLoading
											? "loading"
											: clipName === "idle"
												? yawSteer
													? "walk"
													: gait
												: clipName;
				frame = {
					pose,
					x: toScreenX(pos.x),
					y: toScreenY(pos.z),
					scale,
					state: stateName,
					hotspot: { x: pointer.x, y: pointer.y },
					grip:
						grabState && grabState.g > 0.02
							? {
									x: toScreenX(grabState.x),
									y: toScreenY(grabState.z),
									g: grabState.g,
									on: grabState.on,
								}
							: null,
					away: Math.hypot(
						toScreenX(pos.x + reach * Math.sin(yaw)) - pointer.x,
						toScreenY(pos.z + reach * Math.cos(yaw)) - pointer.y,
					),
				};
				if (stateName !== lastState) {
					const prev = lastState;
					lastState = stateName;
					emit("state", { state: stateName, prev });
				}
				if (swipe?.now) {
					swipe.now = false;
					emit("hit", { side: swipe.side, x: pointer.x, y: pointer.y });
				}
				return frame;
			},
			pointerLeave,
			setLoading(on: boolean) {
				externalLoading = Boolean(on);
				if (!on) loadingUntil = 0;
			},
			setBounds(w: number, h: number) {
				boundsW = w > 0 ? w : Number.POSITIVE_INFINITY;
				boundsH = h > 0 ? h : Number.POSITIVE_INFINITY;
				const nx = clamp(pointer.x, 0, boundsW);
				const ny = clamp(pointer.y, 0, boundsH);
				if (nx !== pointer.x || ny !== pointer.y) {
					pointer.x = nx;
					pointer.y = ny;
					pointer.hist.length = 0;
					tracker.reset();
					startDash();
				}
			},
			setScale(next: number) {
				if (!(next > 0) || next === scale) return;
				const oldX = toWorldX(pointer.x);
				const oldZ = toWorldZ(pointer.y);
				scale = next;
				const dx = toWorldX(pointer.x) - oldX;
				const dz = toWorldZ(pointer.y) - oldZ;
				pos.x += dx;
				pos.z += dz;
				follow.x += dx;
				follow.z += dz;
				gazeX += dx;
				gazeZ += dz;
				if (clipState.hx != null) {
					clipState.hx += dx;
					clipState.hz = (clipState.hz ?? 0) + dz;
				}
				if (grabState) {
					grabState.x += dx;
					grabState.z += dz;
				}
				if (scriptedPath) {
					scriptedPath.x += dx;
					scriptedPath.z += dz;
				}
				if (swipe && swipe.hx != null) {
					swipe.hx += dx;
					swipe.hz = (swipe.hz ?? 0) + dz;
				}
				for (const key of Object.keys(paws)) {
					const paw = paws[key];
					paw.x += dx;
					paw.z += dz;
					if (paw.step) {
						paw.step.x += dx;
						paw.step.z += dz;
						if (paw.step.tx != null) {
							paw.step.tx += dx;
							paw.step.tz = (paw.step.tz ?? 0) + dz;
						}
					}
				}
			},
			setReducedMotion(value: boolean) {
				if (reducedMotion !== Boolean(value)) {
					reducedMotion = Boolean(value);
					startSpring(0.15);
				}
			},
			on(event, cb) {
				const set = listeners[event];
				if (!set) return () => {};
				set.add(cb as (payload: unknown) => void);
				return () => set.delete(cb as (payload: unknown) => void);
			},
		};
		sampleFields(clips.idle.pose(0), poseAnim);
		poseTarget.set(poseAnim);
		poseTargetPrev.set(poseAnim);
		return api;
	},
};

export type { CatPose };
export { makePose, mergePose };
