/**
 * 黑猫主绘制入口：解算骨架 → 展开软体元 → 距离场求轮廓 → 逐层绘制
 * （地面阴影、后层特效、贴纸描边与毛色、五官与加载转圈、边缘光、前层特效）。
 * 只保留博客使用的黑猫路径（不含橘猫条纹、自定义动物钩子与调试骨架）。
 */
import { clamp, mix, smoothstep } from "./math";
import {
	buildContourPath,
	buildPrimitives,
	computeHeightField,
	depthAt,
	getFieldState,
	getPrimState,
	PART,
	partBounds,
	traceFieldContours,
} from "./rig-field";
import { drawFx } from "./rig-fx";
import { COLORS, faceDecal, strokeFacePath } from "./rig-paint";
import {
	COS_ELEV,
	OUTLINE_WIDTH,
	projectPoint,
	SIN_ELEV,
	type Skeleton,
	solveSkeleton,
} from "./rig-solve";

export interface RigDrawOptions {
	x?: number;
	y?: number;
	scale?: number;
	view?: [number, number, number, number];
	shadow?: boolean;
	outline?: boolean;
	rim?: boolean;
	fx?: boolean;
}

interface CatStyle {
	dim: {
		eyeAz: number;
		eyeEl: number;
		eyeR: number;
		eyeW: number;
		spinEl: number;
		spinR: number;
		spokeL: number;
		spokeW: number;
		outline: number;
	};
	fur: string;
	eye: string;
	lid: string;
	mouth: string;
	spin: [number[], number[]];
}

const BLACK: CatStyle = {
	dim: {
		eyeAz: 0.485,
		eyeEl: 0.12,
		eyeR: 5.6,
		eyeW: 1.5,
		spinEl: 0.99,
		spinR: 7.4,
		spokeL: 5.4,
		spokeW: 3.5,
		outline: OUTLINE_WIDTH,
	},
	fur: COLORS.ink,
	eye: COLORS.amber,
	lid: COLORS.amber,
	mouth: "#A32A38",
	spin: [
		[255, 255, 255],
		[62, 62, 62],
	],
};

/** 画黑猫：返回解算后的骨架（供调用方读取头/脚等位置）。opts 与旧引擎一致 */
export function drawRig(
	ctx: CanvasRenderingContext2D,
	pose: Parameters<typeof solveSkeleton>[0] & {
		eyes: {
			open: number;
			lookX?: number;
			lookY?: number;
			happy?: number;
			dizzy?: number;
			phase?: number;
		};
		mouth: { open: number };
		spinner: { alpha?: number; phase?: number };
		shadow: { alpha: number; scale?: number };
		tail: Parameters<typeof solveSkeleton>[0]["tail"];
	},
	options: RigDrawOptions = {},
): Skeleton {
	const opts = options;
	const scale = opts.scale || 1;
	let drawScale = scale;
	if (ctx.getTransform) {
		const m = ctx.getTransform();
		drawScale *= Math.hypot(m.a, m.b) || 1;
	}
	const highDetail = drawScale > 3;
	const elevationStep = highDetail ? 1 : 2;
	const skeleton = solveSkeleton(pose);
	buildPrimitives(skeleton, pose, false);
	ctx.save();
	ctx.translate(opts.x || 0, opts.y || 0);
	ctx.scale(scale, scale);

	if (opts.shadow !== false) drawShadow(ctx, pose, highDetail);
	if (opts.fx !== false) {
		drawFx(ctx, pose, { layer: "back" }, skeleton);
	}
	if (highDetail) buildPrimitives(skeleton, pose, true);
	computeHeightField(drawScale, elevationStep, skeleton, pose);
	const fieldState = getFieldState();
	if (opts.outline !== false) {
		ctx.fillStyle = COLORS.sticker;
		buildContourPath(
			ctx,
			traceFieldContours(fieldState.field, BLACK.dim.outline, 6),
		);
		ctx.fill();
	}
	ctx.fillStyle = BLACK.fur;
	buildContourPath(ctx, traceFieldContours(fieldState.field, 0, 1));
	ctx.fill();

	drawFace(ctx, skeleton, pose, drawScale, highDetail);

	// —— 边缘光：沿轮廓内侧画一圈浅色描边，只在迎光侧出现 ——
	if (opts.rim !== false) {
		drawRimLight(ctx, drawScale, skeleton);
	}

	if (opts.fx !== false) {
		const view = opts.view;
		drawFx(
			ctx,
			pose,
			{
				layer: "front",
				view: view && [
					(view[0] - (opts.x || 0)) / scale,
					(view[1] - (opts.y || 0)) / scale,
					(view[2] - (opts.x || 0)) / scale,
					(view[3] - (opts.y || 0)) / scale,
				],
			},
			skeleton,
		);
	}
	ctx.restore();
	return skeleton;
}

