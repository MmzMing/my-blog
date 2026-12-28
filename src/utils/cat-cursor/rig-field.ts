/**
 * CatRig 的距离场管线：把骨架展开成一批"软体元"（带方向的三维椭球），
 * 按 22° 俯角投影到屏幕并栅格化成有向距离场；轮廓（贴纸描边 / 毛色填充）由 Marching Squares
 * 从距离场里提取，再经高斯平滑后作为贝塞尔路径交给 Canvas 2D 绘制。
 *
 * 只保留黑猫需要的路径，数值、遍历顺序与缓冲区复用方式与原实现一致。
 */
import {
	bezier3,
	clamp,
	cross3,
	mix,
	norm3,
	smoothstep,
	type Vec3,
	vec3,
} from "./math";
import type { EarPose } from "./pose";
import {
	COS_ELEV,
	EAR_HEIGHT,
	earPoint,
	projectPoint,
	SIN_ELEV,
	type Skeleton,
	type SkeletonPose,
} from "./rig-solve";

/** 软件体元槽位上限（黑猫实测 37 个以内） */
const PRIM_CAPACITY = 150;
/** 支持函数采样方向数 */
const ANGLE_SAMPLES = 48;
/** 方向场缓冲区容量（高倍屏放大后可能不够，会按需扩容） */
const FIELD_CAPACITY = 7200;

/** 身体轮廓分段的尺寸表：每项 [竖直时半径, 水平时半径] */
const BODY_DIM = {
	pelvis: [14.8, 19],
	mid: [14.4, 19],
	chest: [14.6, 16.4],
	neck: [10.6, 12.6],
	front: [7.4, 6.4],
	back: [
		[8.6, 12],
		[7.2, 9.5],
	],
	paw: 5.1,
	foot: [4.5, 7, 5.2],
};
/** 耳朵与头骨轮廓之间的融化半径 */
const EAR_MELT = 2;

export const PART = {
	BODY: 0,
	LEG_FL: 1,
	LEG_FR: 2,
	LEG_BL: 3,
	LEG_BR: 4,
	TAIL: 5,
	SKULL: 6,
	EAR_L: 7,
	EAR_R: 8,
} as const;

/** 一段图元属于哪个部位（走位/描边时按段取并集） */
export interface PrimSpan {
	part: number;
	a: number;
	b: number;
	/** 0 无描边，1 身体/腿/尾，2 头，3 耳朵 */
	rim: number;
}

/** 支持函数采样用的 48 个方向余弦 / 正弦 */
const dirCos = new Float64Array(ANGLE_SAMPLES);
const dirSin = new Float64Array(ANGLE_SAMPLES);
for (let i = 0; i < ANGLE_SAMPLES; i++) {
	dirCos[i] = Math.cos((i / ANGLE_SAMPLES) * Math.PI * 2);
	dirSin[i] = Math.sin((i / ANGLE_SAMPLES) * Math.PI * 2);
}

// —— 图元缓冲区（下标即图元序号） ——
/** 图元所属部位 */
const primPart = new Uint8Array(PRIM_CAPACITY);
/** 图元中心在屏幕空间与世界空间的坐标 */
const primScreenX = new Float64Array(PRIM_CAPACITY);
const primScreenY = new Float64Array(PRIM_CAPACITY);
const primDepth = new Float64Array(PRIM_CAPACITY);
const primWorldY = new Float64Array(PRIM_CAPACITY);
/** 投影椭圆的二次型（A、B、C）与深度线性项 */
const primQxx = new Float64Array(PRIM_CAPACITY);
const primQxy = new Float64Array(PRIM_CAPACITY);
const primQyy = new Float64Array(PRIM_CAPACITY);
const primDepthX = new Float64Array(PRIM_CAPACITY);
const primDepthY = new Float64Array(PRIM_CAPACITY);
/** 二次型逆矩阵与中心深度常数项 */
const primInvA = new Float64Array(PRIM_CAPACITY);
const primInvB = new Float64Array(PRIM_CAPACITY);
const primInvC = new Float64Array(PRIM_CAPACITY);
const primLinX = new Float64Array(PRIM_CAPACITY);
const primLinY = new Float64Array(PRIM_CAPACITY);
const primLinH = new Float64Array(PRIM_CAPACITY);
/** 包围圆半径的平方 / 半径 */
const primBoundR2 = new Float64Array(PRIM_CAPACITY);
const primBoundR = new Float64Array(PRIM_CAPACITY);
/** 地面阴影椭圆：中心与二次型系数、等效半径 */
const primShadeX = new Float64Array(PRIM_CAPACITY);
const primShadeY = new Float64Array(PRIM_CAPACITY);
const primShadeA = new Float64Array(PRIM_CAPACITY);
const primShadeB = new Float64Array(PRIM_CAPACITY);
const primShadeC = new Float64Array(PRIM_CAPACITY);
const primShadeR = new Float64Array(PRIM_CAPACITY);
/** 每个图元沿 48 个方向投影的支撑点（屏幕坐标、深度、半径） */
const shadeSampleX = new Float64Array(FIELD_CAPACITY);
const shadeSampleY = new Float64Array(FIELD_CAPACITY);
const shadeSampleDepth = new Float64Array(FIELD_CAPACITY);
const shadeSampleRadius = new Float64Array(FIELD_CAPACITY);
/** 差分段计算用的临时数组 */
const shadeScratch = new Float64Array(FIELD_CAPACITY);

let primCount = 0;
let primSpans: PrimSpan[] = [];

