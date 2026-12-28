/**
 * 黑猫的姿势数据（Pose）：骨架各个可动关节的偏移、转角与表情/特效强度。
 * 所有字段都是数值，动画片段（clips.ts）与控制器（controller.ts）通过 merge / lerp 组合姿势。
 */
import { DEG, wrapAngle } from "./math";

export type RootPose = {
	x: number;
	y: number;
	z: number;
	yaw: number;
	pitch: number;
	roll: number;
	pivotY: number;
	squash: number;
};

export type PelvisPose = { x: number; y: number; z: number; roll: number };
export type ChestPose = { x: number; y: number; z: number; roll: number };
export type HeadPose = {
	x: number;
	y: number;
	z: number;
	yaw: number;
	pitch: number;
	roll: number;
};
export type EarPose = { pitch: number; splay: number };
export type LegPose = { x: number; y: number; z: number; curl: number };
export type TailPose = {
	lift: number;
	side: number;
	curlUp: number;
	curlSide: number;
	wave: number;
	phase: number;
	ground: number;
};
export type EyesPose = {
	open: number;
	lookX: number;
	lookY: number;
	happy: number;
	dizzy: number;
	phase: number;
};
export type MouthPose = { open: number };
export type SpinnerPose = { alpha: number; phase: number };
export type ShadowPose = { alpha: number; scale: number };
export type FxPose = {
	zzz: number;
	hearts: number;
	stars: number;
	impactL: number;
	impactR: number;
	purr: number;
	meow: number;
	loud: number;
	boil: number;
	phase: number;
};

export interface CatPose {
	[part: string]: Record<string, number>;
	root: RootPose;
	pelvis: PelvisPose;
	chest: ChestPose;
	head: HeadPose;
	earL: EarPose;
	earR: EarPose;
	legFL: LegPose;
	legFR: LegPose;
	legBL: LegPose;
	legBR: LegPose;
	tail: TailPose;
	eyes: EyesPose;
	mouth: MouthPose;
	spinner: SpinnerPose;
	shadow: ShadowPose;
	fx: FxPose;
}

export type CatPosePart =
	| "root"
	| "pelvis"
	| "chest"
	| "head"
	| "earL"
	| "earR"
	| "legFL"
	| "legFR"
	| "legBL"
	| "legBR"
	| "tail"
	| "eyes"
	| "mouth"
	| "spinner"
	| "shadow"
	| "fx";

/** 局部补丁：只写出要覆盖的关节与字段 */
export type CatPosePatch = {
	[K in CatPosePart]?: Partial<CatPose[K]>;
};

/** 需要按最短弧插值的角度字段 */
const WRAPPED_FIELDS = new Set([
	"root.yaw",
	"root.roll",
	"root.pitch",
	"head.yaw",
	"tail.phase",
]);

/** 默认站姿（rest pose） */
export function restPose(): CatPose {
	return {
		root: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, pivotY: 0, squash: 1 },
		pelvis: { x: 0, y: 25, z: -15, roll: 0 },
		chest: { x: 0, y: 27, z: 13, roll: 0 },
		head: { x: 0, y: 50, z: 22, yaw: 0, pitch: 0, roll: 0 },
		earL: { pitch: 0, splay: 0 },
		earR: { pitch: 0, splay: 0 },
		legFL: { x: 10, y: 0, z: 17, curl: 0 },
		legFR: { x: -10, y: 0, z: 17, curl: 0 },
		legBL: { x: 10, y: 0, z: -17, curl: 0 },
		legBR: { x: -10, y: 0, z: -17, curl: 0 },
		tail: {
			lift: 35 * DEG,
			side: 0,
			curlUp: 40 * DEG,
			curlSide: 0,
			wave: 0,
			phase: 0,
			ground: 1,
		},
		eyes: { open: 1, lookX: 0, lookY: 0, happy: 0, dizzy: 0, phase: 0 },
		mouth: { open: 0 },
		spinner: { alpha: 0, phase: 0 },
		shadow: { alpha: 1, scale: 1 },
		fx: {
			zzz: 0,
			hearts: 0,
			stars: 0,
			impactL: 0,
			impactR: 0,
			purr: 0,
			meow: 0,
			loud: 1,
			boil: 0,
			phase: 0,
		},
	};
}

/** 在 base 上就地合并补丁并返回 base（只覆盖补丁里出现的字段） */
export function mergePose(pose: CatPose, patch: CatPosePatch): CatPose {
	for (const key of Object.keys(patch) as CatPosePart[]) {
		const part = pose[key];
		const extra = patch[key];
		if (part && extra) Object.assign(part, extra);
	}
	return pose;
}

/** 以 restPose 为底生成完整姿势 */
export function makePose(patch?: CatPosePatch): CatPose {
	return mergePose(restPose(), patch ?? {});
}

/** 两套姿势之间逐字段插值；yaw / roll / phase 走最短弧 */
export function lerpPose(from: CatPose, to: CatPose, t: number): CatPose {
	const out: Record<string, Record<string, number>> = {};
	for (const key of Object.keys(from) as CatPosePart[]) {
		const a = from[key];
		const b = to[key];
		if (!b) continue;
		const part: Record<string, number> = {};
		for (const field of Object.keys(a)) {
			const av = a[field];
			const bv = b[field];
			part[field] = WRAPPED_FIELDS.has(`${key}.${field}`)
				? av + wrapAngle(bv - av) * t
				: av + (bv - av) * t;
		}
		out[key] = part;
	}
	return out as CatPose;
}

export { DEG, wrapAngle };
