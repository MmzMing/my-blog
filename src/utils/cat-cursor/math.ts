/**
 * 黑猫引擎的通用数学工具：标量插值、三维向量运算与角度归一化。
 * 骨骼、距离场与动画曲线都依赖这里的运算顺序。
 */

/** 一圈弧度 */
export const TAU = Math.PI * 2;
/** 角度转弧度 */
export const DEG = Math.PI / 180;

export interface Vec3 {
	x: number;
	y: number;
	z: number;
}

export function vec3(x: number, y: number, z: number): Vec3 {
	return { x, y, z };
}

/** 把 v 限制在 [lo, hi] */
export function clamp(v: number, lo: number, hi: number): number {
	return v < lo ? lo : v > hi ? hi : v;
}

/** 以 from / to 为端点做三次平滑过渡（smoothstep） */
export function smoothstep(from: number, to: number, v: number): number {
	const n = clamp((v - from) / (to - from), 0, 1);
	return n * n * (3 - 2 * n);
}

/** 标量线性插值 */
export function mix(from: number, to: number, t: number): number {
	return from + (to - from) * t;
}

/** 去掉整数部分，只保留 [0, 1) 的小数 */
export function frac(v: number): number {
	return v - Math.floor(v);
}

/** 把角度收拢到 (-π, π]，用于 yaw 等可绕圈的字段 */
export function wrapAngle(angle: number): number {
	return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/** 以 center 为中心、半宽 width 的余弦鼓包（超出范围为 0） */
export function bump(v: number, center: number, width: number): number {
	const n = Math.abs(v - center) / width;
	return n >= 1 ? 0 : (1 + Math.cos(n * Math.PI)) / 2;
}

/** [start, end] 区间内的平滑开窗，两端各留 feather 的过渡 */
export function windowIn(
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

export function add3(a: Vec3, b: Vec3, scale = 1): Vec3 {
	return vec3(a.x + b.x * scale, a.y + b.y * scale, a.z + b.z * scale);
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
	return vec3(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function dot3(a: Vec3, b: Vec3): number {
	return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function len3(v: Vec3): number {
	return Math.hypot(v.x, v.y, v.z);
}

/** 归一化；零向量回退到 fallback（缺省为 +z） */
export function norm3(v: Vec3, fallback?: Vec3): Vec3 {
	const length = len3(v);
	if (length > 1e-6) return vec3(v.x / length, v.y / length, v.z / length);
	return fallback ?? vec3(0, 0, 1);
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
	return vec3(mix(a.x, b.x, t), mix(a.y, b.y, t), mix(a.z, b.z, t));
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
	return vec3(
		a.y * b.z - a.z * b.y,
		a.z * b.x - a.x * b.z,
		a.x * b.y - a.y * b.x,
	);
}

/** 二次贝塞尔曲线上的点 */
export function bezier3(a: Vec3, b: Vec3, c: Vec3, t: number): Vec3 {
	const inv = 1 - t;
	const w0 = inv * inv;
	const w1 = 2 * inv * t;
	const w2 = t * t;
	return vec3(
		a.x * w0 + b.x * w1 + c.x * w2,
		a.y * w0 + b.y * w1 + c.y * w2,
		a.z * w0 + b.z * w1 + c.z * w2,
	);
}

/** 绕过原点的单位轴 axis 旋转 angle 弧度（Rodrigues 公式） */
export function rotate3(v: Vec3, axis: Vec3, angle: number): Vec3 {
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	const along = dot3(v, axis) * (1 - cos);
	const bend = cross3(axis, v);
	return vec3(
		v.x * cos + bend.x * sin + axis.x * along,
		v.y * cos + bend.y * sin + axis.y * along,
		v.z * cos + bend.z * sin + axis.z * along,
	);
}