/** 图元缓冲区当前状态（绘制阶段需要读取图元几何与阴影椭圆） */
export function getPrimState(): {
	count: number;
	spans: PrimSpan[];
	screenX: Float64Array;
	screenY: Float64Array;
	depth: Float64Array;
	worldY: Float64Array;
	boundR2: Float64Array;
	boundR: Float64Array;
	shadeX: Float64Array;
	shadeY: Float64Array;
	shadeA: Float64Array;
	shadeB: Float64Array;
	shadeC: Float64Array;
	shadeR: Float64Array;
	sampleX: Float64Array;
	sampleY: Float64Array;
	sampleDepth: Float64Array;
	sampleRadius: Float64Array;
	qxx: Float64Array;
	qxy: Float64Array;
	qyy: Float64Array;
	depthX: Float64Array;
	depthY: Float64Array;
	invA: Float64Array;
	invB: Float64Array;
	invC: Float64Array;
	linX: Float64Array;
	linY: Float64Array;
	linH: Float64Array;
	partFields: Float32Array[];
} {
	return {
		count: primCount,
		spans: primSpans,
		screenX: primScreenX,
		screenY: primScreenY,
		depth: primDepth,
		worldY: primWorldY,
		boundR2: primBoundR2,
		boundR: primBoundR,
		shadeX: primShadeX,
		shadeY: primShadeY,
		shadeA: primShadeA,
		shadeB: primShadeB,
		shadeC: primShadeC,
		shadeR: primShadeR,
		sampleX: shadeSampleX,
		sampleY: shadeSampleY,
		sampleDepth: shadeSampleDepth,
		sampleRadius: shadeSampleRadius,
		qxx: primQxx,
		qxy: primQxy,
		qyy: primQyy,
		depthX: primDepthX,
		depthY: primDepthY,
		invA: primInvA,
		invB: primInvB,
		invC: primInvC,
		linX: primLinX,
		linY: primLinY,
		linH: primLinH,
		partFields,
	};
}

/**
 * 写入一个图元：把三维二次型（A x² + 2B xy + 2C xz + D y² + 2E yz + F z²）
 * 投影到屏幕平面，并顺带算出地面阴影椭圆。
 * @param part 部位序号
 * @param center 图元中心（世界坐标）
 * @param a qxx · b qxy · c qyy · d qxz · e qyz · f qzz
 * @param groundY 地面高度，低于地面的部分会被压扁
 */
function addPrimitive(
	part: number,
	center: Vec3,
	a: number,
	b: number,
	c: number,
	d: number,
	e: number,
	f: number,
	groundY: number | null = null,
): number {
	const index = primCount++;
	let qa = a;
	let qb = b;
	let qc = c;
	let qd = d;
	let qe = e;
	let qf = f;
	if (groundY !== null) {
		const radius = Math.sqrt(qd);
		const below = center.y - groundY;
		if (below < radius) {
			const squash = Math.max(0.3, below / radius);
			const expand = squash ** -0.22;
			qb *= squash * expand;
			qe *= squash * expand;
			qd *= squash * squash;
			qa *= expand * expand;
			qc *= expand * expand;
			qf *= expand * expand;
		}
	}
	primPart[index] = part;
	primWorldY[index] = center.y;
	primScreenX[index] = center.x;
	primScreenY[index] = center.z * SIN_ELEV - center.y * COS_ELEV;
	primDepth[index] = center.z * COS_ELEV + center.y * SIN_ELEV;

	const sinE = SIN_ELEV;
	const cosE = COS_ELEV;
	const qxx = qa;
	const qxy = qc * sinE - qb * cosE;
	const qyy = qf * sinE * sinE - 2 * qe * sinE * cosE + qd * cosE * cosE;
	const depthX = qc * cosE + qb * sinE;
	const depthY =
		qf * sinE * cosE + qe * (sinE * sinE - cosE * cosE) - qd * sinE * cosE;
	const depthZ = qf * cosE * cosE + 2 * qe * sinE * cosE + qd * sinE * sinE;
	primQxx[index] = qxx;
	primQxy[index] = qxy;
	primQyy[index] = qyy;
	primDepthX[index] = depthX;
	primDepthY[index] = depthY;
	const det = Math.max(qxx * qyy - qxy * qxy, 1e-6);
	primInvA[index] = qyy / det;
	primInvB[index] = -qxy / det;
	primInvC[index] = qxx / det;
	primLinX[index] = primInvA[index] * depthX + primInvB[index] * depthY;
	primLinY[index] = primInvB[index] * depthX + primInvC[index] * depthY;
	primLinH[index] = Math.max(
		0,
		depthZ - (primLinX[index] * depthX + primLinY[index] * depthY),
	);
	primBoundR2[index] = qxx + qyy;
	primBoundR[index] = Math.sqrt((qxx + qyy) / 2);

	// 地面阴影：离地越高越向 +x/+z 偏移并变小
	const falloff = Math.exp(-Math.max(0, center.y) / 34);
	const offsetX = 0.34 * falloff;
	const offsetZ = 0.13 * falloff;
	const stretch = 34 * (1 - falloff);
	primShadeX[index] = center.x + 0.34 * stretch;
	primShadeY[index] = center.z + 0.13 * stretch;
	primShadeA[index] = qa + 2 * offsetX * qb + offsetX * offsetX * qd;
	primShadeB[index] = qc + offsetX * qe + offsetZ * qb + offsetX * offsetZ * qd;
	primShadeC[index] = qf + 2 * offsetZ * qe + offsetZ * offsetZ * qd;
	{
		const mean = (primShadeA[index] + primShadeC[index]) / 2;
		const spread = Math.hypot(
			(primShadeA[index] - primShadeC[index]) / 2,
			primShadeB[index],
		);
		primShadeR[index] = Math.sqrt(
			Math.max(0, part >= PART.EAR_L ? mean + spread : mean - spread),
		);
	}
	return index;
}

