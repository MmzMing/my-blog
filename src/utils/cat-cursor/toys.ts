/**
 * 玩具：猫被冷落一会儿就会自己玩起来（毛线球、发条老鼠、羽毛、布鱼）。
 * 移植自 cat-cursor 的 Sources/Toys.swift：位置、配合的姿势和 Canvas2D 画法都照原实现。
 * 博客默认玩具是毛线球（Model.swift 的默认值），其余三个保留以便以后切换。
 */
import { frac, mix3, smooth, type Vec3, v3 } from "./math";
import type { Animator, Pose } from "./pose";
import { YARN_HEX } from "./style";

export enum Plaything {
	None = "none",
	Any = "any",
	Yarn = "yarn",
	Mouse = "mouse",
	Feather = "feather",
	Fish = "fish",
}

const REAL_TOYS: Plaything[] = [
	Plaything.Yarn,
	Plaything.Mouse,
	Plaything.Feather,
	Plaything.Fish,
];

/** `Any` 随机挑一个真玩具，`None` 回退到毛线球（与原实现一致）。 */
export function pickToy(toy: Plaything): Plaything {
	if (toy === Plaything.Any) {
		return (
			REAL_TOYS[Math.floor(Math.random() * REAL_TOYS.length)] ?? Plaything.Yarn
		);
	}
	if (toy === Plaything.None) return Plaything.Yarn;
	return toy;
}

export interface Spot {
	p: Vec3;
	turn: number;
	back: boolean;
}

/** 球拍一下：从哪一侧、进行到哪、这一下是否高高飞起。 */
function bat(t: number): { side: number; along: number; high: boolean } {
	const c = t / 0.75;
	const n = Math.floor(c);
	return { side: n % 2 === 0 ? 1 : -1, along: frac(c), high: n % 5 === 4 };
}

/** 玩了 `t` 秒后玩具在哪（猫空间：x 前、y 左、z 上）。猫的姿势跟着同一个时钟走。 */
export function toySpot(toy: Plaything, t: number): Spot {
	const s: Spot = { p: v3(42, 0, 8), turn: 0, back: false };
	switch (toy) {
		case Plaything.Mouse: {
			const u = t % 5.6;
			const g = 2 * Math.PI * smooth(u / 2.8);
			s.p = v3(48 + 7 * Math.sin(2 * g), 22 * Math.sin(g), 5);
			s.back = u < 2.8 && Math.cos(g) < 0;
			if (u > 3.1 && u < 4.6) {
				s.p.y = Math.sin(t * 42) * 0.7;
				s.turn = Math.sin(t * 31) * 0.05;
			}
			break;
		}
		case Plaything.Feather:
			s.p = v3(
				37 + 3 * Math.sin(t * 2.3),
				15 * Math.sin(t * 1.9),
				47 + 9 * Math.sin(t * 3.1),
			);
			s.turn = 0.45 * Math.sin(t * 1.9 + 1.2) + 0.12 * Math.sin(t * 9);
			break;
		case Plaything.Fish: {
			const u = t % 6.4;
			const floor = v3(42, 0, 6);
			const held = v3(-1, 0, 53);
			if (u < 2.1) {
				const q = frac(u / 0.7);
				const hop = 4 * q * (1 - q);
				s.p = v3(floor.x, floor.y, floor.z + 13 * hop);
				s.turn = Math.sin(q * 2 * Math.PI) * 0.5;
			} else if (u < 5.4) {
				const k = smooth((u - 2.1) / 0.4);
				const base = mix3(floor, held, k);
				s.p = v3(
					base.x,
					base.y + Math.sin(t * 15) * 0.8 * k,
					base.z + Math.sin(t * 15) * 1.2 * k + 10 * Math.sin(k * Math.PI),
				);
				s.turn = k * (0.25 + Math.sin(t * 15) * 0.09);
			} else {
				const k = smooth((u - 5.4) / 0.5);
				const base = mix3(held, floor, k);
				s.p = v3(base.x, base.y, base.z + 10 * Math.sin(k * Math.PI));
				s.turn = (1 - k) * 0.25;
			}
			break;
		}
		default: {
			const { side, along, high } = bat(t);
			const e = 1 - (1 - along) * (1 - along);
			s.p = v3(
				42,
				side * 12 * (1 - 2 * e),
				8.5 + (high ? 34 : 4) * 4 * along * (1 - along),
			);
			s.turn = -s.p.y / 8.5;
			break;
		}
	}
	return s;
}

