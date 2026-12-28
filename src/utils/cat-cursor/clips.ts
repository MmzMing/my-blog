/**
 * 动作片段（CatClips）：用关键姿势 + Hermite 样条拼出走路、奔跑、坐、趴、睡、醒、
 * 拍爪、转圈摔倒、呼噜转圈、伸懒腰、喵、打滚等动作。
 * 关键帧、缓动、相位与随机抖动都保持原样。
 */
import { frac, smoothstep, TAU } from "./math";
import {
	type CatPose,
	type CatPosePart,
	type CatPosePatch,
	DEG,
	lerpPose,
	makePose,
	mergePose,
} from "./pose";

/** 以圈为周期的正弦 / 余弦（片段里 e 是 0~1 的归一化时间） */
const wave = (e: number): number => Math.sin(e * TAU);
const waveCos = (e: number): number => Math.cos(e * TAU);
const clamp01 = (e: number, lo = 0, hi = 1): number =>
	e < lo ? lo : e > hi ? hi : e;
const mixNum = (a: number, b: number, t: number): number => a + (b - a) * t;
/** 余弦鼓包：以 center 为中心、半宽 width，范围外为 0 */
function bumpAt(v: number, center: number, width: number): number {
	const n = Math.abs(v - center) / width;
	return n >= 1 ? 0 : (1 + Math.cos(n * Math.PI)) / 2;
}
/** 0~1 归一化时间上的平滑开窗 */
function windowAt(
	v: number,
	start: number,
	end: number,
	feather: number,
): number {
	return (
		smoothstep(start, start + feather, v) *
		(1 - smoothstep(end - feather, end, v))
	);
}

function clonePose(pose: CatPose): CatPose {
	const out: Record<string, Record<string, number>> = {};
	for (const key of Object.keys(pose) as CatPosePart[]) {
		out[key] = Object.assign({}, pose[key]);
	}
	return out as CatPose;
}

function over(base: CatPose, patch?: CatPosePatch): CatPose {
	return mergePose(clonePose(base), patch ?? {});
}

/** 关键帧序列器：returns 把归一化时间映射成姿势的函数 */
function sequence(
	keys: [number, CatPose, "hit"?][],
	timing: Partial<Record<string, number>> = {},
): (e: number) => CatPose {
	const count = keys.length;
	const times = keys.map((key) => key[0]);
	const parts = Object.keys(keys[0][1]);
	const tracks: Record<
		string,
		Record<string, { v: number[]; mi: number[]; mo: number[] }>
	> = {};
	for (const part of parts) {
		tracks[part] = {};
		for (const field of Object.keys(
			(keys[0][1] as unknown as Record<string, Record<string, number>>)[part],
		)) {
			const get = (pose: CatPose, key: string): number =>
				(pose as unknown as Record<string, Record<string, number>>)[part][key];
			const values = keys.map((key) => get(key[1], field));
			const slopes: number[] = [];
			const incoming = new Array<number>(count).fill(0);
			const outgoing = new Array<number>(count).fill(0);
			for (let i = 0; i < count - 1; i++) {
				slopes.push((values[i + 1] - values[i]) / (times[i + 1] - times[i]));
			}
			for (let i = 1; i < count - 1; i++) {
				if (keys[i][2] !== "hit") {
					if (slopes[i - 1] * slopes[i] > 0) {
						const left = times[i] - times[i - 1];
						const right = times[i + 1] - times[i];
						const a = 2 * right + left;
						const b = right + 2 * left;
						const tangent = (a + b) / (a / slopes[i - 1] + b / slopes[i]);
						incoming[i] = tangent;
						outgoing[i] = tangent;
					}
				} else {
					incoming[i] = 2 * slopes[i - 1];
					outgoing[i] = 0;
				}
			}
			tracks[part][field] = { v: values, mi: incoming, mo: outgoing };
		}
	}
	const sampleTrack = (
		track: { v: number[]; mi: number[]; mo: number[] },
		time: number,
	): number => {
		let seg = 0;
		while (seg < count - 2 && time >= times[seg + 1]) seg++;
		const span = times[seg + 1] - times[seg];
		const i = clamp01((time - times[seg]) / span);
		const i2 = i * i;
		const i3 = i2 * i;
		return (
			(2 * i3 - 3 * i2 + 1) * track.v[seg] +
			(i3 - 2 * i2 + i) * span * track.mo[seg] +
			(3 * i2 - 2 * i3) * track.v[seg + 1] +
			(i3 - i2) * span * track.mi[seg + 1]
		);
	};
	return (e: number): CatPose => {
		const out: Record<string, Record<string, number>> = {};
		for (const part of parts) {
			const leadTime = timing[part] || 0;
			// 让尾巴、耳朵等部位稍微晚一点或早一点到达关键帧
			const time = leadTime
				? clamp01(
						e -
							leadTime *
								smoothstep(0, 3 * leadTime, e) *
								(1 - smoothstep(1 - 3 * leadTime, 1, e)),
					)
				: e;
			out[part] = {};
			for (const field of Object.keys(tracks[part])) {
				out[part][field] = sampleTrack(tracks[part][field], time);
			}
		}
		return out as CatPose;
	};
}

const walkBase = (patch?: CatPosePatch): CatPose =>
	mergePose(
		makePose({
			pelvis: { y: 28, z: -16.5 },
			chest: { y: 29.5, z: 14 },
			head: { y: 53, z: 23 },
		}),
		patch ?? {},
	);
const idleBase = walkBase({
	tail: { lift: 50 * DEG, curlUp: 55 * DEG, side: 0, curlSide: 0 },
});

/** 待机：呼吸、歪头、眨眼、尾巴摆动与偶尔抖耳 */
function idlePose(e: number): CatPose {
	const t = clonePose(idleBase);
	const breath = 0.5 - 0.5 * waveCos(2 * e);
	t.chest.y += 0.9 * breath;
	t.pelvis.y += 0.5 * breath;
	t.head.y += 1.4 * (0.5 - 0.5 * waveCos(2 * e - 0.08));
	t.head.x += 0.9 * wave(e);
	t.head.yaw += 6 * DEG * bumpAt(e, 0.62, 0.2);
	t.head.roll += 4 * DEG * bumpAt(e, 0.62, 0.22);
	t.pelvis.x += 0.7 * wave(e);
	t.chest.x += 0.7 * wave(e);
	t.tail.side += 14 * DEG * wave(e);
	t.tail.curlSide += 30 * DEG * wave(e - 0.14);
	t.tail.curlUp += 8 * DEG * wave(2 * e - 0.2);
	t.eyes.open = 1 - bumpAt(e, 0.3, 0.035) - 0;
	const twitch = bumpAt(e, 0.545, 0.022) + 0.7 * bumpAt(e, 0.6, 0.022);
	t.earL.splay += 24 * DEG * twitch;
	t.earL.pitch += 14 * DEG * twitch;
	return t;
}