/** 把骨架展开成图元：躯干、四肢、尾巴、头骨与耳朵；high 为高倍屏下的加密采样 */
export function buildPrimitives(
	skeleton: Skeleton,
	pose: SkeletonPose,
	high: boolean,
): void {
	primCount = 0;
	primSpans = [];
	const internal = skeleton._;
	const frame = internal.F;
	const up = internal.up;
	const groundY = pose.root.y;
	// 根节点的三个基向量经过压扁比例后的方向
	const axes = [
		frame.vec(vec3(1, 0, 0)),
		frame.vec(vec3(0, 1, 0)),
		frame.vec(vec3(0, 0, 1)),
	];
	const quadratic = (i: "x" | "y" | "z", j: "x" | "y" | "z"): number =>
		axes[0][i] * axes[0][j] + axes[1][i] * axes[1][j] + axes[2][i] * axes[2][j];
	const rootQ = [
		quadratic("x", "x"),
		quadratic("x", "y"),
		quadratic("x", "z"),
		quadratic("y", "y"),
		quadratic("y", "z"),
		quadratic("z", "z"),
	];
	/** 用根节点朝向的球体图元（半径 radius） */
	const addSphere = (
		part: number,
		at: Vec3,
		radius: number,
		floor: number | null,
	) => {
		const r2 = radius * radius;
		return addPrimitive(
			part,
			at,
			rootQ[0] * r2,
			rootQ[1] * r2,
			rootQ[2] * r2,
			rootQ[3] * r2,
			rootQ[4] * r2,
			rootQ[5] * r2,
			floor,
		);
	};
	const addSpan = (part: number, a: number, b: number, rim: number): void => {
		primSpans.push({ part, a, b, rim });
	};
	let rimCount = 0;
	/** 头骨图元与它的轮廓段（第一段带"头"描边） */
	const addSkullSpan = (from: number): void => {
		addSpan(PART.SKULL, from, primCount - 1, rimCount++ ? 0 : 2);
	};

	let spanStart = primCount;
	const girth = clamp((28 / Math.max(internal.sl, 8)) ** 0.25, 0.93, 1.13);
	const body = BODY_DIM;
	const pelvisR = mix(body.pelvis[0], body.pelvis[1], up) * girth;
	const midR = mix(body.mid[0], body.mid[1], up) * girth;
	const chestR = mix(body.chest[0], body.chest[1], up) * girth;
	const neckR = mix(body.neck[0], body.neck[1], up);
	const bodySegs = high ? 10 : 5;
	const neckSegs = high ? 8 : 3;
	for (let i = 0; i <= bodySegs; i++) {
		const t = i / bodySegs;
		const radius =
			(1 - t) * (1 - t) * pelvisR + 2 * t * (1 - t) * midR + t * t * chestR;
		addSphere(
			PART.BODY,
			bezier3(skeleton.pelvis, internal.mid, skeleton.chest, t),
			radius,
			groundY,
		);
	}
	for (let i = 1; i <= neckSegs; i++) {
		const t = i / neckSegs;
		addSphere(
			PART.BODY,
			bezier3(skeleton.chest, internal.neckCtl, skeleton.head, t),
			mix(chestR, neckR, Math.sqrt(t)),
			groundY,
		);
	}
	addSpan(PART.BODY, spanStart, primCount - 1, 0);
	internal.chestAt = spanStart + bodySegs;
	const legNames = ["legFL", "legFR", "legBL", "legBR"] as const;
	legNames.forEach((name, legIndex) => {
		const leg = skeleton[name];
		const hipBase = mix3(
			leg.hip,
			leg.front ? skeleton.chest : skeleton.pelvis,
			0.22,
		);
		spanStart = primCount;
		const control = vec3(
			1.7 * leg.knee.x - 0.35 * (leg.hip.x + leg.paw.x),
			1.7 * leg.knee.y - 0.35 * (leg.hip.y + leg.paw.y),
			1.7 * leg.knee.z - 0.35 * (leg.hip.z + leg.paw.z),
		);
		const upperR = leg.front
			? body.front[0]
			: mix(body.back[0]?.[0] ?? 0, body.back[0]?.[1] ?? 0, up);
		const lowerR = leg.front
			? body.front[1]
			: mix(body.back[1]?.[0] ?? 0, body.back[1]?.[1] ?? 0, up);
		const footR = body.paw;
		const legSegs = high ? 8 : 4;
		for (let i = 0; i <= legSegs; i++) {
			const t = i / legSegs;
			addSphere(
				PART.LEG_FL + legIndex,
				bezier3(hipBase, control, leg.paw, t),
				(1 - t) * (1 - t) * upperR + 2 * t * (1 - t) * lowerR + t * t * footR,
				groundY,
			);
		}
		const pawDir = frame.vec(leg.dir);
		const shadowAxis = norm3(cross3(vec3(0, 1, 0), leg.dir), vec3(1, 0, 0));
		const footAcross = frame.vec(shadowAxis);
		const footR2 = body.foot[0] ** 2;
		const midDeltaR = body.foot[1] ** 2 - footR2;
		const sideDeltaR = body.foot[2] ** 2 - footR2;
		addPrimitive(
			PART.LEG_FL + legIndex,
			leg.foot,
			rootQ[0] * footR2 +
				pawDir.x * pawDir.x * midDeltaR +
				footAcross.x * footAcross.x * sideDeltaR,
			rootQ[1] * footR2 +
				pawDir.x * pawDir.y * midDeltaR +
				footAcross.x * footAcross.y * sideDeltaR,
			rootQ[2] * footR2 +
				pawDir.x * pawDir.z * midDeltaR +
				footAcross.x * footAcross.z * sideDeltaR,
			rootQ[3] * footR2 +
				pawDir.y * pawDir.y * midDeltaR +
				footAcross.y * footAcross.y * sideDeltaR,
			rootQ[4] * footR2 +
				pawDir.y * pawDir.z * midDeltaR +
				footAcross.y * footAcross.z * sideDeltaR,
			rootQ[5] * footR2 +
				pawDir.z * pawDir.z * midDeltaR +
				footAcross.z * footAcross.z * sideDeltaR,
			groundY,
		);
		addSpan(PART.LEG_FL + legIndex, spanStart, primCount - 1, 1);
	});
	spanStart = primCount;
	const tailNodes = skeleton.tail.length - 1;
	for (let i = 0; i <= tailNodes; i++) {
		// 尾巴图元不参与贴地压扁（原引擎调用时就没有传地面高度）
		addSphere(PART.TAIL, skeleton.tail[i], internal.tr(i), null);
		if (high && i < tailNodes) {
			const p0 = skeleton.tail[Math.max(0, i - 1)];
			const p1 = skeleton.tail[i];
			const p2 = skeleton.tail[i + 1];
			const p3 = skeleton.tail[Math.min(tailNodes, i + 2)];
			addSphere(
				PART.TAIL,
				vec3(
					(9 * (p1.x + p2.x) - p0.x - p3.x) / 16,
					(9 * (p1.y + p2.y) - p0.y - p3.y) / 16,
					(9 * (p1.z + p2.z) - p0.z - p3.z) / 16,
				),
				internal.tr(i + 0.5),
				null,
			);
		}
	}
	addSpan(PART.TAIL, spanStart, primCount - 1, 1);
	const headAxes = skeleton.headAxes;
	const skull = [headAxes.x, headAxes.y, headAxes.z];
	/** 椭球图元：三个轴方向 + 三个半径 */
	const addEllipsoid = (
		part: number,
		center: Vec3,
		ax: Vec3,
		ay: Vec3,
		az: Vec3,
		rx: number,
		ry: number,
		rz: number,
	) => {
		const a2 = rx * rx;
		const b2 = ry * ry;
		const c2 = rz * rz;
		return addPrimitive(
			part,
			center,
			ax.x * ax.x * a2 + ay.x * ay.x * b2 + az.x * az.x * c2,
			ax.x * ax.y * a2 + ay.x * ay.y * b2 + az.x * az.y * c2,
			ax.x * ax.z * a2 + ay.x * ay.z * b2 + az.x * az.z * c2,
			ax.y * ax.y * a2 + ay.y * ay.y * b2 + az.y * az.y * c2,
			ax.y * ax.z * a2 + ay.y * ay.z * b2 + az.y * az.z * c2,
			ax.z * ax.z * a2 + ay.z * ay.z * b2 + az.z * az.z * c2,
		);
	};
	spanStart = primCount;
	addEllipsoid(
		PART.SKULL,
		skeleton.head,
		skull[0],
		skull[1],
		skull[2],
		26,
		20,
		21.5,
	);
	addSkullSpan(spanStart);
	const earParts: [number, number, EarPose][] = [
		[PART.EAR_L, 1, pose.earL],
		[PART.EAR_R, -1, pose.earR],
	];
	for (const [part, side, ear] of earParts) {
		spanStart = primCount;
		const segments = high ? 12 : 6;
		for (let i = 0; i < segments; i++) {
			const t = i / (segments - 1);
			const height = EAR_HEIGHT * (0.4 * t + 0.6 * t * t);
			const earFrame = earPoint(side, ear, height);
			const cosPitch = Math.cos(earFrame.a);
			const sinPitch = Math.sin(earFrame.a);
			const cosSplay = Math.cos(earFrame.b);
			const sinSplay = Math.sin(earFrame.b);
			/** 耳廓局部坐标 → 头部坐标系方向 */
			const localAxis = (x: number, y: number, z: number): Vec3 => {
				const nx = y * cosPitch - z * sinPitch;
				const ny = y * sinPitch + z * cosPitch;
				const sx = x * cosSplay - nx * sinSplay;
				const sy = x * sinSplay + nx * cosSplay;
				return vec3(
					skull[0].x * sx + skull[1].x * sy + skull[2].x * ny,
					skull[0].y * sx + skull[1].y * sy + skull[2].y * ny,
					skull[0].z * sx + skull[1].z * sy + skull[2].z * ny,
				);
			};
			addEllipsoid(
				part,
				headPoint(skeleton, earFrame.x, earFrame.y, earFrame.z),
				localAxis(1, 0, 0),
				localAxis(0, 1, 0),
				localAxis(0, 0, 1),
				earFrame.hw,
				1 + 0.03 * height,
				earFrame.th,
			);
		}
		addSpan(part, spanStart, primCount - 1, 3);
		// 耳朵后面垫一层略小的头骨，避免耳根与头骨之间出现缝隙
		spanStart = primCount - 1;
		addEllipsoid(
			PART.SKULL,
			skeleton.head,
			skull[0],
			skull[1],
			skull[2],
			0.995 * 26,
			0.995 * 20,
			0.995 * 21.5,
		);
		addSpan(part, spanStart, primCount - 1, 0);
	}
}

