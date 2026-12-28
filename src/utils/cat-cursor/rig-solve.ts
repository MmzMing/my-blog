/**
 * 骨骼求解：把一套姿势（pose）解算成世界坐标里的骨架关节、四肢、尾巴与头部坐标系。
 * 运算顺序与常量保持原样。躯干先按根节点姿态（yaw / pitch / roll / squash）摆好，
 * 四肢用两段 IK 反解膝盖，尾巴用逐节递推并贴地，头部用椭圆体约束抬升。
 */
import {
	add3,
	clamp,
	cross3,
	dot3,
	len3,
	lerp3,
	mix,
	norm3,
	rotate3,
	smoothstep,
	sub3,
	type Vec3,
	vec3,
} from "./math";
import type { EarPose, LegPose, TailPose } from "./pose";

/** 头部整体缩放（与风格里的 head 一致） */
export const HEAD_SCALE = 0.8;
/** 头部在胸前的伸出比例（与风格里的 headPull 一致） */
export const HEAD_PULL = 0.85;

/** 头骨半径：前后 / 上下 / 左右 */
export const SKULL_RADII: [number, number, number] = [26, 20, 21.5];
/** 四肢骨长 */
export const LIMB_BONES = {
	thigh: 11.5,
	shin: 11,
	upper: 10.5,
	fore: 10.5,
};
/** 尾巴节数与总长 */
export const TAIL_NODES = 12;
export const TAIL_LENGTH = 52;
/** 尾巴根 / 尖半径 */
export const TAIL_ROOT_RADIUS = 4.5;
export const TAIL_TIP_RADIUS = 1.7;
/** 贴纸描边宽度 */
export const OUTLINE_WIDTH = 3.1;

/** 根节点坐标系：把躯干局部坐标旋转、压扁、平移到世界 */
export interface RootFrame {
	lift: number;
	kx: number;
	sq: number;
	/** 只旋转（方向向量） */
	dir(v: Vec3): Vec3;
	/** 旋转并应用压扁比例（骨骼方向） */
	vec(v: Vec3): Vec3;
	/** 旋转、压扁、绕 pivot 抬升并平移到世界坐标 */
	pt(v: Vec3): Vec3;
}

export interface LimbView {
	hip: Vec3;
	knee: Vec3;
	paw: Vec3;
	foot: Vec3;
	toe: Vec3;
	dir: Vec3;
	side: number;
	front: boolean;
	floor: Vec3;
}

export interface EarFrame {
	base: Vec3;
	tip: Vec3;
}

export interface SkeletonInternals {
	F: RootFrame;
	mid: Vec3;
	neckCtl: Vec3;
	back: Vec3;
	/** 脊椎向上倾斜程度（0~1） */
	up: number;
	/** 脊椎长度 */
	sl: number;
	tr: (t: number) => number;
	hp: (x: number, y: number, z: number) => Vec3;
	/** 绘制阶段回填：躯干最后一个图元序号（腿部阴影用） */
	chestAt: number;
}

export interface Skeleton {
	root: Vec3;
	pelvis: Vec3;
	spine: Vec3;
	chest: Vec3;
	neck: Vec3;
	head: Vec3;
	earL: EarFrame;
	earR: EarFrame;
	legFL: LimbView;
	legFR: LimbView;
	legBL: LimbView;
	legBR: LimbView;
	tail: Vec3[];
	headAxes: { x: Vec3; y: Vec3; z: Vec3 };
	_: SkeletonInternals;
}

/** 22° 俯视角 */
export const ELEVATION = (22 * Math.PI) / 180;
export const SIN_ELEV = Math.sin(ELEVATION);
export const COS_ELEV = Math.cos(ELEVATION);

export interface ProjectedPoint {
	x: number;
	y: number;
	depth: number;
}

/** 把三维点按 22° 俯角压到屏幕平面（y 向下，depth 越大越靠前） */
export function projectPoint(e: Vec3): ProjectedPoint {
	return {
		x: e.x,
		y: e.z * SIN_ELEV - e.y * COS_ELEV,
		depth: e.z * COS_ELEV + e.y * SIN_ELEV,
	};
}