/** 与玩具配合的姿势。 */
export function toyPose(toy: Plaything, p: Pose, t: number): void {
	const sp = toySpot(toy, t).p;
	const y = sp.y;
	const z = sp.z;
	p.tailBase = v3(-13, 0, -4);
	p.tailUp = 0.35;
	p.tailCurl = 0.1;
	p.tailSide = Math.sin(t * 5) * 0.6;
	p.tailSideCurl = Math.sin(t * 5 - 0.9) * 0.12;
	switch (toy) {
		case Plaything.Mouse: {
			const u = t % 5.6;
			p.tailBase = v3(-11, 0, 5);
			p.tailUp = 1;
			if (u < 2.8) {
				// 压低前半身，后半身扭来扭去
				const w = u > 1.7 ? 1 : 0.3;
				p.hip = v3(-15, Math.sin(t * 17) * 2.6 * w, 33);
				p.chest = v3(9, 0, 20);
				p.head = v3(20, y * 0.22, 35);
				p.headPitch = -0.12;
				p.headYaw = y * 0.034;
				p.fl = v3(25, 6, 5);
				p.fr = v3(25, -6, 5);
				p.tailSide = Math.sin(t * 9) * 0.5;
			} else if (u < 3.1) {
				// 扑
				p.lift = 15 * Math.sin(((u - 2.8) / 0.3) * Math.PI);
				p.squash = 0.07;
				p.hip = v3(-10, 0, 35);
				p.chest = v3(15, 0, 33);
				p.head = v3(28, 0, 49);
				p.headPitch = -0.25;
				p.fl = v3(36, 6, 20);
				p.fr = v3(36, -6, 20);
			} else if (u < 4.6) {
				// 抓到了
				const b = Math.sin(t * 12) * 1.3;
				p.hip = v3(-13, 0, 36);
				p.chest = v3(15, 0, 21);
				p.head = v3(25, 0, 38 + b);
				p.headPitch = -0.3 + b * 0.04;
				p.headRoll = Math.sin(t * 6) * 0.12;
				p.fl = v3(42, 6, 7);
				p.fr = v3(42, -6, 7);
				p.squash = u < 3.25 ? -0.1 : 0;
				p.tailSide = Math.sin(t * 11) * 0.5;
			} else {
				// 放开
				p.hip = v3(-14, 0, 28);
				p.chest = v3(6, 0, 29);
				p.head = v3(17, 0, 51);
				p.headRoll = 0.2;
				p.headPitch = -0.1;
				p.fl = v3(24, 7, 5);
				p.fr = v3(20, -7, 5);
			}
			break;
		}
		case Plaything.Feather: {
			const c = t / 0.7;
			const q = frac(c);
			const jump = Math.floor(c) % 4 === 3;
			const left = y > 0;
			p.hip = v3(-9, 0, 18);
			p.chest = v3(3, 0, 38);
			p.head = v3(9, y * 0.18, 63);
			p.hipR = 18;
			p.chestR = 14;
			p.fl = v3(13, 6, 5);
			p.fr = v3(13, -6, 5);
			p.hl = v3(3, 11, 5);
			p.hr = v3(3, -11, 5);
			p.headYaw = y * 0.03;
			p.headPitch = 0.1 + (z - 47) * 0.02;
			p.headRoll = y * 0.01;
			if (jump && q < 0.6) {
				const k = Math.sin((q / 0.6) * Math.PI);
				p.lift = 9 * k;
				p.hip.z += 8 * k;
				p.squash = 0.06 * k;
				p.fl = v3(31, y + 5, z - 8);
				p.fr = v3(31, y - 5, z - 8);
			} else if (q < 0.45) {
				const to = v3(30, y, z - 6 + 6 * Math.cos((q / 0.45) * Math.PI));
				if (left) p.fl = to;
				else p.fr = to;
			} else {
				const up = v3(23, left ? 8 : -8, 27);
				if (left) p.fl = up;
				else p.fr = up;
			}
			break;
		}
		case Plaything.Fish: {
			const u = t % 6.4;
			if (u < 2.1) {
				const q = frac(u / 0.7);
				const left = Math.floor(u / 0.7) % 2 === 0;
				crouch(p);
				p.head.z += (z - 6) * 0.35;
				p.headPitch = -0.3 + (z - 6) * 0.025;
				const paw =
					q < 0.25
						? v3(38, left ? 3 : -3, 9)
						: v3(28, left ? 7 : -7, 5 + 14 * smooth((q - 0.6) / 0.3));
				if (left) p.fl = paw;
				else p.fr = paw;
			} else if (u < 5.4) {
				// 仰面抱着鱼蹬腿
				const k = Math.sin(t * 15) * 6;
				p.rollX = Math.PI * 0.92;
				p.lift = 2;
				p.hip = v3(-16, 0, 33);
				p.chest = v3(12, 0, 34);
				p.head = v3(31, 0, 33);
				p.headPitch = -0.6;
				p.headYaw = 0.3;
				p.fl = v3(13, 9, -4);
				p.fr = v3(13, -9, -4);
				p.hl = v3(-15 + k, 7, -2);
				p.hr = v3(-15 - k, -7, -2);
				p.tailUp = 0;
				p.tailCurl = 0.03;
				p.tailBase = v3(-13, 0, 0);
			} else {
				crouch(p);
			}
			break;
		}
		default: {
			const { side, along, high } = bat(t);
			crouch(p);
			p.head.y = y * 0.3;
			p.headYaw = y * 0.035;
			p.headRoll = -y * 0.008;
			if (high) {
				p.head.z += (z - 8) * 0.3;
				p.headPitch += (z - 8) * 0.022;
			}
			const hit = v3(36, side * (12 - 10 * Math.min(1, along / 0.25)), 11);
			const wait = v3(30, -side * 13, 7 + 11 * smooth((along - 0.45) / 0.3));
			if (along < 0.35) {
				if (side > 0) p.fl = hit;
				else p.fr = hit;
			}
			if (along > 0.45) {
				if (side > 0) p.fr = wait;
				else p.fl = wait;
			}
			break;
		}
	}
}