function mix3(a: Vec3, b: Vec3, t: number): Vec3 {
	return vec3(mix(a.x, b.x, t), mix(a.y, b.y, t), mix(a.z, b.z, t));
}

function headPoint(skeleton: Skeleton, x: number, y: number, z: number): Vec3 {
	return skeleton._.hp(x, y, z);
}

/** 在屏幕坐标 (x, y) 处从可见图元里取最大的深度；excludeMask 按位排除部位 */
export function depthAt(x: number, y: number, excludeMask: number): number {
	let best = -1e9;
	for (let i = 0; i < primCount; i++) {
		if ((excludeMask >> primPart[i]) & 1) continue;
		const dx = x - primScreenX[i];
		const dy = y - primScreenY[i];
		if (dx * dx + dy * dy > primBoundR2[i]) continue;
		const r =
			1 -
			(dx * dx * primInvA[i] +
				2 * dx * dy * primInvB[i] +
				dy * dy * primInvC[i]);
		if (r <= 0) continue;
		const depth =
			primDepth[i] +
			primLinX[i] * dx +
			primLinY[i] * dy +
			Math.sqrt(r * primLinH[i]);
		if (depth > best) best = depth;
	}
	return best;
}

// —— 距离场栅格 ——
let gridStep = 0;
let gridLeft = 0;
let gridTop = 0;
let gridCols = 0;
let gridRows = 0;
let gridCapacity = 0;
let partFields: Float32Array[] = [];
let heightField = new Float32Array(0);
let blurBackup = new Float32Array(0);
let blurScratch = new Float32Array(0);
let contourLinks = new Int32Array(0);

