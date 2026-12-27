/**
 * 骨骼 → 屏幕图元：移植自 cat-cursor 的 Sources/Rig.swift（与 windows/Rig.cs 对照）。
 *
 * 画布 240 × 220 单位，猫的落脚点在 (120, 58)，y 向上。每根骨头是一段两端半径不同的胶囊，
 * 投影成屏幕坐标后交给着色器做 SDF 融合；这里只生成黑猫（Midnight，无配饰）需要的图元。
 */
import {
	add3,
	clamp01,
	cross3,
	mix3,
	normalize3,
	scale3,
	sub3,
	type Vec3,
	v3,
} from "./math";
import type { EyeMode, Pose } from "./pose";
import type { CatStyle } from "./style";

export const CANVAS_W = 240;
export const CANVAS_H = 220;
export const ORIGIN_X = 120;
export const ORIGIN_Y = 58;
const CAM_S = 0.42;
const CAM_C = 0.9075; // 相机俯视约 25°

/** 黑猫最多 37 个图元（躯干 1 + 颈 1 + 头 1 + 耳 4 + 腿 12 + 尾巴 18），留 1 个余量。 */
export const MAX_PRIMS = 38;
const PRIM_STRIDE = 20;
const UNIFORM_FLOATS = 64;

export enum Part {
	Body = 0,
	Neck = 1,
	Head = 2,
	Foreleg = 3,
	Forelow = 4,
	Hindleg = 5,
	Hindlow = 6,
	Paw = 7,
	Ear = 8,
	Tail = 9,
	Acc = 10,
	White = 11,
	Muzzle = 12,
}

export interface RigFrame {
	/** MAX_PRIMS × 20 个 float：每段 a(4) b(4) sh(4) up(4) info(4) */
	prims: Float32Array;
	primCount: number;
	/** 64 个 float：16 个 vec4，布局见 Uniform 索引 */
	uniforms: Float32Array;
	head: { x: number; y: number };
	earTopY: number;
	paw: { x: number; y: number };
}

export function createRigFrame(): RigFrame {
	return {
		prims: new Float32Array(MAX_PRIMS * PRIM_STRIDE),
		primCount: 0,
		uniforms: new Float32Array(UNIFORM_FLOATS),
		head: { x: 0, y: 0 },
		earTopY: 0,
		paw: { x: 0, y: 0 },
	};
}

const UP_Z: Vec3 = { x: 0, y: 0, z: 1 };

export function projectGround(x: number, y: number): { x: number; y: number } {
	return { x, y: y * CAM_S };
}

