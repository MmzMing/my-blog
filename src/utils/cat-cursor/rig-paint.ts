/**
 * 贴纸描边、脸部贴花与「喵」气泡：把骨架上的表情元素投到屏幕并画成粗描边卡通风格。
 */
import { clamp, mix, norm3, smoothstep, vec3 } from "./math";
import { depthAt } from "./rig-field";
import {
	COS_ELEV,
	HEAD_SCALE,
	projectPoint,
	SIN_ELEV,
	SKULL_RADII,
	type Skeleton,
} from "./rig-solve";

/** 全站统一的配色（黑猫） */
export const COLORS = {
	ink: "#050505",
	sticker: "#F6F6F3",
	rim: "#414141",
	amber: "#EAB73C",
	grey: "#8d8d8d",
	shadow: "0,0,0",
} as const;

/** 贴纸描边：先画 2.6 特宽白边，再填色，再叠自定义描边 */
export function stickerStroke(
	ctx: CanvasRenderingContext2D,
	path: () => void,
	fill: string | null,
	strokeColor: string | null,
	strokeWidth: number,
): void {
	ctx.lineJoin = ctx.lineCap = "round";
	ctx.strokeStyle = COLORS.sticker;
	ctx.lineWidth = (strokeColor ? strokeWidth : 0) + 2.6;
	path();
	ctx.stroke();
	if (fill) {
		ctx.fillStyle = fill;
		path();
		ctx.fill();
	}
	if (strokeColor) {
		ctx.strokeStyle = strokeColor;
		ctx.lineWidth = strokeWidth;
		path();
		ctx.stroke();
	}
}

export interface FaceAnchor {
	u: number;
	v: number;
	/** 朝向镜头的程度（>0.06 才认为可见） */
	f: number;
	ok: boolean;
}

/**
 * 脸部贴花：把头部当成椭球，用 (方位角 yaw、俯仰 pitch) 在椭球面上取点，
 * 返回一个把贴花局部坐标 (du, dv) 映射到屏幕并判断可见性的函数。
 */
export function faceDecal(
	skeleton: Skeleton,
	yaw: number,
	pitch: number,
	depthBias = 0.3,
): (du: number, dv: number) => FaceAnchor {
	const radii = SKULL_RADII;
	const toHead = skeleton._.hp;
	const axes = skeleton.headAxes;
	const sinYaw = Math.sin(yaw);
	const sinPitch = Math.sin(pitch);
	const cosYaw = Math.cos(yaw);
	const cosPitch = Math.cos(pitch);
	const sx = sinYaw * cosPitch;
	const sy = sinPitch;
	const sz = cosYaw * cosPitch;
	const inv =
		1 /
		Math.sqrt(
			(sx / radii[0]) ** 2 + (sy / radii[1]) ** 2 + (sz / radii[2]) ** 2,
		);
	const px = sx * inv;
	const py = sy * inv;
	const pz = sz * inv;
	const normal = norm3(
		vec3(px / radii[0] ** 2, py / radii[1] ** 2, pz / radii[2] ** 2),
	);
	const tangentRight = norm3(vec3(normal.z, 0, -normal.x), vec3(1, 0, 0));
	const tangentUp = {
		x: normal.y * tangentRight.z - normal.z * tangentRight.y,
		y: normal.z * tangentRight.x - normal.x * tangentRight.z,
		z: normal.x * tangentRight.y - normal.y * tangentRight.x,
	};
	return (du: number, dv: number): FaceAnchor => {
		let x = px + tangentRight.x * du + tangentUp.x * dv;
		let y = py + tangentRight.y * du + tangentUp.y * dv;
		let z = pz + tangentRight.z * du + tangentUp.z * dv;
		const scale =
			1 /
			Math.sqrt(
				(x / radii[0]) ** 2 + (y / radii[1]) ** 2 + (z / radii[2]) ** 2,
			);
		x *= scale;
		y *= scale;
		z *= scale;
		const nx = x / radii[0] ** 2;
		const ny = y / radii[1] ** 2;
		const nz = z / radii[2] ** 2;
		const nLen = Math.hypot(nx, ny, nz);
		const worldNy = axes.x.y * nx + axes.y.y * ny + axes.z.y * nz;
		const worldNz = axes.x.z * nx + axes.y.z * ny + axes.z.z * nz;
		const world = toHead(x, y, z);
		const facing =
			(worldNy * SIN_ELEV + worldNz * COS_ELEV) / nLen / HEAD_SCALE;
		const sx2 = world.x;
		const sy2 = world.z * SIN_ELEV - world.y * COS_ELEV;
		const depth = world.z * COS_ELEV + world.y * SIN_ELEV;
		return {
			u: sx2,
			v: sy2,
			f: facing,
			ok: facing > 0.06 && depthAt(sx2, sy2, 64) < depth + depthBias,
		};
	};
}