/** 距离场栅格状态（绘制阶段取轮廓、算边缘光时读取） */
export function getFieldState(): {
	field: Float32Array;
	backup: Float32Array;
	left: number;
	top: number;
	step: number;
	cols: number;
	rows: number;
} {
	return {
		field: heightField,
		backup: blurBackup,
		left: gridLeft,
		top: gridTop,
		step: gridStep,
		cols: gridCols,
		rows: gridRows,
	};
}

/**
 * 把两个图元的并集栅格化进 field：用 48 方向支撑函数逼近凸包的"高度"，
 * 在屏幕网格上逐格写有向距离；soft > 0 时做平滑融合（相当于圆角膨胀）。
 */
function rasterizePair(
	field: Float32Array,
	from: number,
	to: number,
	angleStep: number,
	soft: number,
	inset = 0,
): void {
	const offsetA = from * ANGLE_SAMPLES;
	const offsetB = to * ANGLE_SAMPLES;
	const limits = shadeScratch;
	for (let a = 0; a < ANGLE_SAMPLES; a += angleStep) {
		limits[a] =
			Math.max(shadeSampleDepth[offsetA + a], shadeSampleDepth[offsetB + a]) -
			inset;
	}
	const minCol = Math.max(
		0,
		Math.floor((-limits[24] - 7 - gridLeft) / gridStep),
	);
	const maxCol = Math.min(
		gridCols - 1,
		Math.ceil((limits[0] + 7 - gridLeft) / gridStep),
	);
	const minRow = Math.max(
		0,
		Math.floor((-limits[36] - 7 - gridTop) / gridStep),
	);
	const maxRow = Math.min(
		gridRows - 1,
		Math.ceil((limits[12] + 7 - gridTop) / gridStep),
	);
	const centerX = (primScreenX[from] + primScreenX[to]) / 2;
	const centerY = (primScreenY[from] + primScreenY[to]) / 2;
	const bound =
		Math.max(
			Math.sqrt(
				Math.max(primQxx[from], primQyy[from]) + Math.abs(primQxy[from]),
			),
			Math.sqrt(Math.max(primQxx[to], primQyy[to]) + Math.abs(primQxy[to])),
		) +
		Math.hypot(
			primScreenX[from] - primScreenX[to],
			primScreenY[from] - primScreenY[to],
		) /
			2 -
		inset;
	for (let row = minRow; row <= maxRow; row++) {
		const y = gridTop + row * gridStep;
		const dy2 = (y - centerY) * (y - centerY);
		for (let col = minCol; col <= maxCol; col++) {
			const x = gridLeft + col * gridStep;
			const cell = row * gridCols + col;
			const prev = field[cell];
			if (prev < -7) continue;
			const reach = bound + (prev + soft < 7 ? prev + soft : 7);
			if (reach < 0 || (x - centerX) * (x - centerX) + dy2 > reach * reach)
				continue;
			const diagA = (x + y) * Math.SQRT1_2;
			const diagB = (y - x) * Math.SQRT1_2;
			// 先找 8 个方向里支撑值最大的那个，作为最近点所在的方向
			let dirIndex = 0;
			let depth = x - limits[0];
			let candidate = diagA - limits[6];
			if (candidate > depth) {
				depth = candidate;
				dirIndex = 6;
			}
			candidate = y - limits[12];
			if (candidate > depth) {
				depth = candidate;
				dirIndex = 12;
			}
			candidate = diagB - limits[18];
			if (candidate > depth) {
				depth = candidate;
				dirIndex = 18;
			}
			candidate = -x - limits[24];
			if (candidate > depth) {
				depth = candidate;
				dirIndex = 24;
			}
			candidate = -diagA - limits[30];
			if (candidate > depth) {
				depth = candidate;
				dirIndex = 30;
			}
			candidate = -y - limits[36];
			if (candidate > depth) {
				depth = candidate;
				dirIndex = 36;
			}
			candidate = -diagB - limits[42];
			if (candidate > depth) {
				depth = candidate;
				dirIndex = 42;
			}
			if (depth > prev + soft || depth > 7) continue;
			let nextDir = dirIndex + angleStep;
			if (nextDir === ANGLE_SAMPLES) nextDir = 0;
			let nextSupport =
				x * dirCos[nextDir] + y * dirSin[nextDir] - limits[nextDir];
			let prevDir = dirIndex ? dirIndex - angleStep : ANGLE_SAMPLES - angleStep;
			let prevSupport =
				x * dirCos[prevDir] + y * dirSin[prevDir] - limits[prevDir];
			if (nextSupport > depth) {
				// 最近点偏向下一个方向：沿角度步进方向继续找
				do {
					prevSupport = depth;
					depth = nextSupport;
					dirIndex =
						dirIndex + angleStep === ANGLE_SAMPLES ? 0 : dirIndex + angleStep;
					nextDir =
						dirIndex + angleStep === ANGLE_SAMPLES ? 0 : dirIndex + angleStep;
					nextSupport =
						x * dirCos[nextDir] + y * dirSin[nextDir] - limits[nextDir];
				} while (nextSupport > depth);
			} else {
				// 否则沿反方向回退
				while (prevSupport > depth) {
					nextSupport = depth;
					depth = prevSupport;
					dirIndex = dirIndex
						? dirIndex - angleStep
						: ANGLE_SAMPLES - angleStep;
					prevDir = dirIndex ? dirIndex - angleStep : ANGLE_SAMPLES - angleStep;
					prevSupport =
						x * dirCos[prevDir] + y * dirSin[prevDir] - limits[prevDir];
				}
			}
			// 二次修正：用两侧支撑值把八角逼近的棱角磨圆
			const corner = 2 * depth - prevSupport - nextSupport;
			if (corner > 1e-6) {
				depth +=
					((nextSupport - prevSupport) * (nextSupport - prevSupport)) /
					(8 * corner);
			}
			if (soft) {
				const blend = Math.max(soft - Math.abs(depth - prev), 0) / soft;
				field[cell] = Math.min(depth, prev) - (blend * blend * soft) / 4;
			} else if (depth < prev) {
				field[cell] = depth;
			}
		}
	}
}