/** 由根节点姿态生成局部到世界的变换（lift 在求解躯干低点后回填） */
function createRootFrame(root: {
	x: number;
	y: number;
	z: number;
	yaw: number;
	pitch: number;
	roll: number;
	pivotY: number;
	squash?: number;
}): RootFrame {
	const sq = clamp(root.squash ?? 1, 0.4, 2);
	const kx = 1 / Math.sqrt(sq);
	const pivotY = root.pivotY || 0;
	const cy = Math.cos(root.yaw);
	const sy = Math.sin(root.yaw);
	const cp = Math.cos(root.pitch);
	const sp = Math.sin(root.pitch);
	const cr = Math.cos(root.roll);
	const sr = Math.sin(root.roll);
	const rotate = (x: number, y: number, z: number): Vec3 => {
		const nx = x * cr - y * sr;
		const ny = x * sr + y * cr;
		const rz = ny * sp + z * cp;
		return vec3(nx * cy + rz * sy, ny * cp - z * sp, -nx * sy + rz * cy);
	};
	const frame: RootFrame = {
		lift: 0,
		kx,
		sq,
		dir: (v) => rotate(v.x, v.y, v.z),
		vec: (v) => rotate(v.x * kx, v.y * sq, v.z * kx),
		pt: (v) => {
			const s = rotate(v.x * kx, v.y * sq - pivotY, v.z * kx);
			return vec3(
				s.x + root.x,
				s.y + pivotY + root.y + frame.lift,
				s.z + root.z,
			);
		},
	};
	return frame;
}

/**
 * 两段骨骼 IK：origin → target，boneA / boneB 为两段骨长，hint 为弯曲朝向。
 * 目标超出腿长时按比例拉长骨骼并截断到 1.7 倍，膝盖位置由余弦定理求出。
 */
function solveBone(
	origin: Vec3,
	target: Vec3,
	boneA: number,
	boneB: number,
	hint: Vec3,
): { knee: Vec3; paw: Vec3 } {
	let delta = sub3(target, origin);
	let dist = len3(delta);
	const reach = 0.985 * (boneA + boneB);
	let upperLen = boneA;
	let lowerLen = boneB;
	let paw = target;
	if (dist > reach) {
		const stretch = Math.min(dist / reach, 1.7);
		upperLen *= stretch;
		lowerLen *= stretch;
		if (dist > 1.7 * reach) {
			paw = add3(origin, delta, (1.7 * reach) / dist);
			delta = sub3(paw, origin);
			dist = 1.7 * reach;
		}
	}
	const axis = norm3(delta, vec3(0, -1, 0));
	const legLen = Math.max(dist, Math.abs(upperLen - lowerLen) + 0.5);
	let bend = add3(hint, axis, -dot3(hint, axis));
	if (len3(bend) < 0.05) {
		bend = add3(vec3(0, 1, 0), axis, -axis.y);
	}
	bend = norm3(bend, vec3(0, 1, 0));
	const along = clamp(
		(upperLen * upperLen - lowerLen * lowerLen + legLen * legLen) /
			(2 * legLen),
		-upperLen,
		upperLen,
	);
	const across = Math.sqrt(Math.max(0, upperLen * upperLen - along * along));
	return {
		knee: add3(add3(origin, axis, along), bend, across),
		paw,
	};
}

const EAR_GEOM = { tipX: 15.5, tipY: 41, tipZ: -2.5, H: 25 };
/** 耳根到耳尖的采样高度 */
export const EAR_HEIGHT = EAR_GEOM.H;

/** 耳朵沿高度的外扩量（根部固定、越往尖越大） */
function earGrow(height: number, amount: number, power: number): number {
	return amount * (1 - (1 - Math.min(height / 34, 1)) ** power) ** 0.86;
}

