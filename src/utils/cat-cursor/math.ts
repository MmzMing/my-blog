/**
 * 黑猫鼠标（移植自 cat-cursor）用的向量与标量工具。
 * 只放无副作用的纯函数，命名与 cat-cursor 的 Swift / C# 实现保持一致，便于对照。
 */

export interface Vec2 {
	x: number;
	y: number;
}

export interface Vec3 {
	x: number;
	y: number;
	z: number;
}

export function v3(x: number, y: number, z: number): Vec3 {
	return { x, y, z };
}

export function add3(a: Vec3, b: Vec3): Vec3 {
	return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
	return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale3(a: Vec3, k: number): Vec3 {
	return { x: a.x * k, y: a.y * k, z: a.z * k };
}

export function mix3(a: Vec3, b: Vec3, t: number): Vec3 {
	return {
		x: a.x + (b.x - a.x) * t,
		y: a.y + (b.y - a.y) * t,
		z: a.z + (b.z - a.z) * t,
	};
}

export function dot3(a: Vec3, b: Vec3): number {
	return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
	return {
		x: a.y * b.z - a.z * b.y,
		y: a.z * b.x - a.x * b.z,
		z: a.x * b.y - a.y * b.x,
	};
}

export function normalize3(v: Vec3): Vec3 {
	const len = Math.sqrt(dot3(v, v));
	return len > 0 ? scale3(v, 1 / len) : v3(0, 0, 0);
}

export function clamp(x: number, lo: number, hi: number): number {
	return Math.max(lo, Math.min(hi, x));
}

export function clamp01(x: number): number {
	return clamp(x, 0, 1);
}

export function mix(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

export function smooth(x: number): number {
	const t = clamp01(x);
	return t * t * (3 - 2 * t);
}

export function frac(x: number): number {
	return x - Math.floor(x);
}

export function wrapAngle(a: number): number {
	let x = a % (2 * Math.PI);
	if (x > Math.PI) x -= 2 * Math.PI;
	if (x < -Math.PI) x += 2 * Math.PI;
	return x;
}

export function randomRange(a: number, b: number): number {
	return a + Math.random() * (b - a);
}
