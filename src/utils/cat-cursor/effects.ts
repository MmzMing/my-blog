/**
 * 猫周围的手绘小特效：拍击线、睡觉的 Zzz、说话气泡、呼噜的爱心、转晕的星星。
 * 移植自 cat-cursor 的 Sources/Effects.swift；在 Canvas2D 上按画布单位（240 × 220，y 向上）绘制。
 */
import { Act, type Animator } from "./pose";
import { CANVAS_H, CANVAS_W, type RigFrame } from "./rig";
import { type CatStyle, WHITE_HEX } from "./style";
import { drawToy } from "./toys";

const BUBBLE_FAMILY =
	'"Chalkboard SE", "Comic Sans MS", "Segoe Print", "Segoe UI", system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';

function bubbleFont(size: number): string {
	return `900 ${size}px ${BUBBLE_FAMILY}`;
}

function rgbaHex(hex: string, alpha: number): string {
	const value = Number.parseInt(hex, 16);
	return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/** 灰度色，与 NSColor(white:alpha:) 一致 */
function grey(white: number, alpha: number): string {
	const v = Math.round(white * 255);
	return `rgba(${v}, ${v}, ${v}, ${alpha})`;
}

/** 有特效要画吗（包括正在出现 / 收起的玩具） */
export function effectsActive(a: Animator): boolean {
	if (a.toyShow > 0.02) return true;
	switch (a.act) {
		case Act.LeftPaw:
		case Act.RightPaw:
		case Act.BothPaws:
		case Act.Sleep:
		case Act.Meow:
		case Act.Purr:
		case Act.Fall:
			return true;
		default:
			return false;
	}
}

export function drawEffects(
	ctx: CanvasRenderingContext2D,
	a: Animator,
	f: RigFrame,
	s: CatStyle,
): void {
	const t = a.t;
	const head = f.head;
	const top = f.earTopY;
	const accentHex = s.accentHex;
	const white = `#${WHITE_HEX}`;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	if (a.toyShow > 0.02) drawToy(ctx, a);
	switch (a.act) {
		case Act.LeftPaw:
		case Act.RightPaw:
		case Act.BothPaws: {
			const k = (t - 0.09) / 0.3;
			if (k > 0 && k < 1) {
				const p = f.paw;
				const dir = a.heading;
				const base = Math.atan2(Math.sin(dir) * 0.42, Math.cos(dir));
				for (let i = -2; i <= 2; i++) {
					const g = base + i * 0.5;
					const r0 = 9 + 7 * k;
					const r1 = r0 + 7 * (1 - k * 0.6);
					const ux = Math.cos(g);
					const uy = Math.sin(g) * 0.75;
					strokeLine(
						ctx,
						[
							{ x: p.x + ux * r0, y: p.y + uy * r0 },
							{ x: p.x + ux * r1, y: p.y + uy * r1 },
						],
						grey(0.1, 1 - k),
						1.7,
						rgbaHex(WHITE_HEX, 0.8 * (1 - k)),
					);
				}
			}
			break;
		}
		case Act.Sleep:
			if (t > 1.2) {
				for (let i = 0; i < 3; i++) {
					const k = ((t - 1.2) / 2.7 + i / 3) % 1;
					drawText(
						ctx,
						"Z",
						{
							x: head.x + 12 + 17 * k + Math.sin(k * 7) * 2,
							y: top + 2 + 36 * k,
						},
						9 + 9 * k,
						grey(0.15, Math.min(1, k * 6) * (1 - k)),
						white,
						0.15,
					);
				}
			}
			break;
		case Act.Meow: {
			const pop = Math.min(1, t / 0.13);
			const out = Math.max(0, (t - 0.88) / 0.22);
			const k = (pop < 1 ? pop * 1.12 : 1) * (1 - out * 0.35);
			const size = (0.62 + 0.5 * a.loudness) * k;
			const alpha = 1 - out;
			if (size > 0.05) {
				const left = Math.cos(a.heading) > 0.2 ? 1 : -1;
				const w = Math.max(60, measureText(ctx, s.word, 23) + 28);
				const half = (w / 2) * size;
				const cx = Math.min(
					Math.max(head.x + left * 26, half + 4),
					CANVAS_W - half - 4,
				);
				const cy = Math.min(top + 24, CANVAS_H - 21);
				ctx.save();
				ctx.globalAlpha = alpha;
				ctx.translate(cx, cy);
				ctx.scale(size, size);
				for (const [x, y, r] of [
					[-left * 14, -24, 4.2],
					[-left * 18, -32, 2.6],
				] as const) {
					oval(ctx, x - r, y - r * 0.85, 2 * r, 1.7 * r, 2);
				}
				ctx.rotate(Math.sin(t * 18) * 0.02 + 0.02);
				oval(ctx, -w / 2, -17, w, 34, 3);
				drawText(ctx, s.word, { x: 0, y: 0 }, 23, grey(0.04, 1), null, 0.03);
				ctx.restore();
			}
			break;
		}
		case Act.Purr: {
			for (let i = 0; i < 4; i++) {
				const k = t / 1.5 - i * 0.16;
				if (k <= 0 || k >= 1) continue;
				const side = i % 2 === 0 ? 1 : -1;
				heart(
					ctx,
					head.x + side * (17 + i * 4) + Math.sin(k * 8) * 2,
					top - 8 + 34 * k,
					5.5 + (i % 3) * 1.6,
					rgbaHex(accentHex, 1 - k * k),
					rgbaHex(WHITE_HEX, 1 - k * k),
				);
			}
			const v = Math.sin(t * 45);
			for (const side of [-1, 1]) {
				for (const [i, r] of [
					[0, 46],
					[1, 51],
				] as const) {
					const x = 120 + side * (r + v);
					ctx.beginPath();
					ctx.moveTo(x, 82);
					ctx.quadraticCurveTo(x + side * 5, 93, x, 104);
					ctx.strokeStyle = grey(0.45, i === 0 ? 0.75 : 0.35);
					ctx.lineWidth = 1.6;
					ctx.stroke();
				}
			}
			break;
		}
		case Act.Fall:
			if (t > 0.8) {
				const fade =
					Math.min(1, (t - 0.8) * 5) * Math.min(1, Math.max(0, (2.6 - t) * 4));
				for (let i = 0; i < 5; i++) {
					const g = (i / 5) * 2 * Math.PI + t * 4;
					star(
						ctx,
						head.x + Math.cos(g) * 23,
						head.y + 27 + Math.sin(g) * 7,
						4.2 - Math.sin(g),
						rgbaHex(accentHex, fade),
						rgbaHex(WHITE_HEX, fade),
					);
				}
			}
			break;
		default:
			break;
	}
}

function strokeLine(
	ctx: CanvasRenderingContext2D,
	points: Array<{ x: number; y: number }>,
	color: string,
	width: number,
	halo: string | null,
): void {
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	const trace = (): void => {
		ctx.beginPath();
		ctx.moveTo(points[0].x, points[0].y);
		for (let i = 1; i < points.length; i++)
			ctx.lineTo(points[i].x, points[i].y);
	};
	if (halo) {
		trace();
		ctx.lineWidth = width + 2.4;
		ctx.strokeStyle = halo;
		ctx.stroke();
	}
	trace();
	ctx.lineWidth = width;
	ctx.strokeStyle = color;
	ctx.stroke();
}

/** 白底黑边的小椭圆（气泡与它的小尾巴）。调用方通过 globalAlpha 控制淡出。 */
function oval(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	h: number,
	lineWidth: number,
): void {
	ctx.beginPath();
	ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
	ctx.fillStyle = "#ffffff";
	ctx.fill();
	ctx.strokeStyle = "rgb(10, 10, 10)";
	ctx.lineWidth = lineWidth;
	ctx.stroke();
	if (w > 30) {
		// 第二道略偏移的细边，像手绘的描边
		ctx.lineWidth = lineWidth * 0.55;
		ctx.beginPath();
		ctx.ellipse(
			x + 0.5 + (w + 1.2) / 2,
			y + 0.2 + (h - 2) / 2,
			(w + 1.2) / 2,
			(h - 2) / 2,
			0,
			0,
			Math.PI * 2,
		);
		ctx.stroke();
	}
}

function measureText(
	ctx: CanvasRenderingContext2D,
	text: string,
	size: number,
): number {
	ctx.save();
	ctx.font = bubbleFont(size);
	const width = ctx.measureText(text).width;
	ctx.restore();
	return width;
}

/**
 * 画文字。外层坐标系 y 向上，这里先按 tilt 旋转再翻一次 y，
 * 字形才会正着立在 y 向上的画布上（等价于 CoreGraphics 里的 draw）。
 */
function drawText(
	ctx: CanvasRenderingContext2D,
	text: string,
	at: { x: number; y: number },
	size: number,
	color: string,
	halo: string | null,
	tilt: number,
): void {
	if (!text) return;
	ctx.save();
	ctx.translate(at.x, at.y);
	ctx.rotate(tilt);
	ctx.scale(1, -1);
	ctx.font = bubbleFont(size);
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	if (halo) {
		ctx.lineJoin = "round";
		ctx.lineWidth = size * 0.22;
		ctx.strokeStyle = halo;
		ctx.strokeText(text, 0, 0);
	}
	ctx.fillStyle = color;
	ctx.fillText(text, 0, 0);
	ctx.restore();
}

/** 先描一圈光晕，再填色。作用于当前路径。 */
function shape(
	ctx: CanvasRenderingContext2D,
	fill: string,
	halo: string,
): void {
	ctx.strokeStyle = halo;
	ctx.lineWidth = 2.4;
	ctx.stroke();
	ctx.fillStyle = fill;
	ctx.fill();
}

function heart(
	ctx: CanvasRenderingContext2D,
	ox: number,
	oy: number,
	r: number,
	fill: string,
	halo: string,
): void {
	const q = (x: number, y: number): { x: number; y: number } => ({
		x: ox + x * r,
		y: oy + y * r,
	});
	const start = q(0, -0.9);
	const mid = q(0, 0.5);
	ctx.beginPath();
	ctx.moveTo(start.x, start.y);
	let c1 = q(-1.5, 0.1);
	let c2 = q(-0.8, 1.25);
	ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, mid.x, mid.y);
	c1 = q(0.8, 1.25);
	c2 = q(1.5, 0.1);
	ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, start.x, start.y);
	ctx.closePath();
	shape(ctx, fill, halo);
}

function star(
	ctx: CanvasRenderingContext2D,
	ox: number,
	oy: number,
	r: number,
	fill: string,
	halo: string,
): void {
	ctx.beginPath();
	for (let i = 0; i < 10; i++) {
		const g = (i / 10) * 2 * Math.PI + Math.PI / 2;
		const k = i % 2 === 0 ? r : r * 0.48;
		const x = ox + Math.cos(g) * k;
		const y = oy + Math.sin(g) * k;
		if (i === 0) ctx.moveTo(x, y);
		else ctx.lineTo(x, y);
	}
	ctx.closePath();
	shape(ctx, fill, halo);
}