function earShell(height: number): { o: number; i: number; th: number } {
	return {
		o: 1 + earGrow(height, 10.4, 1.9),
		i: 1 + earGrow(height, 12.5, 1.6),
		th: 1 + earGrow(height, 9.5, 1.5),
	};
}

/** 耳朵在头部局部坐标系（未缩放）里的采样框：height=0 为耳尖，25 为耳根 */
export function earPoint(
	side: number,
	ear: EarPose,
	height: number,
): {
	x: number;
	y: number;
	z: number;
	hw: number;
	th: number;
	a: number;
	b: number;
} {
	const grow = earShell(height);
	const factor = smoothstep(-34, -10, -height);
	const s = EAR_GEOM.tipX + (grow.o - grow.i) / 2;
	const a = EAR_GEOM.tipY - height;
	const c = EAR_GEOM.tipZ + 0.06 * height;
	const pitch = -(ear.pitch || 0) * factor;
	const splay = -(ear.splay || 0) * factor;
	// 先绕 x 轴压低头部高度方向的耳朵，再绕 y 轴外翻
	let u: number;
	let f = s - 15;
	let y = a - 13;
	let d = c - -2;
	u = y * Math.cos(pitch) - d * Math.sin(pitch);
	d = y * Math.sin(pitch) + d * Math.cos(pitch);
	y = u;
	u = f * Math.cos(splay) - y * Math.sin(splay);
	y = f * Math.sin(splay) + y * Math.cos(splay);
	f = u;
	return {
		x: side * (15 + f),
		y: 13 + y,
		z: -2 + d,
		hw: (grow.o + grow.i) / 2,
		th: grow.th,
		a: pitch,
		b: side * splay,
	};
}

export interface SkeletonPose {
	root: {
		x: number;
		y: number;
		z: number;
		yaw: number;
		pitch: number;
		roll: number;
		pivotY: number;
		squash?: number;
	};
	pelvis: { x: number; y: number; z: number; roll?: number };
	chest: { x: number; y: number; z: number; roll?: number };
	head: {
		x: number;
		y: number;
		z: number;
		yaw: number;
		pitch: number;
		roll: number;
	};
	earL: EarPose;
	earR: EarPose;
	legFL: LegPose;
	legFR: LegPose;
	legBL: LegPose;
	legBR: LegPose;
	tail: TailPose;
}