const idleRest = idlePose(0);
const WALK_STRIDE = 40;
const WALK_DUTY = 0.62;
const WALK_LEG_PHASE: Record<string, number> = {
	legBL: 0,
	legFL: 0.25,
	legBR: 0.5,
	legFR: 0.75,
};

/** 单条腿的迈步曲线：支撑相沿地面后移，摆动相抬起前摆 */
function legCycle(
	phase: number,
	stride: number,
	duty: number,
	lift: number,
): { z: number; y: number; curl: number; swing: number } {
	const half = (stride * duty) / 2;
	const p = frac(phase);
	if (p < duty) {
		return { z: half - stride * p, y: 0, curl: 0, swing: 0 };
	}
	const s = (p - duty) / (1 - duty);
	const endZ = -stride * (1 - duty);
	const s2 = s * s;
	const s3 = s2 * s;
	return {
		z:
			(2 * s3 - 3 * s2 + 1) * -half +
			(s3 - 2 * s2 + s) * endZ +
			(3 * s2 - 2 * s3) * half +
			(s3 - s2) * endZ,
		y: lift * Math.sin(Math.PI * s ** 0.85) ** 1.25,
		curl: Math.sin(Math.PI * s ** 0.7) ** 2,
		swing: Math.sin(Math.PI * s),
	};
}

const RUN_STRIDE = 100;
const RUN_DUTY = 0.27;
const RUN_LEG_PHASE: Record<string, number> = {
	legBL: 0,
	legBR: 0.07,
	legFR: 0.43,
	legFL: 0.51,
};

/** 坐姿基础 */
const sitBase = makePose({
	pelvis: { y: 14, z: -6 },
	chest: { y: 33, z: 3.5 },
	head: { y: 62.5, z: 12, yaw: 0.47, roll: 0.15, pitch: -0.04 },
	legFL: { x: 7.5, z: 18 },
	legFR: { x: -7.5, z: 18 },
	legBL: { x: 16, z: 8 },
	legBR: { x: -16, z: 8 },
	tail: { lift: 0, side: 2.35, curlUp: 0, curlSide: -2.1 },
});

/** 睡觉基础姿势 */
const sleepBase = makePose({
	pelvis: { x: 6, y: 12, z: -15 },
	chest: { x: -2, y: 12, z: 5 },
	head: { x: 4, y: 14, z: 22, yaw: 52 * DEG, pitch: 10 * DEG, roll: 14 * DEG },
	earL: { pitch: 8 * DEG, splay: 6 * DEG },
	earR: { pitch: 8 * DEG, splay: 4 * DEG },
	legFL: { x: 13, z: 9, curl: 1 },
	legFR: { x: -4, z: 16, curl: 1 },
	legBL: { x: 17, z: 1, curl: 0.6 },
	legBR: { x: -9, z: -10, curl: 0.6 },
	tail: { lift: -10 * DEG, side: 84 * DEG, curlUp: 0, curlSide: 140 * DEG },
	eyes: { open: 0 },
	shadow: { scale: 1.05 },
});

/** 睡觉：缓慢呼吸 + 偶尔抖耳，飘出 Zzz */
function sleepPose(e: number): CatPose {
	const t = clonePose(sleepBase);
	const breath = 0.5 - 0.5 * waveCos(e);
	t.root.squash = 1 + 0.035 * breath;
	t.chest.y += 1.3 * breath;
	t.pelvis.y += 1 * breath;
	t.head.y += 0.7 * (0.5 - 0.5 * waveCos(e - 0.08));
	t.tail.curlSide += 5 * DEG * breath;
	const twitch = bumpAt(e, 0.72, 0.03) + 0.6 * bumpAt(e, 0.79, 0.03);
	t.earL.splay += 14 * DEG * twitch;
	t.fx.zzz = 1;
	t.fx.phase = e;
	return t;
}

const sleepRest = sleepPose(0);

/** 趴下（lieDown）：从坐姿 → 趴下 → 熟睡 */
const lieDownClip = (() => {
	const awake = over(sitBase, { eyes: { open: 1 }, head: { pitch: 3 * DEG } });
	const settling = over(sitBase, {
		pelvis: { y: 11, z: -12 },
		chest: { y: 12, z: 6 },
		head: { y: 32, z: 16, pitch: 6 * DEG, yaw: 8 * DEG },
		legFL: { x: 8, z: 24 },
		legFR: { x: -8, z: 24 },
		legBL: { x: 13, z: -5 },
		legBR: { x: -12, z: -6 },
		tail: { side: 112 * DEG, curlSide: 0 },
		eyes: { open: 0.78 },
	});
	const dozing = over(sleepBase, {
		pelvis: { y: 13 },
		head: { y: 22, x: 5, z: 21, yaw: 36 * DEG, roll: 5 * DEG, pitch: 2 * DEG },
		chest: { y: 13 },
		legFL: { z: 19, curl: 0.6 },
		legFR: { z: 19, curl: 0.6 },
		tail: { curlSide: 100 * DEG },
		eyes: { open: 0.08 },
	});
	const asleep = over(sleepRest, {
		root: { squash: 0.95 },
		head: { y: 13.2 },
		fx: { zzz: 0 },
	});
	return sequence(
		[
			[0, idleRest],
			[0.26, awake],
			[0.36, over(awake, { head: { y: 61 } })],
			[0.58, settling],
			[0.78, dozing],
			[0.9, asleep],
			[1, sleepRest],
		],
		{ tail: 0.05, earL: 0.03, earR: 0.03, head: 0.02 },
	);
})();

/** 醒来（wake）：从熟睡 → 坐起 → 站起 → 待机 */
const wakeClip = (() => {
	const stir = over(sleepBase, {
		head: { y: 24, x: 8, yaw: 26 * DEG, roll: 4 * DEG, pitch: 0 },
		eyes: { open: 0.55 },
		fx: { zzz: 0 },
	});
	const sittingUp = over(idleRest, {
		pelvis: { y: 21, z: -14 },
		chest: { y: 19, z: 7 },
		head: { y: 40, z: 18, pitch: 4 * DEG },
		legFL: { z: 20 },
		legFR: { z: 20 },
		tail: { lift: 30 * DEG, side: 20 * DEG, curlSide: 30 * DEG },
		eyes: { open: 0.6 },
	});
	const stretched = over(idleRest, {
		pelvis: { y: 32, z: -18 },
		chest: { y: 13, z: 7 },
		head: { y: 27, z: 21, pitch: -8 * DEG },
		legFL: { x: 11, z: 38 },
		legFR: { x: -11, z: 38 },
		legBL: { x: 11, z: -18 },
		legBR: { x: -11, z: -18 },
		earL: { pitch: 13 * DEG, splay: 10 * DEG },
		earR: { pitch: 13 * DEG, splay: 10 * DEG },
		tail: { lift: 88 * DEG, curlUp: 55 * DEG },
		eyes: { open: 0 },
	});
	const stretchedMore = over(stretched, {
		pelvis: { y: 33.5, z: -19 },
		chest: { y: 11.5 },
		head: { y: 25, pitch: -14 * DEG },
		legFL: { z: 40 },
		legFR: { z: 40 },
		tail: { lift: 96 * DEG, curlUp: 40 * DEG },
	});
	const rising = over(idleRest, {
		pelvis: { y: 27 },
		chest: { y: 31, z: 15 },
		head: { y: 55, z: 24, pitch: -3 * DEG },
		eyes: { open: 0.35 },
	});
	return sequence(
		[
			[0, sleepRest],
			[0.13, stir],
			[0.2, over(stir, { head: { y: 24.6 } })],
			[0.34, sittingUp],
			[0.46, stretched],
			[0.6, stretchedMore],
			[0.74, rising],
			[0.9, over(idleRest, {})],
			[1, idleRest],
		],
		{ tail: 0.035, earL: 0.025, earR: 0.025 },
	);
})();