/** 3×3 高斯近似（1-2-1 可分离）模糊距离场，bounds 为 [x0, y0, x1, y1] 像素范围 */
function blurField(
	field: Float32Array,
	passes: number,
	bounds?: number[],
): void {
	const [x0, y0, x1, y1] = bounds ?? [0, 0, gridCols - 1, gridRows - 1];
	for (let pass = passes; pass > 0; pass--) {
		for (let row = y0; row <= y1; row++) {
			const start = row * gridCols + x0;
			const end = row * gridCols + x1;
			blurScratch[start] = field[start];
			blurScratch[end] = field[end];
			for (let i = start + 1; i < end; i++) {
				blurScratch[i] = 0.25 * (field[i - 1] + 2 * field[i] + field[i + 1]);
			}
		}
		for (let row = y0 + 1; row < y1; row++) {
			for (let i = row * gridCols + x0; i <= row * gridCols + x1; i++) {
				field[i] =
					0.25 *
					(blurScratch[i - gridCols] +
						2 * blurScratch[i] +
						blurScratch[i + gridCols]);
			}
		}
	}
}

/** Marching Squares 提取等值线：返回若干条 [x0,y0,x1,y1,...] 像素坐标折线 */
export function traceFieldContours(
	field: Float32Array,
	threshold: number,
	smoothPasses: number,
	bounds?: number[],
): number[][] {
	const cells = gridCols * gridRows;
	const contours: number[][] = [];
	contourLinks.fill(-1, 0, 2 * cells);
	const [bx0, by0, bx1, by1] = bounds ?? [0, 0, gridCols - 1, gridRows - 1];
	for (let row = by0; row < by1; row++) {
		for (let cell = row * gridCols + bx0; cell < row * gridCols + bx1; cell++) {
			const mask =
				(field[cell] < threshold ? 1 : 0) |
				(field[cell + 1] < threshold ? 2 : 0) |
				(field[cell + gridCols + 1] < threshold ? 4 : 0) |
				(field[cell + gridCols] < threshold ? 8 : 0);
			if (mask === 0 || mask === 15) continue;
			const top = 2 * cell;
			const right = 2 * (cell + 1) + 1;
			const bottom = 2 * (cell + gridCols);
			const left = 2 * cell + 1;
			switch (mask) {
				case 1:
					contourLinks[left] = top;
					break;
				case 2:
					contourLinks[top] = right;
					break;
				case 3:
					contourLinks[left] = right;
					break;
				case 4:
					contourLinks[right] = bottom;
					break;
				case 6:
					contourLinks[top] = bottom;
					break;
				case 7:
					contourLinks[left] = bottom;
					break;
				case 8:
					contourLinks[bottom] = left;
					break;
				case 9:
					contourLinks[bottom] = top;
					break;
				case 11:
					contourLinks[bottom] = right;
					break;
				case 12:
					contourLinks[right] = left;
					break;
				case 13:
					contourLinks[right] = top;
					break;
				case 14:
					contourLinks[top] = left;
					break;
				case 5:
					contourLinks[left] = top;
					contourLinks[right] = bottom;
					break;
				case 10:
					contourLinks[top] = right;
					contourLinks[bottom] = left;
					break;
			}
		}
	}
	const start = by0 * gridCols * 2;
	const end = 2 * Math.min(cells, (by1 + 1) * gridCols);
	for (let link = start; link < end; link++) {
		if (contourLinks[link] < 0) continue;
		let points: number[] = [];
		for (let cursor = link; cursor >= 0 && contourLinks[cursor] >= 0; ) {
			const cell = cursor >> 1;
			const vertical = cursor & 1;
			const value = field[cell];
			const neighbor = field[vertical ? cell + gridCols : cell + 1];
			const t = clamp((threshold - value) / (neighbor - value), 0, 1);
			const col = cell % gridCols;
			const row = (cell - col) / gridCols;
			points.push(
				gridLeft + (col + (vertical ? 0 : t)) * gridStep,
				gridTop + (row + (vertical ? t : 0)) * gridStep,
			);
			const next = contourLinks[cursor];
			contourLinks[cursor] = -1;
			cursor = next;
		}
		if (points.length < 12) continue;
		for (let pass = 0; pass < smoothPasses; pass++) {
			const len = points.length;
			const smoothed = new Array<number>(len);
			for (let i = 0; i < len; i++) {
				smoothed[i] =
					(points[(i - 2 + len) % len] +
						2 * points[i] +
						points[(i + 2) % len]) /
					4;
			}
			points = smoothed;
		}
		contours.push(points);
	}
	return contours;
}