/** 地面阴影：把投影椭圆的支撑点沿 8 个角度偏移叠出软阴影（多层 alpha 相加） */
function drawShadow(
	ctx: CanvasRenderingContext2D,
	pose: {
		root: { x: number; z: number };
		shadow: { alpha: number; scale?: number };
	},
	highDetail: boolean,
): void {
	const alpha = 0.16 * clamp(pose.shadow.alpha, 0, 1);
	if (alpha <= 0.002) return;
	const scale = pose.shadow.scale == null ? 1 : pose.shadow.scale;
	const layers = highDetail ? 11 : 8;
	const rootX = pose.root.x;
	const rootZ = pose.root.z;
	const prims = getPrimState();
	const sinE = SIN_ELEV;
	ctx.save();
	ctx.transform(1, 0, 0, sinE, 0, 0);
	for (let i = 0; i < prims.count; i++) {
		const base = i * 48;
		const cx = rootX + (prims.shadeX[i] - rootX) * scale;
		const cy = rootZ + (prims.shadeY[i] - rootZ) * scale;
		const sxx = prims.shadeA[i] * scale * scale;
		const sxy = prims.shadeB[i] * scale * scale;
		const syy = prims.shadeC[i] * scale * scale;
		for (let a = 0; a < 48; a += 4) {
			const cos = COS_TABLE[a];
			const sin = SIN_TABLE[a];
			const ax = sxx * cos + sxy * sin;
			const ay = sxy * cos + syy * sin;
			const support = Math.sqrt(ax * cos + ay * sin);
			prims.sampleX[base + a] = cx + ax / support;
			prims.sampleY[base + a] = cy + ay / support;
			prims.sampleDepth[base + a] = cx * cos + cy * sin + support;
			prims.sampleRadius[base + a] = 0.95 * support;
		}
	}
	ctx.fillStyle =
		"rgba(" +
		COLORS.shadow +
		"," +
		(1 - (1 - alpha) ** (1 / layers)).toFixed(5) +
		")";
	for (let layer = 0; layer < layers; layer++) {
		const spread = mix(-4.5, 4.5, layer / (layers - 1));
		ctx.beginPath();
		for (const span of prims.spans) {
			const step =
				span.part >= PART.EAR_L && span.b > span.a
					? span.b - span.a
					: span.a === span.b
						? 1
						: span.part === PART.TAIL
							? 2
							: 1;
			const last = Math.max(span.b, span.a + 1);
			for (let i = span.a; i < last; i += step) {
				const end = Math.min(i + step, span.b);
				const baseA = i * 48;
				const baseB = end * 48;
				// 越高的部位影子越向外偏
				const reachA = spread * (0.55 + Math.max(0, prims.worldY[i]) / 38);
				const reachB = spread * (0.55 + Math.max(0, prims.worldY[end]) / 38);
				if (reachA < -prims.shadeR[i] && reachB < -prims.shadeR[end]) {
					continue;
				}
				for (let a = 0; a < 48; a += 4) {
					const cos = COS_TABLE[a];
					const sin = SIN_TABLE[a];
					const depthA = prims.sampleDepth[baseA + a];
					const depthB = prims.sampleDepth[baseB + a];
					const liftA = Math.max(reachA, -prims.sampleRadius[baseA + a]);
					const liftB = Math.max(reachB, -prims.sampleRadius[baseB + a]);
					const useA = depthA + liftA >= depthB + liftB;
					const index = (useA ? baseA : baseB) + a;
					const lift = useA ? liftA : liftB;
					const px = prims.sampleX[index] + cos * lift;
					const py = prims.sampleY[index] + sin * lift;
					if (a) ctx.lineTo(px, py);
					else ctx.moveTo(px, py);
				}
				ctx.closePath();
			}
		}
		ctx.fill();
	}
	ctx.restore();
}