/** 醒来时一段横向甩头甩耳的余韵动作 */
function awakeFlourish(
	pose: CatPose,
	time: number,
	start: number,
	end: number,
	strength: number,
): void {
	if (time <= start || time >= end) return;
	const t = (time - start) / (end - start);
	const bump = Math.sin(Math.PI * t) ** 1.2;
	const wobble = wave(strength * t);
	const lag = wave(strength * t - 0.16);
	pose.head.roll += 15 * DEG * bump * wobble;
	pose.head.yaw += 13 * DEG * bump * wobble;
	pose.earL.splay += 20 * DEG * bump * (0.6 - lag);
	pose.earR.splay += 20 * DEG * bump * (0.6 + lag);
	pose.chest.roll += 4 * DEG * bump * wave(strength * t - 0.1);
	pose.tail.curlSide -= 14 * DEG * bump * wave(strength * t - 0.3);
	pose.eyes.open *=
		1 - 0.95 * smoothstep(0, 0.2, t) * (1 - smoothstep(0.8, 1, t));
}

const SWIPE_HIT = 0.4;
const PAW_REACH_X = 5;
const PAW_REACH_Z = 40;

/** 左右镜像：交换 L/R 部位并翻转朝向相关分量 */
function mirrorPose(pose: CatPose): CatPose {
	const t = clonePose(pose);
	for (const prefix of ["ear", "leg"]) {
		for (const key of Object.keys(pose)) {
			if (key.startsWith(prefix) && key.endsWith("L")) {
				const other = `${key.slice(0, -1)}R`;
				const left = pose[key as CatPosePart] as Record<string, number>;
				const right = pose[other as CatPosePart] as Record<string, number>;
				(t as unknown as Record<string, Record<string, number>>)[key] =
					Object.assign({}, right);
				(t as unknown as Record<string, Record<string, number>>)[other] =
					Object.assign({}, left);
			}
		}
	}
	for (const key of Object.keys(t)) {
		const part = (t as unknown as Record<string, Record<string, number>>)[key];
		for (const field of ["x", "yaw", "roll", "side", "curlSide", "lookX"]) {
			if (field in part) part[field] = -part[field] || 0;
		}
	}
	const impact = t.fx.impactL;
	t.fx.impactL = t.fx.impactR;
	t.fx.impactR = impact;
	return t;
}

/** 拍爪动作：举起前爪 → 命中 → 收回 */
function pawSwipe(base: CatPose, diagonal: boolean): (e: number) => CatPose {
	const raised = over(
		base,
		diagonal
			? {
					root: { yaw: 24 * DEG },
					pelvis: { x: 0, y: 21, z: -13 },
					chest: { x: -4, y: 36, z: 7, roll: 10 * DEG },
					head: {
						x: -9,
						y: 57,
						z: 14,
						yaw: 2 * DEG,
						pitch: 2 * DEG,
						roll: -16 * DEG,
					},
					legFL: { x: 38, y: 55, z: 10, curl: 0.1 },
				}
			: {
					root: { yaw: 0 },
					pelvis: { x: 0, y: 21, z: -15 },
					chest: { x: -4, y: 36, z: 2, roll: 10 * DEG },
					head: {
						x: -9,
						y: 57,
						z: 6,
						yaw: 4 * DEG,
						pitch: 2 * DEG,
						roll: -14 * DEG,
					},
					legFL: { x: 27, y: 47, z: 26, curl: 0.15 },
				},
	);
	mergePose(raised, {
		legFR: { z: 16 },
		earL: { pitch: 10 * DEG },
		earR: { pitch: 10 * DEG },
		tail: { side: -10 * DEG, curlSide: -24 * DEG },
	});
	const strike = over(base, {
		pelvis: { x: 0, y: 26.5, z: -12 },
		chest: { x: 2, y: 20.5, z: 18, roll: 7 * DEG },
		head: { x: 0, y: 39, z: 25, yaw: 6 * DEG, pitch: 14 * DEG, roll: 5 * DEG },
		legFL: { x: PAW_REACH_X, y: 0, z: PAW_REACH_Z, curl: 0 },
		legFR: { z: 16 },
		earL: { pitch: 24 * DEG, splay: 6 * DEG },
		earR: { pitch: 24 * DEG, splay: 6 * DEG },
		tail: { lift: 60 * DEG, side: 4 * DEG, curlSide: 4 * DEG },
	});
	const followThrough = over(strike, {
		chest: { y: 19.8 },
		head: { y: 38 },
		legFL: { z: PAW_REACH_Z + 0.6 },
	});
	const recover = over(base, {
		chest: { y: 28, z: 14.5 },
		head: { y: 50, z: 23.5, pitch: 4 * DEG },
		legFL: { x: 9, y: 7, z: 25, curl: 0.5 },
	});
	return sequence(
		[
			[0, base],
			[0.24, raised],
			[SWIPE_HIT, strike, "hit"],
			[0.55, followThrough],
			[0.76, recover],
			[1, base],
		],
		{ tail: 0.07, earL: 0.03, earR: 0.03 },
	);
}

const SWIPE_DEFAULT_TILT = -45 * DEG;

/** 一拍可选两个方向：直拍与斜拍，按 tilt 在两者之间插值 */
function makeSwipePair(base: CatPose): (e: number, tilt: number) => CatPose {
	const diagonal = pawSwipe(base, true);
	const straight = pawSwipe(base, false);
	return (e, tilt) => lerpPose(straight(e), diagonal(e), tilt);
}

const swipeLeftPair = makeSwipePair(idleRest);
const swipeRightPair = makeSwipePair(mirrorPose(idleRest));

/** 拍爪方向系数：按当前相位与左右侧算出 0~1 的斜拍权重 */
function pawTilt(time: number, side: number): number {
	return Math.max(
		smoothstep(0, 1, clamp01((0.6 - side * Math.sin(time)) / 1.2)),
		smoothstep(0, 1, clamp01((0.1 - Math.cos(time)) / 0.7)),
	);
}

