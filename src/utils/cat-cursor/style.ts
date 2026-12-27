/**
 * 黑猫鼠标的外观配置：cat-cursor 内置角色 "Midnight"（黑猫）。
 * 桌面端支持 12 个角色与自定义配色，博客只移植这只黑猫，字段保留为着色器需要的形状。
 */
import { type Vec3, v3 } from "./math";

export interface CatStyle {
	/** 主毛色 */
	fur: Vec3;
	/** 副色（花纹 / 花纹边缘） */
	fur2: Vec3;
	eye: Vec3;
	pupil: Vec3;
	/** 白色描边 */
	outline: Vec3;
	/** 耳内颜色 */
	inner: Vec3;
	/** 特效强调色（爱心、晕眩星星） */
	accent: Vec3;
	accessoryColor: Vec3;
	/** 特效用的十六进制颜色（Canvas2D） */
	accentHex: string;
	/** 说话时气泡里的文字 */
	word: string;
	pupilSize: number;
	eyeSize: number;
	outlineWidth: number;
	nose: boolean;
	chub: number;
	head: number;
	ears: number;
	tail: number;
	fluff: number;
	/** Pattern.solid = 0 */
	pattern: number;
	/** Animal.cat = 0 */
	animal: number;
}

function hex(h: string): Vec3 {
	const value = Number.parseInt(h, 16);
	return v3(
		((value >> 16) & 255) / 255,
		((value >> 8) & 255) / 255,
		(value & 255) / 255,
	);
}

/** Midnight：近黑的毛色、金色眼睛、暖白描边。 */
export const CAT_STYLE: CatStyle = {
	fur: hex("050505"),
	fur2: hex("2A2A2A"),
	eye: hex("E5B437"),
	pupil: hex("050505"),
	outline: hex("FAFAF7"),
	inner: hex("161616"),
	accent: hex("E5B437"),
	accessoryColor: hex("D8392F"),
	accentHex: "E5B437",
	word: "喵！",
	pupilSize: 0.68,
	eyeSize: 1,
	outlineWidth: 1,
	nose: false,
	chub: 1,
	head: 1,
	ears: 1,
	tail: 1,
	fluff: 1,
	pattern: 0,
	animal: 0,
};

/** 特效里的暖白描边色 */
export const WHITE_HEX = "FAFAF7";

/** 毛线球的颜色：对应桌面端 Look.yarn 的 accentHex */
export const YARN_HEX = "C23A54";