/** 把提取出的等值线轮廓描成圆滑的二次贝塞尔路径（不填充、不描边） */
export function buildContourPath(
	ctx: CanvasRenderingContext2D,
	contours: number[][],
): void {
	ctx.beginPath();
	for (const points of contours) {
		const len = points.length;
		ctx.moveTo(
			(points[len - 2] + points[0]) / 2,
			(points[len - 1] + points[1]) / 2,
		);
		for (let i = 0; i < len; i += 2) {
			const next = (i + 2) % len;
			ctx.quadraticCurveTo(
				points[i],
				points[i + 1],
				(points[i] + points[next]) / 2,
				(points[i + 1] + points[next + 1]) / 2,
			);
		}
		ctx.closePath();
	}
}

/** 某个部位对应的栅格包围盒 [x0, y0, x1, y1] */
export function partBounds(part: number): [number, number, number, number] {
	let minX = 1e9;
	let minY = 1e9;
	let maxX = -1e9;
	let maxY = -1e9;
	for (let i = 0; i < primCount; i++) {
		if (
			primPart[i] === part ||
			(part >= PART.EAR_L && primPart[i] === PART.SKULL)
		) {
			const pad = 1.5 * primBoundR[i] + 4;
			minX = Math.min(minX, primScreenX[i] - pad);
			maxX = Math.max(maxX, primScreenX[i] + pad);
			minY = Math.min(minY, primScreenY[i] - pad);
			maxY = Math.max(maxY, primScreenY[i] + pad);
		}
	}
	return [
		Math.max(0, Math.floor((minX - gridLeft) / gridStep)),
		Math.max(0, Math.floor((minY - gridTop) / gridStep)),
		Math.min(gridCols - 1, Math.ceil((maxX - gridLeft) / gridStep)),
		Math.min(gridRows - 1, Math.ceil((maxY - gridTop) / gridStep)),
	];
}

/**
 * 计算整只猫的距离场：
 * 每个部位单独栅格化（四肢做模糊）→ 用 min 把躯干、四肢、尾巴、头与耳朵融合成一个整体场，
 * 并在耳朵根部做平滑，最后再整体模糊一次。
 */