/** 单爪拍击：取左/右拍击对，按指针朝向转腿，加冲击特效，右侧整体镜像 */
function singlePawPose(time: number, tilt: number, side: number): CatPose {
	const pose = (side > 0 ? swipeLeftPair : swipeRightPair)(time, tilt);
	const yaw = pose.root.yaw;
	const cosYaw = Math.cos(yaw);
	const sinYaw = Math.sin(yaw);
	for (const key of ["legFR", "legBL", "legBR"] as const) {
		const leg = pose[key];
		const lx = leg.x;
		const lz = leg.z;
		leg.x = lx * cosYaw - lz * sinYaw;
		leg.z = lz * cosYaw + lx * sinYaw;
	}
	pose.fx.impactL =
		time < SWIPE_HIT ? 0 : clamp01(1 - (time - SWIPE_HIT) / 0.36) ** 1.4;
	if (time >= SWIPE_HIT) {
		pose.fx.phase = time < 1 ? clamp01((time - SWIPE_HIT) / 0.36) : 0;
	}
	return side > 0 ? pose : mirrorPose(pose);
}

function pawLeftPose(time: number, defaultTilt = SWIPE_DEFAULT_TILT): CatPose {
	return singlePawPose(time, pawTilt(defaultTilt, 1), 1);
}

function pawRightPose(time: number, defaultTilt = SWIPE_DEFAULT_TILT): CatPose {
	return singlePawPose(time, pawTilt(defaultTilt, -1), -1);
}

/** 双爪同时拍击 */
const pawBothClip = (() => {
	const frontPaw = (
		patch: CatPosePatch,
		frontLeg: NonNullable<CatPosePatch["legFL"]>,
	): CatPose => {
		return over(idleRest, {
			...patch,
			legFL: frontLeg,
			legFR: { ...frontLeg, x: -(frontLeg.x ?? 0) },
		});
	};
	const crouch = frontPaw(
		{
			pelvis: { y: 22, z: -15 },
			chest: { y: 25, z: 9 },
			head: { x: 0, y: 46, z: 19, pitch: 6 * DEG },
			earL: { pitch: 8 * DEG },
			earR: { pitch: 8 * DEG },
		},
		{ x: 11, y: 4, z: 19, curl: 0.5 },
	);
	const leap = frontPaw(
		{
			pelvis: { x: 0, y: 21, z: -13 },
			chest: { x: 0, y: 43, z: 0 },
			head: { x: 0, y: 65, z: 6, yaw: 0, pitch: -4 * DEG, roll: 0 },
			earL: { pitch: 10 * DEG, splay: 8 * DEG },
			earR: { pitch: 10 * DEG, splay: 8 * DEG },
			tail: { lift: 25 * DEG, curlUp: 50 * DEG, side: 0, curlSide: 0 },
			eyes: { open: 1.12 },
		},
		{ x: 39, y: 58, z: 9, curl: 0.1 },
	);
	const slam = frontPaw(
		{
			pelvis: { x: 0, y: 28, z: -11 },
			chest: { x: 0, y: 19.5, z: 18 },
			head: { x: 0, y: 37, z: 26, yaw: 0, pitch: 16 * DEG, roll: 0 },
			earL: { pitch: 28 * DEG, splay: 10 * DEG },
			earR: { pitch: 28 * DEG, splay: 10 * DEG },
			tail: { lift: 72 * DEG, side: 0, curlSide: 0 },
		},
		{ x: 7.5, y: 0, z: PAW_REACH_Z, curl: 0 },
	);
	const settle = over(slam, { chest: { y: 18.6 }, head: { y: 35.5 } });
	const recover = frontPaw(
		{
			chest: { y: 28, z: 14.5 },
			head: { x: 0, y: 50, z: 23.5, pitch: 4 * DEG },
		},
		{ x: 9.5, y: 6, z: 25, curl: 0.5 },
	);
	return sequence(
		[
			[0, idleRest],
			[0.07, crouch],
			[0.27, leap],
			[SWIPE_HIT, slam, "hit"],
			[0.56, settle],
			[0.78, recover],
			[1, idleRest],
		],
		{ tail: 0.07, earL: 0.03, earR: 0.03 },
	);
})();

/**
 * 高速旋转：四条腿跟着身体甩出去。
 * phase=旋转相位，speed=腿摆动角速度（弧度），lag=支撑相占比，
 * radius=抬腿半径，strength=强度，legPhase 为各腿的相位偏移。
 */
function spinLegs(
	pose: CatPose,
	phase: number,
	speed: number,
	lag: number,
	radius: number,
	strength: number,
	legPhase: Record<string, number>,
): void {
	for (const key of Object.keys(legPhase)) {
		const offset = frac(phase / speed - legPhase[key]);
		const leg = (pose as unknown as Record<string, Record<string, number>>)[
			key
		];
		let angle: number;
		let lift = 0;
		let curl = 0;
		if (offset < lag) {
			angle = speed * (lag / 2 - offset);
		} else {
			const k = (offset - lag) / (1 - lag);
			angle = speed * lag * (smoothstep(0, 1, k) - 0.5);
			lift = Math.sin(Math.PI * k);
			curl = lift * lift;
		}
		angle *= strength;
		const px = leg.x;
		const pz = leg.z;
		leg.x = px * Math.cos(angle) + pz * Math.sin(angle);
		leg.z = pz * Math.cos(angle) - px * Math.sin(angle);
		leg.y = leg.y + radius * strength * lift;
		leg.curl = Math.max(leg.curl, 0.9 * strength * curl);
	}
}

const SPIN_LEG_PHASE: Record<string, number> = {
	legFL: 0,
	legBR: 0.04,
	legFR: 0.5,
	legBL: 0.54,
};
const spinPoseClip = (() => {
	const windUp = over(idleRest, {
		chest: { y: 27 },
		head: { y: 49, pitch: 6 * DEG },
		pelvis: { y: 26 },
		tail: { lift: 60 * DEG },
	});
	const swing = over(idleRest, {
		chest: { y: 32, z: 14 },
		pelvis: { y: 29.5 },
		head: { y: 57, z: 22, pitch: -7 * DEG },
		tail: { lift: 90 * DEG, curlUp: 6 * DEG },
	});
	return sequence(
		[
			[0, idleRest],
			[0.07, windUp],
			[0.17, swing],
			[0.84, swing],
			[0.93, over(idleRest, { chest: { y: 28.5 }, head: { y: 51 } })],
			[1, idleRest],
		],
		{ tail: 0.03, earL: 0.02, earR: 0.02 },
	);
})();