/** 48 个方向的余弦 / 正弦表（与 rig-field 的一致，阴影采样每 4 个方向取一次） */
const COS_TABLE = new Float64Array(48);
const SIN_TABLE = new Float64Array(48);
for (let i = 0; i < 48; i++) {
	COS_TABLE[i] = Math.cos((i / 48) * Math.PI * 2);
	SIN_TABLE[i] = Math.sin((i / 48) * Math.PI * 2);
}

type FacePose = Parameters<typeof drawRig>[1];

/** 五官：眼睛（含闭眼、开心眯眯眼、眩晕转圈）→ 嘴 → 额头加载转圈 */
function drawFace(
	ctx: CanvasRenderingContext2D,
	skeleton: Skeleton,
	pose: FacePose,
	drawScale: number,
	highDetail: boolean,
): void {
	const eyes = pose.eyes;
	const eyeAz = BLACK.dim.eyeAz;
	const minWidth = 0.95 / drawScale;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	const baseAlpha = ctx.globalAlpha;
	const open = clamp(eyes.open, 0, 1.25);
	const happy = clamp(eyes.happy || 0, 0, 1);
	const dizzy = clamp(eyes.dizzy || 0, 0, 1);
	for (const side of [1, -1]) {
		const decal = faceDecal(
			skeleton,
			side * eyeAz + 0.09 * clamp(eyes.lookX || 0, -1, 1),
			BLACK.dim.eyeEl + 0.09 * clamp(eyes.lookY || 0, -1, 1),
		);
		const facing = smoothstep(0.08, 0.26, decal(0, 0).f);
		if (facing <= 0) continue;
		ctx.globalAlpha = baseAlpha * facing;
		const points: { u: number; v: number; f: number; ok: boolean }[] = [];
		const squint = Math.max(happy, 1 - smoothstep(0.3, 0.55, open));
		ctx.strokeStyle = dizzy > 0.5 || squint > 0.5 ? BLACK.lid : BLACK.eye;
		if (dizzy > 0.5) {
			// 眩晕：螺旋线
			const segments = highDetail ? 44 : 30;
			const spin = (eyes.phase || 0) * side;
			const radius = BLACK.dim.eyeR + 0.5;
			for (let i = 0; i <= segments; i++) {
				const t = i / segments;
				const angle = t * Math.PI * 2 * 2.15 + spin;
				const r = radius * (0.06 + 0.94 * t);
				points.push(decal(Math.cos(angle) * r * side, Math.sin(angle) * r));
			}
			strokeFacePath(ctx, points, false, 0.92 * BLACK.dim.eyeW, minWidth);
			continue;
		}
		const eyeR = BLACK.dim.eyeR * mix(1, 0.75, 2 * dizzy);
		const segments = highDetail ? 40 : 26;
		const clampedOpen = Math.min(open, 1);
		let lidTop =
			clampedOpen > 0.12
				? mix(0.3, 1, (clampedOpen - 0.12) / 0.88)
				: mix(-0.5, 0.3, clampedOpen / 0.12);
		let lidBottom = mix(-0.5, -1, Math.min(1, clampedOpen / 0.3));
		const lidBend =
			0.16 *
			smoothstep(0, 0.3, clampedOpen) *
			(1 - smoothstep(0.45, 0.95, clampedOpen)) *
			(1 - happy) *
			side;
		if (open > 1) {
			lidTop = open;
			lidBottom = -open;
		}
		lidTop = mix(lidTop, 0.62, happy);
		lidBottom = mix(lidBottom, 0.62, happy);
		const centerY = mix(mix(1.2, 0, clampedOpen), -2, happy);
		for (let i = 0; i < segments; i++) {
			const angle = (i / segments) * Math.PI * 2;
			const sinA = Math.sin(angle);
			points.push(
				decal(
					Math.cos(angle) *
						eyeR *
						mix(1, 1.04, Math.max(happy, 1 - clampedOpen)),
					centerY +
						eyeR *
							((sinA > 0 ? lidTop * sinA : -lidBottom * sinA) -
								(sinA > 0 ? lidBend * Math.cos(angle) * sinA : 0)),
				),
			);
		}
		strokeFacePath(
			ctx,
			points,
			true,
			BLACK.dim.eyeW * mix(1, 1.12, happy),
			minWidth,
		);
	}
	ctx.globalAlpha = baseAlpha;

	// —— 嘴：张开的椭圆口腔 + 粉色舌头 + 两颗小虎牙 ——
	const mouthOpen = clamp(pose.mouth?.open ?? 0, 0, 1.15);
	if (mouthOpen > 0.03) {
		const decal = faceDecal(skeleton, 0, -0.3, 0.6);
		const facing = smoothstep(0.06, 0.24, decal(0, 0).f);
		const halfW = mix(2.8, 8, Math.sqrt(Math.min(1, mouthOpen)));
		const depth = 12.5 * mouthOpen;
		const fillPoly = (pts: [number, number][], color: string): void => {
			const mapped = pts.map(([x, y]) => decal(x, y)).filter((p) => p.ok);
			if (mapped.length < 3) return;
			ctx.fillStyle = color;
			ctx.beginPath();
			mapped.forEach((p, i) => {
				if (i) ctx.lineTo(p.u, p.v);
				else ctx.moveTo(p.u, p.v);
			});
			ctx.closePath();
			ctx.fill();
		};
		const topY = 3.2;
		const profile = (angle: number, scaleY: number): [number, number] => {
			const sinA = Math.sin(angle);
			return [
				Math.cos(angle) *
					halfW *
					scaleY *
					(sinA < 0 ? 1 - 0.1 * sinA * sinA : 1),
				topY -
					1.6 * mouthOpen +
					sinA * (sinA > 0 ? 2.2 * mouthOpen : depth) * scaleY,
			];
		};
		const segments = highDetail ? 36 : 22;
		const angles = Array.from(
			{ length: segments },
			(_, i) => (i / segments) * Math.PI * 2,
		);
		if (facing > 0) {
			ctx.globalAlpha = baseAlpha * facing;
			fillPoly(
				angles.map((a) => profile(a, 1)),
				BLACK.mouth,
			);
			fillPoly(
				angles.map((a) => {
					const sinA = Math.sin(a);
					return [
						Math.cos(a) * halfW * 0.62,
						topY -
							1.6 * mouthOpen -
							0.72 * depth +
							sinA * depth * (sinA > 0 ? 0.26 : 0.2),
					];
				}),
				"#F2878C",
			);
			if (mouthOpen > 0.35) {
				for (const side of [1, -1]) {
					fillPoly(
						[
							[side * halfW * 0.74, topY - 0.5 * mouthOpen],
							[side * halfW * 0.34, topY + 0.3 * mouthOpen],
							[side * halfW * 0.52, topY - 4.2 * mouthOpen],
						],
						"#FFFFFF",
					);
				}
			}
			ctx.globalAlpha = baseAlpha;
		}
	}

	// —— 加载转圈：切页时额头上的八根辐条 ——
	const spinner = pose.spinner;
	const spinnerAlpha =
		clamp(spinner.alpha || 0, 0, 1) *
		smoothstep(
			-0.5,
			-0.15,
			skeleton.headAxes.z.y * SIN_ELEV + skeleton.headAxes.z.z * COS_ELEV,
		);
	if (spinnerAlpha > 0.01) {
		const decal = faceDecal(skeleton, 0, BLACK.dim.spinEl, 5);
		const spinRadius = BLACK.dim.spinR;
		const bladeHalf = (BLACK.dim.spokeL - BLACK.dim.spokeW) / 2;
		const bladeHalfWidth = BLACK.dim.spokeW / 2;
		const spin = (((spinner.phase || 0) % 1) + 1) % 1;
		for (let i = 0; i < 8; i++) {
			const angle = (i / 8) * Math.PI * 2;
			const sinA = Math.sin(angle);
			const cosA = Math.cos(angle);
			const toFace = (u: number, v: number) =>
				decal(-sinA * u - cosA * v, cosA * u - sinA * v);
			const centerPoint = toFace(spinRadius, 0);
			const visibility = centerPoint.ok
				? smoothstep(0.16, 0.42, centerPoint.f)
				: 0;
			if (visibility < 0.02) continue;
			const phase = smoothstep(0.12, 0.98, (((spin - i / 8) % 1) + 1) % 1);
			const rgb = [0, 1, 2].map((c) =>
				Math.round(mix(BLACK.spin[0][c], BLACK.spin[1][c], phase)),
			);
			ctx.fillStyle = `rgba(${rgb.join(",")},${spinnerAlpha * visibility})`;
			ctx.beginPath();
			for (let j = 0; j < 14; j++) {
				const dir = j < 7 ? 1 : -1;
				const arc =
					((j % 7) / 6) * Math.PI - Math.PI / 2 + (dir < 0 ? Math.PI : 0);
				const pt = toFace(
					spinRadius + dir * bladeHalf + Math.cos(arc) * bladeHalfWidth,
					Math.sin(arc) * bladeHalfWidth,
				);
				if (j) ctx.lineTo(pt.u, pt.v);
				else ctx.moveTo(pt.u, pt.v);
			}
			ctx.closePath();
			ctx.fill();
		}
	}
}