export function buildRig(
	out: RigFrame,
	pose: Pose,
	s: CatStyle,
	heading: number,
	eyes: EyeMode,
	spinner: number,
	time: number,
	shadow = 1,
): RigFrame {
	out.primCount = 0;
	const ch = Math.cos(heading);
	const sh = Math.sin(heading);
	const cx = Math.cos(pose.rollX);
	const sx = Math.sin(pose.rollX);
	const cy = Math.cos(pose.rollY);
	const sy = Math.sin(pose.rollY);
	const pivot = 23;
	const rolling = Math.abs(pose.rollX) > 0.01 || Math.abs(pose.rollY) > 0.01;
	const squash = pose.squash;
	const lift = pose.lift;

	const rot = (v: Vec3): Vec3 => {
		if (!rolling) return v;
		const a = v3(v.x * cy + v.z * sy, v.y, -v.x * sy + v.z * cy);
		return v3(a.x, a.y * cx - a.z * sx, a.y * sx + a.z * cx);
	};
	const world = (p: Vec3): Vec3 => {
		const q = rot(v3(p.x, p.y, p.z - pivot));
		q.z += pivot;
		q.x *= 1 - squash * 0.5;
		q.y *= 1 - squash * 0.5;
		q.z = q.z * (1 + squash) + lift;
		return v3(q.x * ch - q.y * sh, q.x * sh + q.y * ch, q.z);
	};
	const viewDir = (d: Vec3): Vec3 => {
		const q = rot(d);
		const w = v3(q.x * ch - q.y * sh, q.x * sh + q.y * ch, q.z);
		return v3(w.x, w.y * CAM_S + w.z * CAM_C, -w.y * CAM_C + w.z * CAM_S);
	};
	const proj = (w: Vec3): Vec3 =>
		v3(
			w.x + ORIGIN_X,
			w.y * CAM_S + w.z * CAM_C + ORIGIN_Y,
			-w.y * CAM_C + w.z * CAM_S,
		);
	const ground = (w: Vec3): { x: number; y: number } => ({
		x: w.x + w.z * 0.24 + ORIGIN_X,
		y: (w.y - w.z * 0.02) * CAM_S + ORIGIN_Y - 1,
	});
	const flat = (p: Vec3): { x: number; y: number } => {
		const q = proj(world(p));
		return { x: q.x, y: q.y };
	};

	const add = (
		a: Vec3,
		ra: number,
		b: Vec3,
		rb: number,
		part: Part,
		k: number,
		up: Vec3 = UP_Z,
		t0 = 0,
		t1 = 1,
		side = 0,
	): void => {
		const wa = world(a);
		const wb = world(b);
		const pa = proj(wa);
		const pb = proj(wb);
		const ga = ground(wa);
		const gb = ground(wb);
		const u = viewDir(up);
		const o = out.primCount * PRIM_STRIDE;
		const pr = out.prims;
		pr[o] = pa.x;
		pr[o + 1] = pa.y;
		pr[o + 2] = pa.z;
		pr[o + 3] = ra;
		pr[o + 4] = pb.x;
		pr[o + 5] = pb.y;
		pr[o + 6] = pb.z;
		pr[o + 7] = rb;
		pr[o + 8] = ga.x;
		pr[o + 9] = ga.y;
		pr[o + 10] = gb.x;
		pr[o + 11] = gb.y;
		pr[o + 12] = u.x;
		pr[o + 13] = u.y;
		pr[o + 14] = u.z;
		pr[o + 15] = k;
		pr[o + 16] = part;
		pr[o + 17] = t0;
		pr[o + 18] = t1;
		pr[o + 19] = side;
		out.primCount++;
	};

	const hip = pose.hip;
	const chest = pose.chest;
	const head = pose.head;

	// 躯干
	const axis = normalize3(sub3(chest, hip));
	const dorsal = normalize3(add3(v3(-axis.z, 0, axis.x), v3(0, 0, 0.001)));
	const hr = pose.hipR * s.chub;
	const cr = pose.chestR * s.chub;
	add(hip, hr, chest, cr, Part.Body, 0, dorsal);

	// 头部坐标系
	const cyaw = Math.cos(pose.headYaw);
	const syaw = Math.sin(pose.headYaw);
	const cp = Math.cos(pose.headPitch);
	const sp = Math.sin(pose.headPitch);
	const cr2 = Math.cos(pose.headRoll);
	const sr = Math.sin(pose.headRoll);
	const F = v3(cyaw * cp, syaw * cp, sp);
	const L0 = v3(-syaw, cyaw, 0);
	const U0 = cross3(F, L0);
	const L = add3(scale3(L0, cr2), scale3(U0, sr));
	const U = add3(scale3(U0, cr2), scale3(L0, -sr));
	const hs = s.head * 1.1;
	const H = (f: number, l: number, u: number): Vec3 =>
		add3(
			head,
			scale3(add3(add3(scale3(F, f), scale3(L, l)), scale3(U, u)), hs),
		);
	const neckEnd = mix3(chest, head, 0.6);
	add(chest, cr * 0.92, neckEnd, 13 * hs, Part.Neck, 9, dorsal);
	const R = 19 * hs;
	add(H(-1.5, 0, 2), 18 * hs, H(3, 0, -3), 16 * hs, Part.Head, 8, U);

	// 耳朵：两段骨头，中段宽，像叶子而不是尖刺
	const e = s.ears;
	const back = pose.earBack;
	for (const side of [1, -1]) {
		const tall = (24 - 6 * back) * e * (1 - pose.tuck * 0.55);
		const mid = H(-2.5 - 4 * back, side * (11 + 2 * back), 9 + tall * 0.5);
		const tip = H(-4 - 11 * back, side * (13 + 6 * back), 9 + tall);
		add(H(-2, side * 9, 7), 10.5, mid, 6.9, Part.Ear, 6, F, 0, 0.5, side);
		add(mid, 6.9, tip, 1.5 + pose.tuck * 3, Part.Ear, 5, F, 0.5, 1, side);
	}

	// 腿：肩 → 膝 → 爪
	const leg = (root: Vec3, paw: Vec3, front: boolean): void => {
		const bend = front ? -2 : 4;
		const knee = add3(mix3(root, paw, 0.52), v3(bend, 0, 0));
		const foot = add3(paw, v3(3.2, 0, 0));
		add(
			root,
			front ? 8 : 9.4,
			knee,
			6.7,
			front ? Part.Foreleg : Part.Hindleg,
			6,
			UP_Z,
			0,
			0.5,
		);
		add(
			knee,
			6.7,
			paw,
			6,
			front ? Part.Forelow : Part.Hindlow,
			4,
			UP_Z,
			0.5,
			1,
		);
		add(paw, 6.2, foot, 6, Part.Paw, 2);
	};
	leg(add3(chest, v3(0, 6, -3)), pose.fl, true);
	leg(add3(chest, v3(0, -6, -3)), pose.fr, true);
	leg(add3(hip, v3(-1, 7, -3)), pose.hl, false);
	leg(add3(hip, v3(-1, -7, -3)), pose.hr, false);

	// 尾巴：18 段，越靠尾尖卷得越厉害，还有一道缓慢的波
	let tp = add3(hip, pose.tailBase);
	let el = pose.tailUp;
	let sd = pose.tailSide;
	const n = 18;
	const seg = (60 * s.tail * (1 - pose.tuck * 0.55)) / n;
	const rad = (t: number): number =>
		5.2 -
		2.2 * t +
		(s.fluff - 1) * 4.2 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.86)) +
		(t === 0 ? 0.8 : 0);
	for (let i = 0; i < n; i++) {
		const q = add3(
			tp,
			scale3(
				v3(
					-Math.cos(el) * Math.cos(sd),
					Math.cos(el) * Math.sin(sd),
					Math.sin(el),
				),
				seg,
			),
		);
		if (!rolling) q.z = Math.max(q.z, 4.5);
		const t0 = i / n;
		const t1 = (i + 1) / n;
		add(
			tp,
			rad(t0),
			q,
			rad(t1),
			Part.Tail,
			i === 0 ? 7 : 1.5,
			v3(-1, 0, 0),
			t0,
			t1,
		);
		tp = q;
		const u = i / (n - 1);
		const share = (7 / n) * (0.55 + 0.9 * u);
		el += pose.tailCurl * 1.16 * share;
		sd +=
			(pose.tailSideCurl + pose.tailWave * Math.sin(time * 3.2 - u * 3.4)) *
			share;
	}

	// 面部坐标系、颜色与着色器开关
	const hc = proj(world(H(1.2, 0, 0)));
	const fur = s.fur;
	const lum = fur.x * 0.3 + fur.y * 0.59 + fur.z * 0.11;
	const line = (x: number): number =>
		lum < 0.25 ? x + (1 - x) * 0.26 : x * 0.72;
	const u = out.uniforms;
	u.fill(0);
	// view: [0]=像素/单位（渲染器每帧写） [1]=画布像素高（渲染器每帧写） [2]=图元数 [3]=时间
	u[2] = out.primCount;
	u[3] = time;
	u[4] = hc.x;
	u[5] = hc.y;
	u[7] = R;
	const hf = viewDir(F);
	const hl = viewDir(L);
	const hu = viewDir(U);
	u[8] = hf.x;
	u[9] = hf.y;
	u[10] = hf.z;
	u[12] = hl.x;
	u[13] = hl.y;
	u[14] = hl.z;
	u[16] = hu.x;
	u[17] = hu.y;
	u[18] = hu.z;
	u[20] = fur.x;
	u[21] = fur.y;
	u[22] = fur.z;
	u[24] = s.fur2.x;
	u[25] = s.fur2.y;
	u[26] = s.fur2.z;
	u[28] = s.eye.x;
	u[29] = s.eye.y;
	u[30] = s.eye.z;
	u[32] = s.pupil.x;
	u[33] = s.pupil.y;
	u[34] = s.pupil.z;
	u[36] = s.outline.x;
	u[37] = s.outline.y;
	u[38] = s.outline.z;
	u[40] = line(fur.x);
	u[41] = line(fur.y);
	u[42] = line(fur.z);
	u[43] = 1;
	u[44] = s.inner.x;
	u[45] = s.inner.y;
	u[46] = s.inner.z;
	u[48] = s.accessoryColor.x;
	u[49] = s.accessoryColor.y;
	u[50] = s.accessoryColor.z;
	// p1: 花纹、描边宽、眼睛模式、睁眼程度
	u[52] = s.pattern;
	u[53] = 3.4 * s.outlineWidth;
	u[54] = eyes;
	u[55] = pose.eyeOpen;
	// p2: 张嘴、加载转圈（-1 = 无）、鼻子、眼睛大小
	u[56] = pose.mouth;
	u[57] = spinner;
	u[58] = s.nose ? 1 : 0;
	u[59] = s.eyeSize;
	// p3: 影子浓度、瞳孔大小、动物种类、保留
	u[60] = 0.17 * shadow;
	u[61] = s.pupilSize;
	u[62] = s.animal;
	u[63] = 0;

	out.head.x = hc.x;
	out.head.y = hc.y;
	const e1 = flat(H(-4, 13, 38));
	const e2 = flat(H(-4, -13, 38));
	out.earTopY = Math.max(e1.y, e2.y);
	const lead = clamp01((pose.fr.x - pose.fl.x) / 12 + 0.5);
	const paw = flat(add3(mix3(pose.fl, pose.fr, lead), v3(5, 0, -4)));
	out.paw.x = paw.x;
	out.paw.y = paw.y;
	return out;
}