/** 把姿势解算成骨架（世界坐标 + 若干投影前的局部向量） */
export function solveSkeleton(pose: SkeletonPose): Skeleton {
	const F = createRootFrame(pose.root);
	const pelvisLocal = vec3(pose.pelvis.x, pose.pelvis.y, pose.pelvis.z);
	const chestLocal = vec3(pose.chest.x, pose.chest.y, pose.chest.z);
	const spineVec = sub3(chestLocal, pelvisLocal);
	const spineDir = norm3(spineVec);
	const spine = len3(spineVec);
	const up = smoothstep(0.05, 0.85, spineDir.y);
	const forward = norm3(
		vec3(spineVec.x, 0, Math.max(spineVec.z, -6) + 9 + 6 * up),
	);
	const right = vec3(forward.z, 0, -forward.x);
	/** 躯干挂点：先沿 right 平移 side 个长度、再沿 forward 前伸，roll 决定抬落 */
	const bodyJoint = (
		base: Vec3,
		length: number,
		angle: number,
		bend: number,
		ahead: number,
		roll: number,
	): Vec3 => {
		const cosR = Math.cos(roll);
		const sinR = Math.sin(roll);
		const lift = length * angle;
		const sag = -bend;
		const sideOffset = lift * cosR - sag * sinR;
		const liftOffset = lift * sinR + sag * cosR;
		const start = vec3(base.x, base.y + liftOffset, base.z);
		return add3(add3(start, right, sideOffset), forward, ahead);
	};
	let backUp = vec3(-forward.x * up, 1 - up, -forward.z * up);
	backUp = norm3(
		add3(backUp, spineDir, -dot3(backUp, spineDir)),
		vec3(0, 1, 0),
	);
	const sagAmount = clamp(1.5 + 0.35 * (28 - spine), -2, 7);
	const spineMid = add3(lerp3(pelvisLocal, chestLocal, 0.5), backUp, sagAmount);
	const rootY = pose.root.y;
	const lowPoint = Math.min(
		F.pt(pelvisLocal).y - rootY,
		F.pt(chestLocal).y - rootY,
	);
	F.lift = Math.max(0, 8 - lowPoint);

	const headPose = pose.head;
	const cosYaw = Math.cos(headPose.yaw);
	const sinYaw = Math.sin(headPose.yaw);
	const cosPitch = Math.cos(headPose.pitch);
	const sinPitch = Math.sin(headPose.pitch);
	const cosRoll = Math.cos(headPose.roll);
	const sinRoll = Math.sin(headPose.roll);
	/** 头部局部方向（未缩放，随头部三轴旋转） */
	const headRotate = (x: number, y: number, z: number): Vec3 => {
		const nx = x * cosRoll - y * sinRoll;
		const ny = x * sinRoll + y * cosRoll;
		const rz = ny * sinPitch + z * cosPitch;
		return vec3(
			nx * cosYaw + rz * sinYaw,
			ny * cosPitch - z * sinPitch,
			-nx * sinYaw + rz * cosYaw,
		);
	};
	const headAxisX = F.vec(headRotate(HEAD_SCALE, 0, 0));
	const headAxisY = F.vec(headRotate(0, HEAD_SCALE, 0));
	const headAxisZ = F.vec(headRotate(0, 0, HEAD_SCALE));
	const headLocal = vec3(headPose.x, headPose.y, headPose.z);
	const head = F.pt(lerp3(chestLocal, headLocal, HEAD_PULL));
	const headExtent = Math.hypot(
		headAxisX.y * SKULL_RADII[0],
		headAxisY.y * SKULL_RADII[1],
		headAxisZ.y * SKULL_RADII[2],
	);
	head.y += Math.max(0, headExtent - (head.y - rootY));
	/** 头部局部坐标 → 世界坐标 */
	const headPoint = (x: number, y: number, z: number): Vec3 =>
		vec3(
			head.x + headAxisX.x * x + headAxisY.x * y + headAxisZ.x * z,
			head.y + headAxisX.y * x + headAxisY.y * y + headAxisZ.y * z,
			head.z + headAxisX.z * x + headAxisY.z * y + headAxisZ.z * z,
		);

	const solveLeg = (side: number, front: boolean, leg: LegPose): LimbView => {
		const anchor = front
			? bodyJoint(
					chestLocal,
					side,
					8.6,
					5 + 1 * up,
					1 + 9.5 * up,
					pose.chest.roll || 0,
				)
			: bodyJoint(
					pelvisLocal,
					side,
					9.2 + 2 * up,
					5 - 4 * up,
					2.5 * up,
					pose.pelvis.roll || 0,
				);
		const stride = smoothstep(4, 16, leg.y);
		const curl = clamp(leg.curl || 0, 0, 1);
		const bendHint = norm3(add3(vec3(0.1 * side, 0, 1), forward, 0.6));
		const target = vec3(leg.x, leg.y + 4.6, leg.z);
		const limbDir = norm3(sub3(target, anchor), vec3(0, -1, 0));
		const sideAxis = cross3(limbDir, right);
		const sign = front ? -1 : 1;
		const sideTerm = vec3(
			sideAxis.x * sign,
			sideAxis.y * sign,
			sideAxis.z * sign,
		);
		const bendTerm = front ? vec3(0, 1, 0) : forward;
		const bendAmount = 0.7 * sign * dot3(limbDir, right) ** 2;
		const hint = add3(add3(sideTerm, bendTerm, bendAmount), right, 0.28 * side);
		const ik = front
			? solveBone(anchor, target, LIMB_BONES.upper, LIMB_BONES.fore, hint)
			: solveBone(anchor, target, LIMB_BONES.thigh, LIMB_BONES.shin, hint);
		const lowerAxis = norm3(sub3(ik.paw, ik.knee), vec3(0, -1, 0));
		const footBase = norm3(
			add3(lowerAxis, forward, front ? 0.9 : 0),
			vec3(0, -1, 0),
		);
		let pawDir = norm3(lerp3(bendHint, footBase, 0.85 * stride), bendHint);
		pawDir = norm3(lerp3(pawDir, vec3(0, -1, -0.25), 0.8 * curl), bendHint);
		const footLocal = add3(ik.paw, pawDir, 1.8);
		footLocal.y -= 0.2;
		const toeLocal = add3(footLocal, pawDir, 6.5);
		return {
			hip: F.pt(anchor),
			knee: F.pt(ik.knee),
			paw: F.pt(ik.paw),
			foot: F.pt(footLocal),
			toe: F.pt(toeLocal),
			dir: pawDir,
			side,
			front,
			floor: F.pt(vec3(leg.x, leg.y, leg.z)),
		};
	};
	const legFL = solveLeg(1, true, pose.legFL);
	const legFR = solveLeg(-1, true, pose.legFR);
	const legBL = solveLeg(1, false, pose.legBL);
	const legBR = solveLeg(-1, false, pose.legBR);

	const tailPose = pose.tail;
	const tailNodes = TAIL_NODES;
	const tailSeg = TAIL_LENGTH / tailNodes;
	let tailDir = vec3(
		-forward.x * Math.cos(tailPose.lift),
		Math.sin(tailPose.lift),
		-forward.z * Math.cos(tailPose.lift),
	);
	let tailSide = vec3(
		forward.x * Math.sin(tailPose.lift),
		Math.cos(tailPose.lift),
		forward.z * Math.sin(tailPose.lift),
	);
	tailDir = rotate3(tailDir, vec3(0, 1, 0), -tailPose.side);
	tailSide = rotate3(tailSide, vec3(0, 1, 0), -tailPose.side);
	const tailBaseLocal = add3(
		add3(add3(pelvisLocal, spineDir, -9 - 1 * up), forward, -3 - 7 * up),
		backUp,
		3 * (1 - up),
	);
	tailDir = F.dir(tailDir);
	tailSide = F.dir(tailSide);
	const tail: Vec3[] = [F.pt(tailBaseLocal)];
	const groundY = pose.root.y;
	const ground = clamp(tailPose.ground ?? 1, 0, 1);
	const tailRadius = (t: number): number =>
		mix(TAIL_ROOT_RADIUS, TAIL_TIP_RADIUS, (t / tailNodes) ** 0.9);
	if (ground) {
		tail[0].y = Math.max(
			tail[0].y,
			mix(tail[0].y, groundY + tailRadius(0), ground),
		);
	}
	let wavePrev = 0;
	let sideFlat: { x: number; z: number } = { x: 0, z: 1 };
	{
		const flatDir = F.dir(
			rotate3(vec3(-forward.x, 0, -forward.z), vec3(0, 1, 0), -tailPose.side),
		);
		const flatLen = Math.hypot(flatDir.x, flatDir.z);
		sideFlat =
			flatLen > 0.05
				? { x: flatDir.x / flatLen, z: flatDir.z / flatLen }
				: { x: 0, z: 1 };
	}
	for (let node = 1; node <= tailNodes; node++) {
		const binormal = cross3(tailSide, tailDir);
		const along = node / tailNodes;
		const wave =
			(tailPose.wave || 0) *
			Math.sin((tailPose.phase || 0) - 3.6 * along) *
			(0.15 + 0.85 * along);
		const sideAngle = (tailPose.curlSide || 0) / tailNodes + (wave - wavePrev);
		const upAngle = (tailPose.curlUp || 0) / tailNodes;
		wavePrev = wave;
		const bentDir = norm3(
			add3(tailDir, binormal, -Math.tan(clamp(sideAngle, -1.2, 1.2))),
		);
		const cosUp = Math.cos(upAngle);
		const sinUp = Math.sin(upAngle);
		const lifted = add3(
			vec3(bentDir.x * cosUp, bentDir.y * cosUp, bentDir.z * cosUp),
			tailSide,
			sinUp,
		);
		tailSide = norm3(add3(tailSide, bentDir, -sinUp / Math.max(0.2, cosUp)));
		tailDir = norm3(lifted);
		tailSide = norm3(add3(tailSide, tailDir, -dot3(tailSide, tailDir)));
		const prev = tail[node - 1];
		let point = add3(prev, tailDir, tailSeg);
		const floorY = groundY + tailRadius(node);
		if (ground && point.y < floorY) {
			const rawPoint = point;
			const rawSide = tailSide;
			const drop = Math.min(1, (floorY - point.y) / tailSeg);
			const targetY = mix(point.y, floorY, ground);
			const rise = clamp(targetY - prev.y, -tailSeg, tailSeg);
			const flatSpan = Math.sqrt(
				Math.max(0.05, tailSeg * tailSeg - rise * rise),
			);
			const bend = Math.max(
				0,
				0.45 - (tailDir.x * sideFlat.x + tailDir.z * sideFlat.z),
			);
			let flatX = tailDir.x + sideFlat.x * bend;
			let flatZ = tailDir.z + sideFlat.z * bend;
			const flatLen = Math.hypot(flatX, flatZ);
			flatX /= flatLen;
			flatZ /= flatLen;
			point = vec3(
				prev.x + flatX * flatSpan,
				targetY,
				prev.z + flatZ * flatSpan,
			);
			tailDir = norm3(sub3(point, prev));
			tailSide = add3(rawSide, vec3(0, 1, 0), 3 * drop * ground);
			tailSide = norm3(
				add3(tailSide, tailDir, -dot3(tailSide, tailDir)),
				vec3(0, 1, 0),
			);
			if (ground < 1) {
				point = lerp3(rawPoint, point, ground);
				tailDir = norm3(sub3(point, prev));
				tailSide = lerp3(rawSide, tailSide, ground);
				tailSide = norm3(
					add3(tailSide, tailDir, -dot3(tailSide, tailDir)),
					rawSide,
				);
			}
		}
		{
			const flat = Math.hypot(tailDir.x, tailDir.z);
			const towardX = sideFlat.x * (1 - flat) + tailDir.x;
			const towardZ = sideFlat.z * (1 - flat) + tailDir.z;
			const norm = Math.hypot(towardX, towardZ) || 1;
			sideFlat = { x: towardX / norm, z: towardZ / norm };
		}
		tail.push(point);
	}

	const pelvis = F.pt(pelvisLocal);
	const chest = F.pt(chestLocal);
	const chestMid = lerp3(pelvisLocal, chestLocal, 0.5);
	const spinePoint = F.pt(lerp3(chestMid, spineMid, 0.5));
	const neckCtlLocal = add3(chestLocal, spineDir, 6);
	const neckCtl = F.pt(neckCtlLocal);
	const neck = lerp3(neckCtl, head, 0.45);
	const earFrame = (side: number, ear: EarPose): EarFrame => {
		const tipLocal = earPoint(side, ear, 0);
		const baseLocal = earPoint(side, ear, EAR_GEOM.H);
		return {
			base: headPoint(baseLocal.x, baseLocal.y, baseLocal.z),
			tip: headPoint(tipLocal.x, tipLocal.y, tipLocal.z),
		};
	};
	return {
		root: vec3(pose.root.x, pose.root.y, pose.root.z),
		pelvis,
		spine: spinePoint,
		chest,
		neck,
		head,
		earL: earFrame(1, pose.earL),
		earR: earFrame(-1, pose.earR),
		legFL,
		legFR,
		legBL,
		legBR,
		tail,
		headAxes: { x: headAxisX, y: headAxisY, z: headAxisZ },
		_: {
			F,
			mid: F.pt(spineMid),
			neckCtl,
			back: F.dir(backUp),
			up,
			sl: spine,
			tr: tailRadius,
			hp: headPoint,
			chestAt: 0,
		},
	};
}