/** 边缘光：在距离场轮廓上找出迎光且没被自身遮挡的弧段，柔化后填成浅色描边 */
function drawRimLight(
	ctx: CanvasRenderingContext2D,
	drawScale: number,
	skeleton: Skeleton,
): void {
	const minWidth = Math.max(0.85, 1 / drawScale);
	ctx.fillStyle = COLORS.rim;
	ctx.beginPath();
	const prims = getPrimState();
	const fieldState = getFieldState();
	const field = fieldState.field;
	for (const span of prims.spans) {
		if (!span.rim) continue;
		const rimType = span.rim;
		const partMask = 1 << span.part;
		const avoidMask =
			rimType === 1
				? partMask
				: rimType === 2
					? partMask | (1 << PART.EAR_L) | (1 << PART.EAR_R)
					: 64 | partMask;
		const featherIn = rimType === 3 ? 5 : rimType === 2 ? 0.8 : 0.6;
		const featherOut = rimType === 3 ? 14 : rimType === 2 ? 5 : 3.6;
		const tip =
			rimType === 3
				? projectPoint(skeleton[span.part === PART.EAR_L ? "earL" : "earR"].tip)
				: null;
		const partField = prims.partFields[span.part];
		if (!partField) continue;
		for (const contour of traceFieldContours(
			partField,
			0,
			3,
			partBounds(span.part),
		)) {
			const count = contour.length / 2;
			let acc = new Float32Array(count);
			const normalX = new Float32Array(count);
			const normalY = new Float32Array(count);
			let any = false;
			for (let i = 0; i < count; i++) {
				const prev = (i - 2 + count) % count;
				const next = (i + 2) % count;
				const dx = contour[2 * next] - contour[2 * prev];
				const dy = contour[2 * next + 1] - contour[2 * prev + 1];
				const len = Math.hypot(dx, dy) || 1;
				normalX[i] = dy / len;
				normalY[i] = -dx / len;
				const x = contour[2 * i];
				const y = contour[2 * i + 1];
				let depthSum = 0;
				let weightSum = 0;
				for (let p = span.a; p <= span.b; p++) {
					const ddx = x - prims.screenX[p];
					const ddy = y - prims.screenY[p];
					const dist = Math.sqrt(ddx * ddx + ddy * ddy) - prims.boundR[p];
					if (dist > 12) continue;
					const weight = dist > 0 ? Math.exp(-dist / 1.5) : 1;
					depthSum +=
						weight *
						(prims.depth[p] + prims.linX[p] * ddx + prims.linY[p] * ddy);
					weightSum += weight;
				}
				if (weightSum < 1e-9) continue;
				depthSum /= weightSum;
				// 取轮廓外侧 0.6 处的深度做遮挡判断，并读取距离场判断迎光强度
				const outsideDepth = depthAt(
					x + 0.6 * normalX[i],
					y + 0.6 * normalY[i],
					avoidMask,
				);
				const fieldX = clamp(
					Math.round((x - fieldState.left) / fieldState.step),
					0,
					fieldState.cols - 1,
				);
				const fieldY = clamp(
					Math.round((y - fieldState.top) / fieldState.step),
					0,
					fieldState.rows - 1,
				);
				const shade = -field[fieldY * fieldState.cols + fieldX];
				if (outsideDepth > -1e8 && outsideDepth < depthSum + 0.4) {
					acc[i] =
						smoothstep(featherIn, featherOut, depthSum - outsideDepth) *
						smoothstep(0.8, 2.6, shade) *
						(tip ? 1 - smoothstep(7, 15, Math.hypot(x - tip.x, y - tip.y)) : 1);
					if (acc[i] > 0) any = true;
				}
			}
			if (!any) continue;
			const blurRadius = Math.max(1, Math.round(2.6 / fieldState.step));
			const blurPass = (combine: (a: number, b: number) => number): void => {
				const next = new Float32Array(count);
				for (let i = 0; i < count; i++) {
					let value = acc[i];
					for (let k = -blurRadius; k <= blurRadius; k++) {
						value = combine(value, acc[(i + k + count) % count]);
					}
					next[i] = value;
				}
				acc = next;
			};
			blurPass(Math.max);
			blurPass(Math.min);
			blurPass(Math.min);
			blurPass(Math.max);
			for (let pass = 0; pass < 2; pass++) {
				const next = new Float32Array(count);
				for (let i = 0; i < count; i++) {
					let sum = 0;
					for (let k = -blurRadius; k <= blurRadius; k++) {
						sum += acc[(i + k + count) % count];
					}
					next[i] = sum / (2 * blurRadius + 1);
				}
				acc = next;
			}
			let start = 0;
			while (start < count && acc[start] > 0.04) start++;
			if (start === count) start = 0;
			for (let i = 0; i < count; ) {
				if (acc[(start + i) % count] <= 0.04) {
					i++;
					continue;
				}
				let end = i;
				let arcLen = 0;
				let peak = 0;
				while (end < count && acc[(start + end) % count] > 0.04) {
					const cell = (start + end) % count;
					const cellNext = (cell + 1) % count;
					arcLen += Math.hypot(
						contour[2 * cellNext] - contour[2 * cell],
						contour[2 * cellNext + 1] - contour[2 * cell + 1],
					);
					peak = Math.max(peak, acc[cell]);
					end++;
				}
				if (arcLen > 9 && peak > 0.45) {
					for (let j = i; j < end; j++) {
						const cell = (start + j) % count;
						if (j === i) ctx.moveTo(contour[2 * cell], contour[2 * cell + 1]);
						else ctx.lineTo(contour[2 * cell], contour[2 * cell + 1]);
					}
					for (let j = end - 1; j >= i; j--) {
						const cell = (start + j) % count;
						const push = acc[cell] * minWidth;
						ctx.lineTo(
							contour[2 * cell] - normalX[cell] * push,
							contour[2 * cell + 1] - normalY[cell] * push,
						);
					}
					ctx.closePath();
				}
				i = end;
			}
		}
	}
	ctx.fill();
}

export { projectPoint };