/** 把贴花采样点描成线条（眼睛外轮廓、加载转圈等） */
export function strokeFacePath(
	ctx: CanvasRenderingContext2D,
	points: FaceAnchor[],
	closed: boolean,
	lineScale: number,
	minWidth: number,
): void {
	const total = points.length;
	let sum = 0;
	let visible = 0;
	for (const p of points) {
		if (p.ok) {
			sum += p.f;
			visible++;
		}
	}
	if (visible < 2) return;
	ctx.lineWidth = Math.max(
		minWidth,
		lineScale * (0.45 + 0.55 * clamp((sum / visible) * 1.15, 0, 1)),
	);
	ctx.beginPath();
	if (closed && visible === total) {
		points.forEach((p, i) => {
			if (i) ctx.lineTo(p.u, p.v);
			else ctx.moveTo(p.u, p.v);
		});
		ctx.closePath();
	} else {
		let start = 0;
		if (closed) {
			while (points[start].ok) start++;
		}
		let drawing = false;
		for (let i = 0; i < total; i++) {
			const p = points[(start + i) % total];
			if (p.ok) {
				if (drawing) ctx.lineTo(p.u, p.v);
				else ctx.moveTo(p.u, p.v);
				drawing = true;
			} else {
				drawing = false;
			}
		}
	}
	ctx.stroke();
}

/** 手绘墨线：沿折线按宽度函数填充成带圆头的笔画（喵字用） */
export function inkLine(
	ctx: CanvasRenderingContext2D,
	points: [number, number][],
	widthAt: (t: number) => number,
): void {
	const len = points.length;
	const left: [number, number][] = [];
	const right: [number, number][] = [];
	points.forEach((p, i) => {
		const prev = points[Math.max(0, i - 1)];
		const next = points[Math.min(len - 1, i + 1)];
		const norm = Math.hypot(next[0] - prev[0], next[1] - prev[1]) || 1;
		const half = widthAt(i / (len - 1)) / 2;
		const nx = (-(next[1] - prev[1]) / norm) * half;
		const ny = ((next[0] - prev[0]) / norm) * half;
		left.push([p[0] + nx, p[1] + ny]);
		right.push([p[0] - nx, p[1] - ny]);
	});
	ctx.beginPath();
	left.concat(right.reverse()).forEach((p, i) => {
		if (i) ctx.lineTo(p[0], p[1]);
		else ctx.moveTo(p[0], p[1]);
	});
	ctx.closePath();
	ctx.fill();
	for (const [p, end] of [
		[points[0], 0],
		[points[len - 1], 1],
	] as const) {
		ctx.beginPath();
		ctx.arc(p[0], p[1], widthAt(end) / 2, 0, Math.PI * 2);
		ctx.fill();
	}
}

/** 手写体 "MEOW!" 的笔画采样点：[笔宽, 每条线为若干 [x, y]] */
const GLYPHS: Record<string, [number, [number, number][][]]> = {
	M: [
		10.6,
		[
			[
				[0.2, 10.3],
				[0.9, 0.1],
				[4.7, 6.6],
				[8.5, -0.3],
				[9.5, 10],
			],
		],
	],
	E: [
		6.6,
		[
			[
				[6.3, 0.2],
				[0.5, 0],
				[0, 9.8],
				[6.6, 10.1],
			],
			[
				[-0.3, 5.1],
				[5.3, 4.6],
			],
		],
	],
	O: [
		9.4,
		[
			[
				[5.4, -0.2],
				[1.5, 0.9],
				[-0.1, 5.2],
				[1.8, 9.4],
				[5.2, 10.1],
				[8.8, 8],
				[9.3, 4],
				[7.3, 0.6],
				[4, 0.1],
			],
		],
	],
	W: [
		12,
		[
			[
				[0, -0.2],
				[2.8, 10.1],
				[6, 2.6],
				[8.9, 9.8],
				[12.1, -0.6],
			],
		],
	],
	"!": [
		1.2,
		[
			[
				[0.9, -0.9],
				[0.4, 6.3],
			],
			[
				[0.1, 9.7],
				[0.4, 10],
			],
		],
	],
};