const SPIN_START = 0.05;
const SPIN_END = 0.4;
const SPIN_TURNS = 3;
/** 旋转角速度曲线：起转缓入、结束缓出，积分归一化到 SPIN_TURNS 圈 */
const spinAngle = (() => {
	const steps = 200;
	const profile = (x: number): number =>
		Math.min(1, x / 0.14) * (1 - x) ** 0.75;
	const table: number[] = [0];
	for (let i = 0; i < steps; i++) {
		table.push(table[i] + profile((i + 0.5) / steps));
	}
	return (e: number): number => {
		const pos = clamp01((e - SPIN_START) / (SPIN_END - SPIN_START)) * steps;
		const index = Math.min(steps - 1, Math.floor(pos));
		return (
			(SPIN_TURNS * TAU * mixNum(table[index], table[index + 1], pos - index)) /
			table[steps]
		);
	};
})();

/** 转圈后摔倒的整套姿势 */
const spinFallBase = (() => {
	const legsSpread: CatPosePatch = {
		legFL: { x: 14, z: 19 },
		legFR: { x: -14, z: 19 },
		legBL: { x: 14, z: -19 },
		legBR: { x: -14, z: -19 },
	};
	const lean = over(idleRest, {
		root: { yaw: -26 * DEG },
		chest: { y: 22 },
		pelvis: { y: 21 },
		head: { y: 42, yaw: -14 * DEG },
		tail: { side: 20 * DEG, curlSide: 40 * DEG },
		earL: { pitch: 8 * DEG },
		earR: { pitch: 8 * DEG },
	});
	const dizzy = over(over(idleRest, legsSpread), {
		chest: { y: 26 },
		pelvis: { y: 24 },
		head: { y: 48, pitch: -2 * DEG },
		earL: { pitch: 8 * DEG, splay: 14 * DEG },
		earR: { pitch: 8 * DEG, splay: 14 * DEG },
		tail: {
			lift: 30 * DEG,
			curlUp: 10 * DEG,
			side: -25 * DEG,
			curlSide: -95 * DEG,
		},
		eyes: { dizzy: 0.7 },
	});
	const teeterLeft = over(over(idleRest, legsSpread), {
		root: { roll: -10 * DEG },
		chest: { x: 6, y: 24 },
		pelvis: { x: 3, y: 22 },
		head: { x: 12, y: 44, roll: -18 * DEG, pitch: 4 * DEG },
		tail: { lift: 45 * DEG, side: 25 * DEG, curlSide: 60 * DEG },
		eyes: { dizzy: 1 },
		legFR: { y: 9, x: -14, z: 21, curl: 0.3 },
		legBR: { y: 4 },
	});
	const teeterRight = over(over(idleRest, legsSpread), {
		root: { roll: 13 * DEG, yaw: -10 * DEG },
		chest: { x: -6, y: 25 },
		pelvis: { x: -4, y: 22 },
		head: { x: -14, y: 45, roll: 20 * DEG, pitch: -6 * DEG },
		tail: { lift: 60 * DEG, side: -20 * DEG, curlSide: -50 * DEG },
		eyes: { dizzy: 1 },
		legFL: { y: 17, x: 18, z: 22, curl: 0.2 },
		legBL: { y: 9, x: 17 },
	});
	const rollOver = over(idleRest, {
		root: { roll: 90 * DEG, yaw: -30 * DEG, x: 24, z: 6, y: 7 },
		chest: { y: 25, z: 11 },
		pelvis: { y: 25 },
		head: { x: -2, y: 38, z: 27, yaw: 8 * DEG, pitch: 40 * DEG },
		legFL: { x: 12, y: -6, z: 18 },
		legFR: { x: -6, y: -8, z: 23 },
		legBL: { x: 12, y: -6, z: -18 },
		legBR: { x: -6, y: -8, z: -23 },
		tail: { lift: 25 * DEG, side: -10 * DEG, curlUp: 25 * DEG, curlSide: 0 },
		eyes: { dizzy: 1 },
	});
	const onBack = over(rollOver, {
		root: { roll: 150 * DEG, yaw: -35 * DEG, x: 12, z: 9, y: 9 },
		head: { y: 34, yaw: -25 * DEG, pitch: 62 * DEG },
		legFL: { x: 24, y: -13, z: 13 },
		legFR: { x: -24, y: -9, z: 12 },
		legBL: { x: 26, y: -8, z: -22 },
		legBR: { x: -18, y: -13, z: -22 },
		tail: { side: 0, curlUp: -20 * DEG, curlSide: -55 * DEG },
	});
	const curled = over(onBack, {
		root: { roll: 162 * DEG, y: 13 },
		head: { pitch: 50 * DEG },
		legFL: { x: 28, y: -14, z: 18 },
		legBL: { x: 30, y: -8, z: -28 },
		legFR: { x: -23, y: -10 },
		legBR: { x: -21, y: -14 },
		tail: { curlUp: 20 * DEG },
	});
	const gettingUp = over(idleRest, {
		root: { roll: 34 * DEG, yaw: -14 * DEG, x: 8, y: 3 },
		chest: { y: 18 },
		pelvis: { y: 17 },
		head: { x: 5, y: 37, z: 21, pitch: 14 * DEG, roll: -16 * DEG },
		eyes: { dizzy: 0.5 },
		legFL: { x: 15, z: 20 },
		legFR: { x: -6, z: 17 },
		legBL: { x: 14 },
		legBR: { x: -7 },
	});
	const settled = over(over(idleRest, legsSpread), {
		chest: { y: 25 },
		pelvis: { y: 23.5 },
		head: { y: 46, pitch: 5 * DEG },
	});
	return sequence(
		[
			[0, idleRest],
			[0.05, lean],
			[0.13, dizzy],
			[0.34, dizzy],
			[0.43, teeterLeft],
			[0.51, teeterRight],
			[0.57, rollOver, "hit"],
			[0.61, curled],
			[0.65, onBack],
			[0.82, onBack],
			[0.885, gettingUp],
			[0.925, settled],
			[1, idleRest],
		],
		{ tail: 0.02, earL: 0.012, earR: 0.012 },
	);
})();

/** 伸懒腰：前爪撑地、胸口放低、肚子越来越高，可选每根腿抬高量 */
function stretchPose(e: number, lift: number): CatPose {
	const raise = clamp01(lift / 34);
	const breath = 0.5 - 0.5 * waveCos(2 * e);
	const settle = 0.5 - 0.5 * waveCos(e);
	const pose = over(idleRest, {
		pelvis: { x: 0, y: 32 - 2 * raise, z: -20 - 1.5 * settle },
		chest: { x: 0, y: 15.5 + 8 * raise + 0.6 * breath, z: 11 - settle },
		head: {
			x: 0,
			y: 32 + 27 * raise + 0.8 * breath,
			z: 21 - 9 * raise - settle,
			yaw: 0,
			roll: 3 * DEG * wave(e),
			pitch: (4 - 2 * raise) * DEG,
		},
		earL: { pitch: 14 * DEG, splay: 8 * DEG },
		earR: { pitch: 14 * DEG, splay: 8 * DEG },
		tail: {
			lift: 74 * DEG,
			curlUp: 34 * DEG,
			side: 12 * DEG * wave(e),
			curlSide: 34 * DEG * wave(e - 0.14),
		},
	});
	for (const side of [1, -1]) {
		const front = side > 0 ? pose.legFL : pose.legFR;
		const back = side > 0 ? pose.legBL : pose.legBR;
		front.x = side * (6.5 - raise);
		front.y = lift;
		front.z = PAW_REACH_Z;
		front.curl = 0;
		back.z = -22;
	}
	pose.eyes.open = 1 - bumpAt(e, 0.5, 0.05);
	return pose;
}