function crouch(p: Pose): void {
	p.hip = v3(-11, 0, 18);
	p.chest = v3(6, 0, 30);
	p.head = v3(17, 0, 50);
	p.hipR = 18;
	p.chestR = 14;
	p.headPitch = -0.22;
	p.fl = v3(19, 7, 5);
	p.fr = v3(19, -7, 5);
	p.hl = v3(-1, 11, 5);
	p.hr = v3(-1, -11, 5);
}

export function toyHappy(toy: Plaything, t: number): boolean {
	switch (toy) {
		case Plaything.Mouse: {
			const u = t % 5.6;
			return u > 3.2 && u < 4.6;
		}
		case Plaything.Fish: {
			const u = t % 6.4;
			return u > 2.6 && u < 5.3;
		}
		default:
			return false;
	}
}

/* ------------------------------------------------------------------ *
 * 绘制（Canvas2D，画布坐标系与 rig 一致：240 × 220，y 向上）
 * ------------------------------------------------------------------ */

function rgba(hex: string, alpha: number): string {
	const value = Number.parseInt(hex, 16);
	return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

function path(build: (p: Path2D) => void): Path2D {
	const p = new Path2D();
	build(p);
	return p;
}

function oval(x: number, y: number, rx: number, ry: number): Path2D {
	const p = new Path2D();
	p.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
	return p;
}

/** 给已有路径追加一个椭圆子路径（不跟上一条子路径连线）。 */
function addOval(
	p: Path2D,
	cx: number,
	cy: number,
	rx: number,
	ry: number,
): void {
	p.moveTo(cx + rx, cy);
	p.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
}

function rotated(source: Path2D, angle: number): Path2D {
	const c = Math.cos(angle);
	const s = Math.sin(angle);
	const out = new Path2D();
	out.addPath(source, new DOMMatrix([c, s, -s, c, 0, 0]));
	return out;
}

/** 玩具影子、羽毛线和玩具本体。调用方已经把 ctx 设成 y 向上的单位坐标系。 */
export function drawToy(ctx: CanvasRenderingContext2D, a: Animator): void {
	const spot = toySpot(a.toy, a.toyTime);
	const h = a.heading;
	const k = a.toyShow;
	const on = (v: Vec3): { x: number; y: number } => ({
		x: 120 + (v.x * Math.cos(h) - v.y * Math.sin(h)),
		y: 58 + ((v.x * Math.sin(h) + v.y * Math.cos(h)) * 0.42 + v.z * 0.9075),
	});
	const p = on(spot.p);
	const low = on(v3(spot.p.x, spot.p.y, 0));
	const far = Math.max(0.4, 1 - spot.p.z / 90);
	ctx.save();
	ctx.fillStyle = `rgba(0, 0, 0, ${0.15 * k * far})`;
	const w = a.toy === Plaything.Fish ? 26 : 19;
	ctx.beginPath();
	ctx.ellipse(
		low.x - (w / 2) * far + 2 + (w * far) / 2,
		low.y - 4 + 3.25 * far,
		(w * far) / 2,
		3.25 * far,
		0,
		0,
		Math.PI * 2,
	);
	ctx.fill();
	ctx.restore();
	if (a.toy === Plaything.Feather) {
		// 羽毛的线往上飘，越往上越淡
		const top = { x: 120 + (p.x - 120) * 0.45, y: 220 - 4 };
		for (let i = 0; i < 14; i++) {
			const f = i / 14;
			const g = (i + 1) / 14;
			ctx.strokeStyle = rgba("8A6A5A", (1 - f) * 0.9 * k);
			ctx.lineWidth = 1.3;
			const at = (q: number): { x: number; y: number } => ({
				x: p.x + (top.x - p.x) * q * q,
				y: p.y + (top.y - p.y) * q,
			});
			const a0 = at(f);
			const a1 = at(g);
			ctx.beginPath();
			ctx.moveTo(a0.x, a0.y);
			ctx.lineTo(a1.x, a1.y);
			ctx.stroke();
		}
	}
	ctx.save();
	ctx.translate(p.x, p.y);
	ctx.scale(k * (spot.back ? -1 : 1), k);
	ctx.rotate(spot.turn * (Math.cos(h) <= 0 ? -1 : 1));
	paintToy(ctx, a.toy, a.toyTime);
	ctx.restore();
}

/** 画一个以 (0, 0) 为中心、约 26 单位宽的玩具。 */
export function paintToy(
	ctx: CanvasRenderingContext2D,
	toy: Plaything,
	t: number,
): void {
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	const edge = (paths: Path2D[]): void => {
		ctx.strokeStyle = "#FAFAF7";
		ctx.lineWidth = 3.6;
		for (const p of paths) ctx.stroke(p);
	};
	const fill = (p: Path2D, hex: string): void => {
		ctx.fillStyle = `#${hex}`;
		ctx.fill(p);
		ctx.strokeStyle = "rgba(0, 0, 0, 0.22)";
		ctx.lineWidth = 0.7;
		ctx.stroke(p);
	};
	const line = (p: Path2D, hex: string, width: number, alpha = 1): void => {
		ctx.strokeStyle = rgba(hex, alpha);
		ctx.lineWidth = width;
		ctx.stroke(p);
	};
	switch (toy) {
		case Plaything.Mouse: {
			const wag = Math.sin(t * 14) * 3;
			const tail = path((p) => {
				p.moveTo(-10, -2);
				p.bezierCurveTo(-15, -5, -18, 5 - wag, -23, 1 + wag);
			});
			const body = path((p) => {
				p.moveTo(13, -2);
				p.bezierCurveTo(8, 11, -11, 12, -11, -4);
				p.bezierCurveTo(-9, -6, 10, -6, 13, -2);
				p.closePath();
			});
			const keyW = 1.2 + Math.abs(Math.cos(t * 9)) * 3.4;
			const key = path((p) => {
				p.moveTo(-3, 6);
				p.lineTo(-3, 10);
				addOval(p, -3 - keyW / 2, 12.2, keyW / 2, 2.2);
				addOval(p, -3 + keyW / 2, 12.2, keyW / 2, 2.2);
			});
			edge([tail, body, oval(3.5, 6, 3.6, 3.8), key]);
			line(tail, "E58B98", 1.8);
			line(key, "D9A02B", 1.7);
			fill(body, "9AA6B5");
			fill(oval(3.5, 6, 3.6, 3.8), "B9C3CF");
			fill(oval(3.7, 5.8, 2, 2.2), "F0A9B4");
			ctx.fillStyle = "#1D1D1F";
			ctx.fill(oval(8, 1.6, 1.2, 1.4));
			fill(oval(13, -1.6, 1.4, 1.3), "E58B98");
			break;
		}
		case Plaything.Feather: {
			const plume = (angle: number, len: number): Path2D =>
				rotated(
					path((p) => {
						p.moveTo(0, 0);
						p.bezierCurveTo(-6.5, -len * 0.35, -4, -len * 0.9, 0, -len);
						p.bezierCurveTo(4, -len * 0.9, 6.5, -len * 0.35, 0, 0);
						p.closePath();
					}),
					angle,
				);
			const f = Math.sin(t * 11) * 0.06;
			const plumes = [plume(-0.62 - f, 15), plume(0.62 + f, 15), plume(0, 19)];
			edge([...plumes, oval(0, 0, 2.8, 2.8)]);
			const colors = ["37A6A0", "F0A33A", "E0567A"];
			for (let i = 0; i < plumes.length; i++) fill(plumes[i], colors[i]);
			for (const g of [-0.62 - f, 0.62 + f, 0]) {
				line(
					path((p) => {
						p.moveTo(0, 0);
						p.lineTo(Math.sin(g) * 11, -Math.cos(g) * 11);
					}),
					"FFFFFF",
					0.9,
					0.7,
				);
			}
			fill(oval(0, 0, 2.8, 2.8), "7A4B2E");
			break;
		}
		case Plaything.Fish: {
			const w = Math.sin(t * 13) * 2;
			const fin = path((p) => {
				p.moveTo(-8, 0);
				p.lineTo(-16.5, 6.5 + w);
				p.quadraticCurveTo(-12.5, w, -16.5, -6.5 + w);
				p.closePath();
			});
			const body = path((p) => {
				p.moveTo(14, 0);
				p.bezierCurveTo(8, 10.5, -4, 9, -10, 0);
				p.bezierCurveTo(-4, -9, 8, -10.5, 14, 0);
				p.closePath();
			});
			edge([fin, body]);
			fill(fin, "F08A4B");
			fill(body, "4FA9D8");
			for (const x of [-4.5, -0.5, 3.5]) {
				line(
					path((p) => {
						p.moveTo(x, 4.6);
						p.quadraticCurveTo(x + 2.6, 0, x, -4.6);
					}),
					"FFFFFF",
					1.2,
					0.75,
				);
			}
			line(
				path((p) => {
					p.moveTo(7.6, 3);
					p.lineTo(10, 0.6);
					p.moveTo(10, 3);
					p.lineTo(7.6, 0.6);
				}),
				"1D1D1F",
				1.1,
			);
			break;
		}
		default: {
			// 毛线球
			const o = oval(0, 0, 8.5, 8.5);
			const end = path((p) => {
				p.moveTo(6, -6);
				p.bezierCurveTo(10, -11, 12, -1, 17, -5);
			});
			edge([o, end]);
			line(end, YARN_HEX, 1.5);
			fill(o, YARN_HEX);
			ctx.save();
			ctx.clip(o);
			const strands: Array<{
				a: [number, number];
				control: [number, number];
				end: [number, number];
				white: boolean;
			}> = [
				{ a: [-2, -8], control: [-6, -1], end: [-1, 8], white: false },
				{ a: [2, -8], control: [-1, -1], end: [4, 7], white: false },
				{ a: [-8, 3], control: [1, 8], end: [8, 1], white: true },
				{ a: [-8, -1], control: [1, 4], end: [8, -2], white: true },
				{ a: [-7, -5], control: [1, 0], end: [7, -5], white: true },
			];
			for (const s of strands) {
				line(
					path((p) => {
						p.moveTo(s.a[0], s.a[1]);
						p.quadraticCurveTo(s.control[0], s.control[1], s.end[0], s.end[1]);
					}),
					s.white ? "FFFFFF" : "000000",
					1,
					s.white ? 0.6 : 0.25,
				);
			}
			ctx.restore();
			break;
		}
	}
}