/** 每个字的基线抬起量与倾斜角 */
const LETTER_TILT: [number, number][] = [
	[-7, 0.7],
	[4, -0.8],
	[-3, 0.5],
	[6, -0.3],
	[9, -0.9],
];

/** 抖动噪声：把输入散列到 [-1, 1] */
function hashNoise(seed: number): number {
	const v = 43758.5453 * Math.sin(127.1 * seed + 3.7);
	return 2 * (v - Math.floor(v)) - 1;
}

export interface MeowFx {
	loud?: number;
	meow?: number;
	boil?: number;
}

/**
 * 在头顶画手写体 "MEOW!" 气泡：
 * 一个带波浪边的椭圆气泡 + 两个小尾巴 + 逐字逐笔的手抖墨线，
 * 气泡位置会按 opts.view 夹在可视区域内。
 */
export function drawMeow(
	ctx: CanvasRenderingContext2D,
	skeleton: Skeleton,
	fx: MeowFx,
	opts: { view?: [number, number, number, number] },
	baseAlpha: number,
): void {
	const loud = fx.loud == null ? 1 : clamp(fx.loud, 0, 1);
	const meow = clamp(fx.meow ?? 0, 0, 1);
	const word = `MEOW${loud > 0.5 ? "!" : ""}`;
	const boil = 31 * (fx.boil || 0);
	const scale = mix(0.72, 1, loud) * mix(0.35, 1, meow);
	const width = [...word].reduce((sum, ch) => sum + GLYPHS[ch][0] + 3.1, -3.1);
	const halfW = (width / 2 + 10.5) * scale;
	const halfH = 13.6 * scale;
	const headProj = projectPoint(skeleton.head);
	const sideways = clamp((skeleton.headAxes.z.x / HEAD_SCALE) * 1.5, -1, 1);
	let cx = headProj.x + 24 * sideways;
	let cy = headProj.y - 53.5 - 4 * loud;
	if (opts.view) {
		cx = clamp(cx, opts.view[0] + halfW + 5, opts.view[2] - halfW - 5);
		cy = clamp(cy, opts.view[1] + halfH + 4.5, opts.view[3]);
	}
	/** 波浪椭圆上的一点：angle 为相位，wobble/seed 控制抖动 */
	const blobPoint = (
		angle: number,
		ox: number,
		oy: number,
		rx: number,
		ry: number,
		seed: number,
		wobble: number,
	): [number, number] => {
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		const pulse =
			1 +
			wobble *
				(0.5 * Math.sin(2 * angle + seed) +
					0.35 * Math.sin(3 * angle + 1.7 * seed) +
					0.18 * Math.sin(5 * angle + 2.3 * seed));
		const squash = rx > 9 * scale ? 0.86 : 1;
		return [
			ox + Math.sign(cos) * Math.abs(cos) ** squash * rx * pulse,
			oy + Math.sign(sin) * Math.abs(sin) ** squash * ry * pulse,
		];
	};
	const bubble = (
		ox: number,
		oy: number,
		rx: number,
		ry: number,
		seed: number,
		wobble: number,
		spike: number,
		lineWidth: number,
	): void => {
		const steps = rx > 9 * scale ? 64 : 24;
		const outline = (t: number): [number, number] =>
			blobPoint(t, ox, oy, rx, ry, seed, wobble);
		ctx.fillStyle = "#FFFFFF";
		ctx.beginPath();
		for (let i = 0; i < steps; i++) {
			const p = outline((i / steps) * Math.PI * 2 - 2.2);
			if (i) ctx.lineTo(p[0], p[1]);
			else ctx.moveTo(p[0], p[1]);
		}
		ctx.closePath();
		ctx.fill();
		const wobbled: [number, number][] = [];
		for (let i = 0; i <= steps; i++) {
			const t = i / steps;
			const p = outline(t * (Math.PI * 2 + spike) - 2.2);
			const k =
				1 +
				1.5 *
					wobble *
					(smoothstep(0.8, 1, t) - 0.5 * smoothstep(0.86, 1, 1 - t));
			wobbled.push([ox + (p[0] - ox) * k, oy + (p[1] - oy) * k]);
		}
		if (rx < 9 * scale) {
			ctx.strokeStyle = "#FFFFFF";
			ctx.lineWidth = lineWidth + 3 * scale;
			ctx.stroke();
		}
		ctx.fillStyle = COLORS.ink;
		inkLine(
			ctx,
			wobbled,
			(t) =>
				lineWidth *
				(0.8 + 0.3 * Math.sin(9 * t + seed) * Math.sin(4 * t + 1)) *
				(0.45 + 0.55 * smoothstep(0, 0.09, Math.min(t, 1 - t))),
		);
	};
	ctx.globalAlpha = baseAlpha * smoothstep(0.05, 0.4, meow);
	ctx.lineJoin = ctx.lineCap = "round";
	const spikeTipX = headProj.x + 5 * sideways;
	const spikeX =
		cx + clamp(0.55 * (spikeTipX - cx), 0.62 * -halfW, 0.62 * halfW);
	const spikeY =
		halfH * Math.sqrt(1 - ((spikeX - cx) / halfW) ** 2) + 1.2 * scale;
	const spikeDx = clamp(spikeTipX - spikeX, -8, 8) * scale;
	bubble(
		spikeX + 0.35 * spikeDx,
		cy + spikeY + 4.6 * scale,
		3.9 * scale,
		3 * scale,
		1.3 + boil,
		0.1,
		0.4,
		1.7 * scale,
	);
	bubble(
		spikeX + spikeDx,
		cy + spikeY + 11.2 * scale,
		2.2 * scale,
		1.8 * scale,
		4.1 + boil,
		0.1,
		0.4,
		1.4 * scale,
	);
	bubble(cx, cy, halfW, halfH, 0.6 + 0.4 * boil, 0.045, 0.3, 3 * scale);
	ctx.strokeStyle = COLORS.ink;
	let penX = cx - (width / 2) * scale;
	[...word].forEach((ch, glyphIndex) => {
		const [advance, strokes] = GLYPHS[ch];
		const tilt = LETTER_TILT[glyphIndex % LETTER_TILT.length];
		const angle =
			((tilt[0] + 1.6 * hashNoise(glyphIndex + boil)) * Math.PI) / 180;
		const cosA = Math.cos(angle);
		const sinA = Math.sin(angle);
		strokes.forEach((stroke, strokeIndex) => {
			const pts = stroke.map(([gx, gy], pointIndex): [number, number] => {
				const jitterSeed =
					40 * glyphIndex + 9 * strokeIndex + pointIndex + boil;
				const lx = (gx - advance / 2 + 0.32 * hashNoise(jitterSeed)) * scale;
				const ly = (gy - 5 + 0.32 * hashNoise(jitterSeed + 0.5)) * scale;
				return [
					penX + (advance / 2) * scale + lx * cosA - ly * sinA,
					cy + tilt[1] * scale + lx * sinA + ly * cosA,
				];
			});
			ctx.lineWidth =
				(2.45 + 0.35 * hashNoise(3 * glyphIndex + strokeIndex)) * scale;
			ctx.beginPath();
			ctx.moveTo(pts[0][0], pts[0][1]);
			for (let i = 1; i < pts.length; i++) {
				const prev = pts[i - 1];
				const cur = pts[i];
				if (ch === "O") {
					const next = pts[i + 1];
					if (next) {
						ctx.quadraticCurveTo(
							cur[0],
							cur[1],
							(cur[0] + next[0]) / 2,
							(cur[1] + next[1]) / 2,
						);
					} else {
						ctx.lineTo(cur[0], cur[1]);
					}
				} else {
					const wobble =
						0.045 * hashNoise(7 * glyphIndex + 3 * strokeIndex + i);
					ctx.quadraticCurveTo(
						(prev[0] + cur[0]) / 2 - (cur[1] - prev[1]) * wobble,
						(prev[1] + cur[1]) / 2 + (cur[0] - prev[0]) * wobble,
						cur[0],
						cur[1],
					);
				}
			}
			ctx.stroke();
		});
		penX += (advance + 3.1) * scale;
	});
}