function stretchClipPose(e: number): CatPose {
	return stretchPose(e, 0);
}

/** 喵叫的姿势增量（昂头张嘴、耳朵前倾、尾巴上翘） */
const MEOW_OFFSETS: CatPosePatch = {
	pelvis: { y: -1.5 },
	chest: { y: 3, z: 1.5 },
	head: { y: 6, z: 3, pitch: -19 * DEG },
	earL: { pitch: 20 * DEG, splay: 16 * DEG },
	earR: { pitch: 20 * DEG, splay: 16 * DEG },
	tail: { lift: 16 * DEG, curlUp: -22 * DEG },
};
const MEOW_ENVELOPE = { up: 0.17, down: 0.72, end: 0.95 };
/** 喵叫包络：快速张嘴、保持、收尾，并带一点回弹 */
function meowEnvelope(e: number): number {
	return (
		smoothstep(0.03, MEOW_ENVELOPE.up, e) *
			(1 - smoothstep(MEOW_ENVELOPE.down, MEOW_ENVELOPE.end, e)) -
		0.16 * bumpAt(e, 0.03, 0.05)
	);
}
/** 叠加喵叫：强度 strength、响度 loud、当前时间戳（秒）用于口型抖动 */
function screamPose(
	pose: CatPose,
	strength: number,
	loud: number,
	time: number,
): CatPose {
	const base = strength * (0.6 + 0.4 * loud);
	const envelope = clamp01(strength);
	const shake = Math.max(0, strength) * loud;
	for (const part of Object.keys(MEOW_OFFSETS) as CatPosePart[]) {
		const offsets = MEOW_OFFSETS[part] as Record<string, number>;
		const target = (pose as unknown as Record<string, Record<string, number>>)[
			part
		];
		for (const field of Object.keys(offsets))
			target[field] += offsets[field] * base;
	}
	pose.mouth.open = Math.max(
		pose.mouth.open,
		envelope * (0.62 + 0.38 * loud) * (1 + 0.07 * Math.sin(41 * time)),
	);
	pose.head.x += 0.5 * shake * Math.sin(67 * time);
	pose.head.roll += 1.6 * DEG * shake * Math.sin(53 * time);
	pose.eyes.happy = Math.max(pose.eyes.happy, smoothstep(0.3, 0.7, strength));
	pose.fx.meow = Math.max(pose.fx.meow, envelope);
	pose.fx.loud = loud;
	pose.fx.boil = Math.floor(7 * time) % 3;
	return pose;
}

/** 打滚基础姿势：四脚朝天、尾巴卷到地上 */
const rollBase = makePose({
	root: { pivotY: 22 },
	pelvis: { y: 18, z: -10 },
	chest: { y: 26, z: 0 },
	head: { y: 21, z: 14, pitch: 32 * DEG },
	legFL: { x: 7, y: 3, z: 6, curl: 1 },
	legFR: { x: -7, y: 3, z: 6, curl: 1 },
	legBL: { x: 9, y: 2, z: -2, curl: 1 },
	legBR: { x: -9, y: 2, z: -2, curl: 1 },
	tail: { lift: -115 * DEG, curlUp: -120 * DEG, ground: 0 },
});

function walkPose(e: number): CatPose {
	const pose = walkBase();
	for (const key of Object.keys(WALK_LEG_PHASE)) {
		const step = legCycle(
			e - WALK_LEG_PHASE[key],
			WALK_STRIDE,
			WALK_DUTY,
			key[3] === "F" ? 10.5 : 9,
		);
		const side = key[4] === "L" ? 1 : -1;
		const leg = (pose as unknown as Record<string, Record<string, number>>)[
			key
		];
		leg.z = leg.z + step.z;
		leg.y = step.y;
		leg.curl = 0.8 * step.curl;
		leg.x = side * (8.6 - 1.4 * step.swing);
	}
	pose.pelvis.y = 27.4 + 1.3 * waveCos(2 * e - 0.62);
	pose.chest.y = 29 + 1.3 * waveCos(2 * e - 0.62 - 0.5);
	pose.pelvis.x = 1.6 * waveCos(e - 0.31);
	pose.chest.x = 1.4 * waveCos(e - 0.56);
	pose.pelvis.roll = 6 * DEG * waveCos(e - 0.31);
	pose.chest.roll = 5 * DEG * waveCos(e - 0.56);
	pose.head.y = 52 + 1.2 * waveCos(2 * e - 1.28);
	pose.head.z = 24.5 + 0.8 * waveCos(2 * e - 0.3);
	pose.head.x = 1 * waveCos(e - 0.62);
	pose.head.pitch = 3 * DEG + 2.2 * DEG * waveCos(2 * e - 0.2);
	pose.head.roll = -2 * DEG * waveCos(e - 0.6);
	pose.earL.pitch = pose.earR.pitch = 5 * DEG + 3 * DEG * waveCos(2 * e - 0.45);
	Object.assign(pose.tail, {
		lift: 48 * DEG + 4 * DEG * waveCos(2 * e - 0.8),
		curlUp: 62 * DEG + 9 * DEG * waveCos(2 * e - 1.05),
		side: 12 * DEG * waveCos(e - 0.45),
		curlSide: 30 * DEG * waveCos(e - 0.68),
	});
	return pose;
}

function runPose(e: number): CatPose {
	const pose = walkBase();
	const stretch = waveCos(e - 0.36);
	const bounce = 0.5 + 0.5 * waveCos(2 * e - 0.74);
	for (const key of Object.keys(RUN_LEG_PHASE)) {
		const front = key[3] === "F";
		const side = key[4] === "L" ? 1 : -1;
		const step = legCycle(
			e - RUN_LEG_PHASE[key],
			RUN_STRIDE,
			RUN_DUTY,
			front ? 13 : 12,
		);
		const leg = (pose as unknown as Record<string, Record<string, number>>)[
			key
		];
		leg.z = (front ? 22 : -16) + step.z;
		leg.y = step.y;
		leg.curl = 0.9 * step.curl;
		leg.x = side * (front ? 7.5 : 9);
	}
	pose.pelvis.y = 26 + 4 * bounce + 4.5 * waveCos(e - 0.86);
	pose.chest.y = 27 + 4 * bounce + 4 * waveCos(e - 0.3);
	pose.pelvis.z = -16 - 4.5 * stretch;
	pose.chest.z = 14 + 5 * stretch;
	pose.head.y = 47 + 4 * bounce + 2.6 * waveCos(e - 0.36);
	pose.head.z = 27 + 5 * stretch;
	pose.head.pitch = 7 * DEG - 6 * DEG * waveCos(e - 0.42);
	pose.earL.pitch = pose.earR.pitch = 18 * DEG + 7 * DEG * waveCos(e - 0.62);
	pose.earL.splay = pose.earR.splay = 6 * DEG;
	Object.assign(pose.tail, {
		lift: 20 * DEG + 13 * DEG * waveCos(e - 0.16),
		curlUp: 12 * DEG + 28 * DEG * waveCos(e - 0.42),
		side: 5 * DEG * wave(e),
		curlSide: 10 * DEG * wave(e - 0.15),
		wave: 0.1,
		phase: -TAU * e,
	});
	pose.shadow.scale = 1 - 0.1 * bounce;
	pose.shadow.alpha = 1 - 0.15 * bounce;
	return pose;
}

