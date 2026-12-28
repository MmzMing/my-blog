/**
 * 表情与特效（drawFx）：星星、Zzz、爱心、呼噜声波、拍击线与「喵」气泡，
 * 分前后两层（back 在身体填充之前画、front 在描边之后画）叠在猫身上。
 */
import { clamp, lerp3, mix, smoothstep, vec3 } from "./math";
import { COLORS, drawMeow, stickerStroke } from "./rig-paint";
import {
	COS_ELEV,
	projectPoint,
	SIN_ELEV,
	type Skeleton,
	type SkeletonPose,
	solveSkeleton,
} from "./rig-solve";

export interface FxOptions {
	/** "back" 只画后层；"front" 只画前层；缺省两层都画 */
	layer?: "back" | "front";
	view?: [number, number, number, number];
	x?: number;
	y?: number;
	scale?: number;
}

/**
 * 画所有表情特效；skeleton 可预先传入避免重复求解（正常由 draw 传入）。
 * 没有任何特效开启时直接返回，不产生任何画布调用。
 */
export function drawFx(
	ctx: CanvasRenderingContext2D,
	pose: SkeletonPose & {
		fx?: {
			zzz?: number;
			hearts?: number;
			stars?: number;
			impactL?: number;
			impactR?: number;
			purr?: number;
			meow?: number;
			loud?: number;
			boil?: number;
			phase?: number;
		};
	},
	opts: FxOptions = {},
	skeleton?: Skeleton,
): void {
	const fx = pose.fx ?? {};
	if (
		!(
			(fx.zzz ?? 0) > 0.01 ||
			(fx.hearts ?? 0) > 0.01 ||
			(fx.stars ?? 0) > 0.01 ||
			(fx.impactL ?? 0) > 0.01 ||
			(fx.impactR ?? 0) > 0.01 ||
			(fx.purr ?? 0) > 0.01 ||
			(fx.meow ?? 0) > 0.01
		)
	) {
		return;
	}
	const rig = skeleton ?? solveSkeleton(pose);
	const phase = (((fx.phase || 0) % 1) + 1) % 1;
	const wantsFront = opts.layer !== "back";
	const wantsBack = opts.layer !== "front";
	ctx.save();
	if (!skeleton) {
		ctx.translate(opts.x || 0, opts.y || 0);
		ctx.scale(opts.scale || 1, opts.scale || 1);
	}
	const headProj = projectPoint(rig.head);
	const baseAlpha = ctx.globalAlpha;
	const sinE = SIN_ELEV;
	const cosE = COS_ELEV;

	// —— 星星：绕着脑袋转圈，按深度排在头前/头后 ——
	const starAmt = fx.stars ?? 0;
	if (starAmt > 0.01) {
		const count = 5;
		const radius = 24 * (0.7 + 0.3 * starAmt);
		const height = rig.head.y + 40;
		const stars: { x: number; y: number; z: number }[] = [];
		for (let i = 0; i < count; i++) {
			const angle = (i / count + phase) * Math.PI * 2;
			stars.push(
				vec3(
					rig.head.x + Math.cos(angle) * radius,
					height + 1.5 * Math.sin(2 * angle),
					rig.head.z + Math.sin(angle) * radius,
				),
			);
		}
		stars.sort((a, b) => a.z - b.z);
		for (const star of stars) {
			if (star.z < rig.head.z ? !wantsBack : !wantsFront) continue;
			const p = projectPoint(star);
			const size =
				4.1 *
				(0.85 + (0.15 * (star.z - rig.head.z)) / radius) *
				mix(0.4, 1, starAmt);
			ctx.globalAlpha = baseAlpha * clamp(1.5 * starAmt, 0, 1);
			stickerStroke(
				ctx,
				() => {
					ctx.beginPath();
					for (let i = 0; i < 10; i++) {
						const a = -Math.PI / 2 + (i * Math.PI) / 5;
						const r = i & 1 ? 0.52 * size : size;
						if (i) ctx.lineTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r);
						else ctx.moveTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r);
					}
					ctx.closePath();
				},
				COLORS.amber,
				null,
				0,
			);
		}
	}

	// —— Zzz：睡觉时从头顶飘出的三个 Z ——
	const zzzAmt = fx.zzz ?? 0;
	if (wantsFront && zzzAmt > 0.01) {
		for (let i = 0; i < 3; i++) {
			const t = (phase + i / 3) % 1;
			const alpha =
				smoothstep(0, 0.18, t) * (1 - smoothstep(0.72, 1, t)) * zzzAmt;
			if (alpha < 0.02) continue;
			const size = mix(2.4, 5.4, t);
			const x = headProj.x + 17 + 17 * t + 2.2 * Math.sin(7 * t);
			const y = headProj.y - 20 - 30 * t;
			const tilt = 0.1 * Math.sin(6 * t) - 0.14;
			ctx.globalAlpha = baseAlpha * alpha;
			ctx.save();
			ctx.translate(x, y);
			ctx.rotate(tilt);
			stickerStroke(
				ctx,
				() => {
					ctx.beginPath();
					ctx.moveTo(0.8 * -size, -size);
					ctx.lineTo(0.8 * size, -size);
					ctx.lineTo(0.8 * -size, size);
					ctx.lineTo(0.8 * size, size);
				},
				null,
				"#3a3a3a",
				mix(1.5, 2.2, t),
			);
			ctx.restore();
		}
	}

	// —— 爱心：从脸颊两侧飘起 ——
	const heartsAmt = fx.hearts ?? 0;
	if (wantsFront && heartsAmt > 0.01) {
		for (let i = 0; i < 3; i++) {
			const t = (phase + i / 3) % 1;
			const alpha =
				smoothstep(0, 0.15, t) * (1 - smoothstep(0.7, 1, t)) * heartsAmt;
			if (alpha < 0.02) continue;
			const side = i === 1 ? -1 : 1;
			const size = mix(2.6, 4.8, smoothstep(0, 0.5, t));
			const x = headProj.x + side * (22 + 9 * t + 2.5 * Math.sin(9 * t + i));
			const y = headProj.y - 14 - 32 * t;
			ctx.globalAlpha = baseAlpha * alpha;
			ctx.save();
			ctx.translate(x, y);
			ctx.rotate(0.16 * Math.sin(8 * t + i));
			ctx.scale(size, size);
			const heart = (): void => {
				ctx.beginPath();
				ctx.moveTo(0, 1);
				ctx.bezierCurveTo(-1.5, -0.05, -1.15, -1.15, -0.5, -1.05);
				ctx.bezierCurveTo(-0.2, -1, 0, -0.75, 0, -0.5);
				ctx.bezierCurveTo(0, -0.75, 0.2, -1, 0.5, -1.05);
				ctx.bezierCurveTo(1.15, -1.15, 1.5, -0.05, 0, 1);
				ctx.closePath();
			};
			ctx.lineJoin = "round";
			ctx.strokeStyle = COLORS.sticker;
			ctx.lineWidth = 2.6 / size;
			heart();
			ctx.stroke();
			ctx.fillStyle = COLORS.amber;
			ctx.fill();
			ctx.restore();
		}
	}

	if (wantsFront && (fx.meow ?? 0) > 0.01) {
		drawMeow(ctx, rig, fx, opts, baseAlpha);
	}

	// —— 呼噜：身体两侧的声波弧线 ——
	const purrAmt = fx.purr ?? 0;
	if (wantsBack && purrAmt > 0.01) {
		const chestTop = projectPoint(lerp3(rig.chest, rig.head, 0.15));
		const pelvisX = rig.pelvis.x;
		const chestX = rig.chest.x;
		const leftEdge = Math.min(pelvisX - 17, chestX - 18, headProj.x - 24);
		const rightEdge = Math.max(pelvisX + 17, chestX + 18, headProj.x + 24);
		ctx.lineCap = "round";
		for (const side of [-1, 1]) {
			for (let i = 0; i < 3; i++) {
				const t = (2 * phase + i / 3) % 1;
				const radius = 29 + 11 * t;
				const alpha =
					smoothstep(0, 0.25, t) * (1 - smoothstep(0.55, 1, t)) * purrAmt;
				if (alpha < 0.02) continue;
				ctx.globalAlpha = baseAlpha * alpha;
				ctx.strokeStyle = COLORS.grey;
				ctx.lineWidth = 1.5;
				const sweep = 0.3;
				ctx.beginPath();
				ctx.arc(
					side > 0 ? rightEdge - 24 : leftEdge + 24,
					chestTop.y,
					radius,
					side > 0 ? -sweep : Math.PI - sweep,
					side > 0 ? sweep : Math.PI + sweep,
				);
				ctx.stroke();
			}
		}
	}

	// —— 拍击线：爪子拍地时的放射短线 ——
	const faceDir = rig._.F.dir(vec3(0, 0, 1));
	const impactL = fx.impactL || 0;
	const impactR = fx.impactR || 0;
	const both = impactL > 0.01 && impactR > 0.01;
	if (faceDir.z > 0.1 ? wantsFront : wantsBack) {
		const bursts: [number, { x: number; y: number; z: number }][] = both
			? [
					[
						Math.max(impactL, impactR),
						lerp3(rig.legFL.foot, rig.legFR.foot, 0.5),
					],
				]
			: [
					[impactL, rig.legFL.foot],
					[impactR, rig.legFR.foot],
				];
		for (const [strength, foot] of bursts) {
			if (strength < 0.01) continue;
			const groundY = pose.root.y;
			const radius = (both ? 17 : 11) + 7 * (1 - strength);
			const spike = (3 + 5 * strength) * (both ? 1.15 : 1);
			const baseAngle = Math.atan2(faceDir.x, faceDir.z);
			ctx.globalAlpha = baseAlpha * clamp(1.8 * strength, 0, 1);
			ctx.lineCap = "round";
			for (const pass of [0, 1]) {
				ctx.beginPath();
				for (let i = -2; i <= 2; i++) {
					const angle = baseAngle + 0.62 * i;
					const lenScale = i & 1 ? 0.6 : 1;
					const sinA = Math.sin(angle);
					const cosA = Math.cos(angle);
					ctx.moveTo(
						foot.x + sinA * radius,
						(foot.z + cosA * radius) * sinE - groundY * cosE,
					);
					ctx.lineTo(
						foot.x + sinA * (radius + spike * lenScale),
						(foot.z + cosA * (radius + spike * lenScale)) * sinE -
							groundY * cosE,
					);
				}
				ctx.strokeStyle = pass ? "#2b2b2b" : COLORS.sticker;
				ctx.lineWidth = pass ? 2 : 4.4;
				ctx.stroke();
			}
		}
	}
	ctx.restore();
}