export function computeHeightField(
	drawScale: number,
	elevationStep: number,
	skeleton: Skeleton,
	pose: SkeletonPose,
): void {
	projectPrimShadows(elevationStep);
	// 先按所有图元的投影包围盒确定栅格范围与步长
	let minX = 1e9;
	let minY = 1e9;
	let maxX = -1e9;
	let maxY = -1e9;
	for (let i = 0; i < primCount; i++) {
		const rx = Math.sqrt(primQxx[i]);
		const ry = Math.sqrt(primQyy[i]);
		minX = Math.min(minX, primScreenX[i] - rx);
		maxX = Math.max(maxX, primScreenX[i] + rx);
		minY = Math.min(minY, primScreenY[i] - ry);
		maxY = Math.max(maxY, primScreenY[i] + ry);
	}
	gridStep = drawScale > 3 ? 0.55 : clamp(3.2 / drawScale, 1, 1.25);
	gridLeft = Math.floor((minX - 7) / gridStep) * gridStep;
	gridTop = Math.floor((minY - 7) / gridStep) * gridStep;
	gridCols = Math.ceil((maxX + 7 - gridLeft) / gridStep) + 1;
	gridRows = Math.ceil((maxY + 7 - gridTop) / gridStep) + 1;
	const cells = gridCols * gridRows;
	if (cells > gridCapacity) {
		gridCapacity = Math.ceil(1.3 * cells);
		partFields = Array.from(
			{ length: 9 },
			() => new Float32Array(gridCapacity),
		);
		heightField = new Float32Array(gridCapacity);
		blurBackup = new Float32Array(gridCapacity);
		blurScratch = new Float32Array(gridCapacity);
		contourLinks = new Int32Array(2 * gridCapacity);
	}

	// 每个部位单独栅格化，段与段之间有重叠就再叠一枚
	const touched: boolean[] = [];
	for (const span of primSpans) {
		const layer = partFields[span.part];
		if (!touched[span.part]) {
			touched[span.part] = true;
			layer.fill(30, 0, cells);
		}
		const last = Math.max(span.b, span.a + 1);
		const softTail = span.rim === 1 && span.part !== PART.TAIL;
		for (let i = span.a; i < last; i++) {
			rasterizePair(
				layer,
				i,
				Math.min(i + 1, span.b),
				elevationStep,
				softTail && i === last - 1 ? 2.5 : 0,
			);
		}
	}
	// 趴下时四肢收起：躯干层再叠几段"手臂与躯干"的融合，让身体更圆润
	const groundY = pose.root.y;
	const up = skeleton._.up;
	const tuck =
		(1 - smoothstep(17, 24, pose.pelvis.y - groundY)) *
		(1 - smoothstep(0.2, 0.6, Math.abs(pose.root.roll)));
	if (tuck > 0.02) {
		const footSpans = primSpans
			.filter((span) => span.rim === 1 && span.part !== PART.TAIL)
			.map((span) => ({
				index: span.b,
				up: Math.max(0, primWorldY[span.b] - groundY - 5),
			}));
		for (let i = 0; i < 4; i++) {
			for (let j = i + 1; j < 4; j++) {
				rasterizePair(
					partFields[PART.BODY],
					footSpans[i].index,
					footSpans[j].index,
					elevationStep,
					0,
					14 * (1 - tuck) + 1.2 * Math.max(footSpans[i].up, footSpans[j].up),
				);
			}
			if (i < 2 && up > 0.05) {
				rasterizePair(
					partFields[PART.BODY],
					skeleton._.chestAt,
					footSpans[i].index,
					elevationStep,
					0,
					14 * (1 - tuck * up) + 1.2 * footSpans[i].up,
				);
			}
		}
	}
	const legSoften = 0.5 + 4.5 * (1 - tuck);
	const bodyLayer = partFields[PART.BODY];
	/** 平滑取小：让两段距离在相交处圆滑过渡 */
	const smoothMin = (a: number, b: number, radius: number): number => {
		const k = radius - Math.abs(a - b);
		return Math.min(a, b) - (k > 0 ? (k * k) / radius / 4 : 0);
	};
	const blurPasses = (px: number): number =>
		Math.round((2 * px * px) / (gridStep * gridStep));
	for (let part = 1; part <= 4; part++) {
		if (touched[part]) {
			blurField(partFields[part], blurPasses(1.1), partBounds(part));
		}
	}
	const skullLayer = partFields[PART.SKULL];
	const earLLayer = partFields[PART.EAR_L];
	const earRLayer = partFields[PART.EAR_R];
	const tailLayer = partFields[PART.TAIL];
	for (let i = 0; i < cells; i++) {
		const body = bodyLayer[i];
		let merged = smoothMin(body, skullLayer[i], 4);
		for (let part = 1; part <= 4; part++) {
			const legValue = smoothMin(body, partFields[part][i], legSoften);
			if (legValue < merged) merged = legValue;
		}
		heightField[i] = Math.min(
			merged,
			smoothMin(skullLayer[i], Math.min(earLLayer[i], earRLayer[i]), EAR_MELT),
		);
	}
	blurBackup.set(heightField.subarray(0, cells));
	blurField(heightField, blurPasses(1.7));
	// 耳尖附近恢复一点清晰度
	const earLTip = projectPoint(skeleton.earL.tip);
	const earRTip = projectPoint(skeleton.earR.tip);
	for (let row = 0, index = 0; row < gridRows; row++) {
		for (let col = 0; col < gridCols; col++, index++) {
			const x = gridLeft + col * gridStep;
			const y = gridTop + row * gridStep;
			const dL =
				(x - earLTip.x) * (x - earLTip.x) + (y - earLTip.y) * (y - earLTip.y);
			const dR =
				(x - earRTip.x) * (x - earRTip.x) + (y - earRTip.y) * (y - earRTip.y);
			const near = Math.min(dL, dR);
			if (near < 144) {
				heightField[index] = mix(
					blurBackup[index],
					heightField[index],
					smoothstep(4, 12, Math.sqrt(near)),
				);
			}
			heightField[index] = smoothMin(heightField[index], tailLayer[index], 5);
		}
	}
	blurField(heightField, 1);
}

/** 计算每个图元沿 48 个方向的地面投影支撑点（阴影与轮廓外扩用） */
export function projectPrimShadows(angleStep: number): void {
	for (let i = 0; i < primCount; i++) {
		const qxx = primQxx[i];
		const qxy = primQxy[i];
		const qyy = primQyy[i];
		const cx = primScreenX[i];
		const cy = primScreenY[i];
		const base = i * ANGLE_SAMPLES;
		for (let a = 0; a < ANGLE_SAMPLES; a += angleStep) {
			const cos = dirCos[a];
			const sin = dirSin[a];
			const ax = qxx * cos + qxy * sin;
			const ay = qxy * cos + qyy * sin;
			const support = Math.sqrt(ax * cos + ay * sin);
			shadeSampleX[base + a] = cx + ax / support;
			shadeSampleY[base + a] = cy + ay / support;
			shadeSampleDepth[base + a] = cx * cos + cy * sin + support;
		}
	}
}