function sitPose(e: number): CatPose {
	const t = clonePose(sitBase);
	const breath = 0.5 - 0.5 * waveCos(2 * e);
	t.chest.y += 0.9 * breath;
	t.head.y += 1.3 * (0.5 - 0.5 * waveCos(2 * e - 0.08));
	t.head.x += 0.5 * wave(e);
	t.head.roll += 3 * DEG * wave(e);
	t.tail.curlSide += 16 * DEG * wave(e - 0.1);
	t.tail.side += 4 * DEG * wave(e);
	t.tail.curlUp += 14 * DEG * bumpAt(e, 0.55, 0.13);
	t.eyes.open = 1 - bumpAt(e, 0.4, 0.035);
	const twitch = bumpAt(e, 0.7, 0.025);
	t.earR.splay += 22 * DEG * twitch;
	t.earR.pitch += 12 * DEG * twitch;
	return t;
}

function loadingPose(e: number): CatPose {
	const t = clonePose(sitBase);
	const breath = 0.5 - 0.5 * waveCos(2 * e);
	t.chest.y += 0.8 * breath;
	t.head.y += 1.3 * (0.5 - 0.5 * waveCos(2 * e - 0.08));
	const lookLeft = windowAt(e, 0.12, 0.46, 0.09);
	const lookRight = windowAt(e, 0.58, 0.92, 0.09);
	t.head.roll += 9 * DEG * lookLeft - 8 * DEG * lookRight;
	t.head.x += 1.6 * lookLeft - 1.4 * lookRight;
	t.earL.splay += 5 * DEG * lookLeft;
	t.earR.splay += 5 * DEG * lookRight;
	t.eyes.lookX = 0;
	t.eyes.open = 1 - bumpAt(e, 0.53, 0.03);
	t.tail.curlSide += 16 * DEG * wave(e - 0.1);
	t.tail.side += 4 * DEG * wave(e);
	t.spinner.alpha = 1;
	t.spinner.phase = frac(0.75 + 4 * e);
	return t;
}

function lieDownPose(e: number): CatPose {
	const t = lieDownClip(e);
	t.eyes.open *= 1 - bumpAt(e, 0.33, 0.045);
	t.legBL.y += 3.5 * bumpAt(e, 0.12, 0.07);
	t.legBR.y += 3.5 * bumpAt(e, 0.19, 0.07);
	t.legFL.y += 3 * bumpAt(e, 0.43, 0.05);
	t.legFR.y += 3 * bumpAt(e, 0.5, 0.05);
	t.fx.zzz = smoothstep(0.92, 1, e);
	t.fx.phase = 0;
	return t;
}

function wakePose(e: number): CatPose {
	const t = wakeClip(e);
	t.fx.zzz = 1 - smoothstep(0, 0.09, e);
	t.fx.phase = 0;
	t.legFL.y +=
		4 * bumpAt(e, 0.27, 0.05) +
		3 * bumpAt(e, 0.4, 0.05) +
		5 * bumpAt(e, 0.66, 0.05);
	t.legFR.y +=
		4 * bumpAt(e, 0.31, 0.05) +
		3 * bumpAt(e, 0.43, 0.05) +
		5 * bumpAt(e, 0.7, 0.05);
	const waveTail = windowAt(e, 0.44, 0.62, 0.05) * Math.sin(230 * e);
	t.tail.curlSide += 8 * DEG * waveTail;
	awakeFlourish(t, e, 0.76, 0.93, 3.5);
	t.eyes.open *= 1 - bumpAt(e, 0.17, 0.03);
	return t;
}

function pawBothPose(e: number, tilt = SWIPE_DEFAULT_TILT): CatPose {
	const pose = pawBothClip(e);
	const yaw =
		-38 *
		DEG *
		Math.sin(tilt) *
		smoothstep(0.04, 0.24, e) *
		(1 - smoothstep(0.28, SWIPE_HIT, e));
	pose.root.yaw += yaw;
	for (const key of ["legBL", "legBR"] as const) {
		const leg = pose[key];
		const lx = leg.x;
		const lz = leg.z;
		leg.x = lx * Math.cos(yaw) - lz * Math.sin(yaw);
		leg.z = lz * Math.cos(yaw) + lx * Math.sin(yaw);
	}
	const impact = e < SWIPE_HIT ? 0 : clamp01(1 - (e - SWIPE_HIT) / 0.36) ** 1.4;
	pose.fx.impactL = impact;
	pose.fx.impactR = impact;
	if (e >= SWIPE_HIT) {
		pose.fx.phase = e < 1 ? clamp01((e - SWIPE_HIT) / 0.36) : 0;
	}
	return pose;
}

function spinFallPose(e: number): CatPose {
	const t = spinFallBase(e);
	// 先绕 root 把躯干转回局部坐标系，方便接下来整体偏航
	const rootX = t.root.x;
	const rootZ = t.root.z;
	const cosR = Math.cos(t.root.roll);
	const sinR = Math.sin(t.root.roll);
	t.root.x = 0;
	t.root.z = 0;
	for (const key of [
		"pelvis",
		"chest",
		"head",
		"legFL",
		"legFR",
		"legBL",
		"legBR",
	] as const) {
		const part = t[key];
		part.x += rootX * cosR;
		part.y -= rootX * sinR;
		part.z += rootZ;
	}
	const progress = clamp01((e - SPIN_START) / (SPIN_END - SPIN_START));
	const angle = spinAngle(e);
	const whirl = windowAt(e, 0.07, 0.43, 0.05);
	t.root.yaw += angle;
	spinLegs(t, angle, 0.42 * TAU, 0.5, 12, whirl, SPIN_LEG_PHASE);
	t.root.x += 3.5 * whirl * wave(angle / TAU);
	t.root.z += 3.5 * whirl * waveCos(angle / TAU);
	t.root.roll += 6 * DEG * whirl * wave(3 * progress);
	t.head.roll += 9 * DEG * whirl * wave(3 * progress - 0.12);
	const hop = windowAt(e, 0.64, 0.85, 0.05);
	const hopPhase = (e - 0.64) / 0.115;
	t.legFL.z += 3.5 * hop * wave(hopPhase);
	t.legBL.z += 3 * hop * wave(hopPhase - 0.3);
	t.legFR.z += 2 * hop * wave(hopPhase - 0.5);
	t.legBR.y += 2 * hop * wave(hopPhase - 0.2);
	t.head.roll += 7 * DEG * hop * wave(0.5 * hopPhase);
	t.tail.curlUp += 40 * DEG * bumpAt(e, 0.745, 0.05);
	t.eyes.dizzy = smoothstep(0.12, 0.2, e) * (1 - smoothstep(0.885, 0.9, e));
	awakeFlourish(t, e, 0.885, 0.985, 3);
	t.eyes.phase = e < 0.92 ? 3 * e * TAU : 0;
	t.fx.stars = smoothstep(0.52, 0.6, e) * (1 - smoothstep(0.85, 0.9, e));
	t.fx.phase = e < 0.95 ? frac(3 * e) : 0;
	return t;
}

function purr360Pose(e: number): CatPose {
	const t = spinPoseClip(e);
	const purrEnv = windowAt(e, 0.07, 0.95, 0.1);
	const turn = clamp01((e - 0.09) / 0.8);
	const feather = 0.16;
	const eased =
		(TAU *
			(turn < feather
				? (turn * turn) / (2 * feather)
				: turn > 1 - feather
					? 1 - feather - ((1 - turn) * (1 - turn)) / (2 * feather)
					: turn - feather / 2)) /
		(1 - feather);
	t.root.yaw = e >= 0.89 ? TAU : eased;
	const y = (t.root.yaw / TAU) * 6;
	spinLegs(
		t,
		t.root.yaw,
		TAU / 6,
		0.56,
		12,
		windowAt(e, 0.08, 0.92, 0.07),
		SPIN_LEG_PHASE,
	);
	const breath = 0.5 - 0.5 * waveCos(2 * y - 0.05);
	t.chest.y += 1.9 * purrEnv * breath;
	t.pelvis.y += 1.6 * purrEnv * (0.5 - 0.5 * waveCos(2 * y - 0.12));
	t.head.y += 2 * purrEnv * (0.5 - 0.5 * waveCos(2 * y - 0.16));
	t.head.roll += 7 * DEG * purrEnv * wave(y - 0.1);
	t.head.yaw += 14 * DEG * purrEnv;
	t.chest.roll += 4 * DEG * purrEnv * wave(y);
	t.pelvis.roll -= 4 * DEG * purrEnv * wave(y);
	t.tail.wave += 0.1 * purrEnv;
	t.tail.phase = 9 * -TAU * e;
	t.tail.curlSide +=
		9 * DEG * purrEnv * Math.sin(17 * TAU * e) -
		10 * DEG * purrEnv * windowAt(e, 0.1, 0.9, 0.15);
	t.eyes.happy = smoothstep(0.09, 0.14, e) * (1 - smoothstep(0.9, 0.95, e));
	t.fx.purr = purrEnv;
	t.fx.hearts = windowAt(e, 0.16, 0.97, 0.1);
	t.fx.phase = e < 1 ? frac(2 * e) : 0;
	return t;
}

function rollPose(e: number): CatPose {
	const t = clonePose(rollBase);
	const pitch = TAU * e;
	t.root.pitch = pitch;
	const raise = (0.5 + 0.5 * Math.cos(pitch - 130 * DEG)) ** 1.5;
	t.earL.pitch = t.earR.pitch = (10 + 85 * raise) * DEG;
	t.root.y = 2 * raise;
	t.shadow.scale = 1 - 0.06 * raise;
	return t;
}

const clipsObject = {
	idle: { label: "Idle", duration: 4, loop: true, frames: 32, pose: idlePose },
	walk: {
		label: "Walk",
		duration: 0.72,
		loop: true,
		frames: 16,
		pose: walkPose,
		strideLength: WALK_STRIDE,
	},
	run: {
		label: "Run",
		duration: 0.44,
		loop: true,
		frames: 12,
		pose: runPose,
		strideLength: RUN_STRIDE,
	},
	sit: { label: "Sit", duration: 4, loop: true, frames: 32, pose: sitPose },
	loading: {
		label: "Loading",
		duration: 3.2,
		loop: true,
		frames: 32,
		pose: loadingPose,
	},
	lieDown: {
		label: "Lie down",
		duration: 2.1,
		loop: false,
		frames: 32,
		pose: lieDownPose,
		next: "sleep",
	},
	sleep: {
		label: "Sleep",
		duration: 3.6,
		loop: true,
		frames: 32,
		pose: sleepPose,
	},
	wake: {
		label: "Wake up",
		duration: 2.8,
		loop: false,
		frames: 42,
		pose: wakePose,
		next: "idle",
	},
	pawLeft: {
		label: "Left paw",
		duration: 0.42,
		loop: false,
		frames: 16,
		pose: pawLeftPose,
		next: "idle",
		hit: SWIPE_HIT,
		reach: { x: PAW_REACH_X, z: PAW_REACH_Z },
	},
	pawRight: {
		label: "Right paw",
		duration: 0.42,
		loop: false,
		frames: 16,
		pose: pawRightPose,
		next: "idle",
		hit: SWIPE_HIT,
		reach: { x: -PAW_REACH_X, z: PAW_REACH_Z },
	},
	pawBoth: {
		label: "Both paws",
		duration: 0.52,
		loop: false,
		frames: 20,
		pose: pawBothPose,
		next: "idle",
		hit: SWIPE_HIT,
		reach: { x: 0, z: PAW_REACH_Z },
	},
	spinFall: {
		label: "Spin and fall",
		duration: 3.6,
		loop: false,
		frames: 48,
		pose: spinFallPose,
		next: "idle",
	},
	purr360: {
		label: "Purr and turn",
		duration: 2.6,
		loop: false,
		frames: 40,
		pose: purr360Pose,
		next: "idle",
	},
	stretch: {
		label: "Stretch",
		duration: 2.8,
		loop: true,
		frames: 24,
		pose: stretchClipPose,
	},
	meow: {
		label: "Meow",
		duration: 1.1,
		loop: false,
		frames: 28,
		pose: (e: number): CatPose => {
			const pose = idlePose(0);
			return screamPose(pose, meowEnvelope(e), 1, 1.1 * e);
		},
		next: "idle",
	},
	roll: {
		label: "Roll",
		duration: 0.64,
		loop: true,
		frames: 24,
		pose: rollPose,
	},
} as const;

export const clips = clipsObject;
export const strideLength = { walk: WALK_STRIDE, run: RUN_STRIDE };
export const names = Object.keys(clipsObject);
/** 喵叫包络（导出给控制器按时间查询） */
export const MEOW = MEOW_ENVELOPE;
export const meowAt = meowEnvelope;
export const scream = screamPose;
export const stretchAt = stretchPose;
