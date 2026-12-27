/**
 * WebGL2 渲染器：把 cat-cursor 的 Metal / HLSL 着色器移植为 GLSL ES 3.00。
 *
 * 每根骨头投影成一段胶囊，片元着色器对胶囊做 SDF 融合，再按深度挑选最靠前的部件，
 * 画出毛色、眼睛、嘴、描边与地面阴影。整只猫只用一个全屏三角形 + 一批 vec4 图元，
 * 画布大小就是猫的包围盒（240 × 220 单位），不需要整屏 canvas。
 */
import { CANVAS_W, MAX_PRIMS, type RigFrame } from "./rig";

const VERTEX_SHADER = `#version 300 es
void main() {
    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT_SHADER_BODY = `#version 300 es
precision highp float;

uniform vec4 u[16];
uniform vec4 prims[${MAX_PRIMS * 5}];

out vec4 fragColor;

// u 的布局（每项一个 vec4）：
// 0 view(x 像素/单位, y 画布高, z 图元数, w 时间)  1 headC  2 headF  3 headL  4 headU
// 5 fur  6 fur2  7 eye  8 pupil  9 outline  10 line  11 inner  12 acc
// 13 p1(花纹, 描边宽, 眼睛模式, 睁眼)  14 p2(嘴, 加载转圈, 鼻子, 眼睛大小)  15 p3(影浓, 瞳孔, 动物, -)
#define VIEW u[0]
#define HEADC u[1]
#define HEADF u[2]
#define HEADL u[3]
#define HEADU u[4]
#define FUR u[5]
#define FUR2 u[6]
#define EYE u[7]
#define PUPIL u[8]
#define OUTLINE u[9]
#define LINEC u[10]
#define INNER u[11]
#define ACC u[12]
#define P1 u[13]
#define P2 u[14]
#define P3 u[15]

float cross2(vec2 a, vec2 b) { return a.x * b.y - a.y * b.x; }

// 两端半径不同的胶囊的精确距离
float cone(vec2 p, vec2 a, vec2 b, float ra, float rb) {
    vec2 ba = b - a; float l2 = dot(ba, ba), dr = ra - rb;
    if (l2 <= dr * dr + 1e-4) return min(length(p - a) - ra, length(p - b) - rb);
    float l = sqrt(l2); vec2 d = ba / l, q = p - a; vec2 w = vec2(abs(cross2(d, q)), dot(d, q));
    float s = dr / l, c = sqrt(1.0 - s * s), k = dot(w, vec2(-s, c));
    if (k < 0.0) return length(w) - ra;
    if (k > c * l) return length(w - vec2(0.0, l)) - rb;
    return dot(w, vec2(c, s)) - ra;
}
float smin(float a, float b, float k) { if (k < 0.01) return min(a, b); float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float cover(float d, float aa) { return clamp(0.5 - d / aa, 0.0, 1.0); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }

vec4 shade(vec2 at) {
    float s = VIEW.x, aa = 1.3 / s;
    // WebGL 的 gl_FragCoord 原点在左下、y 向上，正好与 rig 的画布坐标一致
    vec2 p = at / s;
    int n = int(VIEW.z);
    float D = 1e3, best = -1e4, nearest = 1e3, S = 1e3, dh = 1e3, headZ = -1e4, dl = 1e3, legZ = -1e4;
    float dEar = 1e3, dEar2 = 1e3, contact = 1e3;
    int win = 0, nearIdx = 0; float wt = 0.0, nt = 0.0; vec3 nrm = vec3(0.0, 0.0, 1.0);
    for (int i = 0; i < n; i++) {
        vec4 qa = prims[i * 5];
        vec4 qb = prims[i * 5 + 1];
        vec4 qsh = prims[i * 5 + 2];
        // 快速剔除：离这段骨头的胶囊和它投在地面的影子都足够远时，跳过整个图元。
        // 身体部分超过半径 + 11（smin 最大 9 的修正 + 描边外光晕 6.9）就不影响任何输出，
        // 影子按地面压扁系数 2.1 折算到画布 y 方向；只跳过不影响可见结果的图元。
        float mr = max(qa.w, qb.w);
        float padB = mr + 11.0;
        float padS = mr * 0.85 + 12.0;
        float padX = max(padB, padS);
        float padSY = padS * 0.47619;
        if (p.x < min(min(qa.x, qb.x), qsh.x) - padX || p.x > max(max(qa.x, qb.x), qsh.x) + padX ||
            p.y < min(min(qa.y, qb.y), qsh.y - padSY) - padB || p.y > max(max(qa.y, qb.y), qsh.y + padSY) + padB) continue;
        vec4 qup = prims[i * 5 + 3];
        vec4 qinfo = prims[i * 5 + 4];
        float d = cone(p, qa.xy, qb.xy, qa.w, qb.w);
        D = smin(D, d, qup.w);
        vec2 ba = qb.xy - qa.xy; float t = clamp(dot(p - qa.xy, ba) / max(dot(ba, ba), 1e-3), 0.0, 1.0);
        float r = mix(qa.w, qb.w, t), z = mix(qa.z, qb.z, t);
        int part = int(qinfo.x);
        if (d < nearest) { nearest = d; nearIdx = i; nt = t; }
        if (d < 0.0) {
            vec2 off = p - mix(qa.xy, qb.xy, t); float h = sqrt(max(r * r - dot(off, off), 0.0));
            float zz = z + h;
            if (zz > best) { best = zz; win = i; wt = t; nrm = vec3(off, h) / r; }
        }
        if (part == 2) { if (d < dh) { dh = d; headZ = z; } }
        if ((part == 4 || part == 6) && d > 0.0 && d < dl) { dl = d; legZ = z; }
        if (part == 8) { if (qinfo.w > 0.0) dEar = min(dEar, d); else dEar2 = min(dEar2, d); }
        // 影子贴在地面上，所以和地面一样被压扁
        vec2 gy = vec2(1.0, 2.1); float ds = cone(p * gy, qsh.xy * gy, qsh.zw * gy, qa.w * 0.85, qb.w * 0.85);
        S = smin(S, ds, 6.0); if (part == 7) contact = min(contact, ds);
    }
    if (best < -9e3) { win = nearIdx; wt = nt; }
    vec4 wa = prims[win * 5];
    vec4 wb = prims[win * 5 + 1];
    vec4 wup = prims[win * 5 + 3];
    vec4 winfo = prims[win * 5 + 4];
    int part = int(winfo.x), pat = int(P1.x);
    float T = mix(winfo.y, winfo.z, wt), dorsal = dot(nrm, wup.xyz);
    vec3 vF = HEADF.xyz, vL = HEADL.xyz, vU = HEADU.xyz;
    vec2 hq = (p - HEADC.xy) / HEADC.w; float hh = 1.0 - dot(hq, hq);
    vec3 hv = vec3(hq, sqrt(max(hh, 0.0)));
    float f = dot(hv, vF), l = dot(hv, vL), uu = dot(hv, vU);
    bool isHead = part == 2 || part == 12;

    vec3 col = FUR.rgb; float m = 0.0;
    if (part <= 9 || part == 12) {
        if (pat == 1) {
            float wv = 0.04 * sin(dorsal * 5.0);
            if (part == 0 || part == 1) {
                float b = abs(fract((T + (part == 1 ? 0.1 : 0.0) + wv) * 3.4) - 0.5) * 2.0;
                m = smoothstep(0.0, 0.12, b - mix(1.02, 0.60, clamp(dorsal * 0.75 + 0.55, 0.0, 1.0)));
            } else if (part == 9) {
                float b = abs(fract(T * 5.5) - 0.5) * 2.0; m = smoothstep(0.0, 0.15, b - 0.5);
            } else if (part >= 3 && part <= 6) {
                float b = abs(fract(T * 4.0 + 0.2) - 0.5) * 2.0; m = smoothstep(0.0, 0.15, b - 0.72) * step(0.2, T);
            } else if (part == 2 && hh > 0.0) {
                for (int k = -1; k <= 1; k++) {
                    float len = k == 0 ? 0.30 : 0.42;
                    m = max(m, (1.0 - smoothstep(0.03, 0.065, abs(l - float(k) * 0.2))) * smoothstep(len, len + 0.08, uu));
                }
                if (abs(l) > 0.72) m = max(m, 1.0 - smoothstep(0.03, 0.06, min(abs(uu - 0.02), abs(uu + 0.24))));
            }
        } else if (pat == 2) {
            if (part == 0) m = smoothstep(0.12, 0.2, -dorsal - 0.1);
            if (part == 1) m = smoothstep(0.0, 0.1, -dorsal - 0.15);
            if (part == 7) m = 1.0;
            if (part == 4 || part == 6) m = smoothstep(0.72, 0.76, T);
            if (part == 9) m = smoothstep(0.74, 0.76, T);
            if (part == 2 && hh > 0.0 && f > 0.0) m = max(
                smoothstep(0.0, 0.06, 0.50 - length(vec2(l * 0.95, uu + 0.52))),
                smoothstep(0.0, 0.03, 0.10 - abs(l) - max(0.0, uu) * 0.12) * step(uu, 0.7) * step(-0.5, uu) * (P3.z == 1.0 ? 0.0 : 1.0));
            if (part == 12) m = step(dorsal, 0.25);
        } else if (pat == 3) {
            if (part == 0) m = step(0.42, sin(T * 6.5 + 1.2) * 0.7 + dorsal * 0.75);
            if (part == 2 && hh > 0.0) m = step(0.0, l * 1.1 + uu * 0.55 - 0.28 + 0.06 * sin(uu * 9.0));
            if (part == 8) m = winfo.w > 0.0 ? 1.0 : 0.0;
            if (part == 9) m = step(0.35, T);
            if (part == 5) m = step(T, 0.3);
            if (P3.z == 4.0 && part == 8) m = 1.0;
        } else if (pat == 4) {
            if (part >= 7 && part <= 9) m = 1.0;
            if (part == 4 || part == 6) m = smoothstep(0.45, 1.0, T);
            if (part == 2 && hh > 0.0) m = 1.0 - smoothstep(0.45, 0.95, length(vec2(l, uu + 0.22)) + (f < 0.0 ? 1.0 : 0.0));
            if (part == 12) m = 1.0;
        } else if (pat == 5) {
            vec2 g = part == 2 ? vec2(l, uu) * 2.6 + 7.0 : vec2(T * 4.0 + float(part) * 3.1, dorsal * 2.1 + 9.0);
            vec2 c = floor(g), o = fract(g) - 0.5; float r = hash(c);
            m = r > 0.3 ? 1.0 - smoothstep(0.2, 0.28, length(o - (r - 0.5) * 0.3)) : 0.0;
            if (part == 2 && f > 0.3 && uu < 0.25) m = 0.0;
            if (part == 7) m = 0.0;
        } else if (pat >= 6) {
            // 超级英雄紧身衣（保留原着色器的完整分支；黑猫用不到）
            if (part <= 1 || (part >= 3 && part <= 7)) m = 1.0;
            if (part == 2 && hh > 0.0 && f > 0.0) {
                float se = aa / HEADC.w;
                if (pat == 6) m = cover(max(abs(uu - 0.03) - 0.27 + 0.10 * abs(l) - 0.05 * (1.0 - smoothstep(0.0, 0.12, abs(l))), abs(l) - 0.93), se * 1.5);
                else m = 1.0 - cover(length(vec2(l * 0.92, uu + 0.62)) - 0.46, se * 1.5);
            } else if (part == 2 && pat == 7) m = 1.0;
            if (part == 2 && pat == 6 && hh > 0.0 && f <= 0.0) m = 1.0 - smoothstep(0.08, 0.12, abs(uu - 0.03));
            if (part == 8 && pat == 7) m = 1.0;
        }
        col = mix(col, FUR2.rgb, clamp(m, 0.0, 1.0));
        if (pat >= 6) {
            // 靴子和腰带用披风的颜色
            float ac = part == 7 ? 1.0 : (part == 4 || part == 6) ? smoothstep(0.70, 0.74, T) : part == 0 ? 1.0 - smoothstep(0.055, 0.075, abs(T - 0.30)) : 0.0;
            col = mix(col, ACC.rgb, ac);
        }
        if (P3.z == 1.0 && part == 7 && pat < 6) col = INNER.rgb;             // 狐狸的白袜子
        if (P3.z == 3.0 && part == 12) col = FUR2.rgb;                         // 熊的吻部
        if (part == 8 && P3.z != 4.0) {                                        // 耳朵内侧
            float d = winfo.w > 0.0 ? dEar : dEar2, low = P3.z == 3.0 ? 1.0 : smoothstep(0.12, 0.5, T);
            col = mix(col, INNER.rgb, cover(d + 2.9, aa * 2.0) * smoothstep(0.15, 0.4, vF.z) * low);
        }
    } else if (part == 10) col = ACC.rgb * mix(0.86, 1.0, clamp(nrm.y + 0.7, 0.0, 1.0));
    else if (part == 11) col = vec3(0.985, 0.98, 0.96) * mix(0.9, 1.0, clamp(nrm.y + 0.8, 0.0, 1.0));
    if (part == 11 && P2.z < 5.0 && P3.w == 1.0) col = vec3(0.95, 0.75, 0.25) * mix(0.8, 1.05, clamp(nrm.y + 0.7, 0.0, 1.0));

    // 越靠近地面略微压暗，浅色毛会更有体积感
    col *= mix(vec3(0.945, 0.925, 0.90), vec3(1.0), smoothstep(-3.0, -0.6, (p.y - HEADC.y) / HEADC.w));

    // 头或腿压在身体上时的一道软折痕
    if (!isHead && part != 8 && part < 10 && headZ > best && dh > 0.0) col = mix(col, LINEC.rgb, cover(abs(dh - 0.5) - 0.3, aa) * 0.85 * smoothstep(0.12, 0.4, vF.z) * smoothstep(-0.35, 0.75, dot(normalize(p - HEADC.xy), normalize(vec2(-vF.x, -0.45)))));
    if (part < 8 && !isHead && legZ + 2.0 > best && dl < 2.0) col = mix(col, LINEC.rgb, cover(abs(dl - 0.4) - 0.25, aa) * 0.55);

    // 脸
    if (isHead && hh > 0.0 && f > 0.0) {
        float es = 0.245 * P2.w, ex = 0.43;
        vec2 e = vec2(abs(l) - ex, uu - 0.03) / es;
        float fw = max(aa / HEADC.w / es * 1.1 / max(0.3, abs(f)), 0.02);
        if (abs(l) < 1.0) {
            int mode = int(P1.z); float open = P1.w;
            if (mode == 0 && open < 0.25) mode = 2;
            if (mode == 0) {
                vec2 g = vec2(e.x, e.y / mix(0.4, 1.0, open)); float r = length(g);
                col = mix(col, EYE.rgb, cover(r - 1.0, fw));
                col = mix(col, PUPIL.rgb, cover(r - P3.y, fw));
                float gl = P3.y > 0.8 ? 0.24 : 0.15;                          // 高光，两只眼睛在同一侧
                col = mix(col, vec3(1.0), cover(length(g - vec2(-0.24, 0.30)) - gl, fw));
            } else if (mode == 3) {
                float r = length(e), a = atan(e.y, e.x) / 6.28318 * (l > 0.0 ? 1.0 : -1.0);
                float sp = abs(fract(r * 2.1 - a - VIEW.w * 1.5) - 0.5) * 2.0;
                col = mix(col, EYE.rgb, cover(r - 1.05, fw) * smoothstep(0.35, 0.6, sp));
            } else {
                float sg = mode == 1 ? 1.0 : -1.0; vec2 g = vec2(e.x, (e.y * sg + 0.45));
                float arc = max(abs(length(g) - 1.0) - 0.17, -(g.y - 0.25));
                vec3 ec = dot(abs(EYE.rgb - FUR.rgb), vec3(1.0)) > 0.5 && P3.y < 0.8 ? EYE.rgb : PUPIL.rgb;
                if (dot(abs(ec - FUR.rgb), vec3(1.0)) < 0.3) ec = EYE.rgb;
                col = mix(col, ec, cover(arc, fw));
            }
        }
        float fa = aa / HEADC.w * 1.2;
        if (P2.x > 0.03) {
            // 张嘴
            float k = P2.x; vec2 g = vec2(l, uu + 0.42);
            float mth = max(length(g / vec2(0.20, 0.30 * k)) - 1.0, (g.y - 0.12 * k) / 0.2) * 0.2;
            col = mix(col, vec3(0.66, 0.13, 0.18), cover(mth, fa));
            col = mix(col, vec3(0.95, 0.50, 0.52), cover(max(mth, (length((g + vec2(0.0, 0.22 * k)) / vec2(0.13, 0.12)) - 1.0) * 0.12), fa));
            float tooth = max(abs(abs(l) - 0.09) - 0.035 * clamp((g.y + 0.02) / (0.12 * k), 0.0, 1.0), -g.y - 0.02);
            col = mix(col, vec3(1.0), cover(max(tooth, mth), fa) * step(0.4, k));
        }
        if (P2.y >= 0.0) {
            // 额头上的加载转圈
            vec2 g = vec2(l, uu - 0.52); float r = length(g), a = atan(g.x, g.y) / 6.28318;
            float cell = floor(a * 8.0 + 0.5), ca = cell / 8.0 * 6.28318; vec2 c = vec2(sin(ca), cos(ca)) * 0.155;
            float on = fract(cell / 8.0 - P2.y);
            vec3 sc = dot(FUR.rgb, vec3(0.33)) > 0.5 ? vec3(0.1) : vec3(1.0);
            col = mix(col, sc, cover(length(g - c) - 0.036, fa) * mix(0.15, 1.0, on * on) * step(r, 0.3));
        }
    }
    if ((P2.z > 0.0 || P3.z == 1.0 || P3.z == 4.0) && isHead && vF.z > -0.25) {
        // 鼻子，坐在吻部尖端
        float reach = P3.z == 1.0 ? 1.34 : (P3.z == 4.0 ? 1.36 : (P3.z == 3.0 ? 1.12 : 0.97));
        vec2 c = HEADC.xy + (vF.xy * reach - vU.xy * (reach > 1.05 ? 0.24 : 0.26)) * HEADC.w;
        vec2 g = (p - c) / HEADC.w; vec3 nc = reach > 1.05 ? vec3(0.1, 0.07, 0.07) : vec3(0.93, 0.50, 0.55);
        float w2 = (reach > 1.05 ? 0.15 : 0.085) * max(0.55, abs(vF.z)), h2 = reach > 1.05 ? 0.11 : 0.06;
        col = mix(col, nc, cover((length(g / vec2(w2, h2)) - 1.0) * h2, aa / HEADC.w));
    }

    float inside = cover(D, aa), ow = P1.y, rim = cover(D - ow, aa);
    // 反向 smoothstep 改写为 1 - smoothstep(小, 大, x)，避免部分驱动上未定义的行为
    float shadow = P3.x * (0.85 * (1.0 - smoothstep(-12.0, 9.0, S)) + 0.75 * (1.0 - smoothstep(-5.0, 8.0, contact)));
    float halo = 0.10 * (1.0 - smoothstep(ow, ow + 3.5, D));                  // 让白边在白底页面上也看得清
    vec4 c = vec4(0.0, 0.0, 0.0, max(shadow, halo));
    c = c * (1.0 - rim) + vec4(OUTLINE.rgb, 1.0) * rim;
    c = c * (1.0 - inside) + vec4(col, 1.0) * inside;
    return c;
}

`;

/**
 * 毛色花纹的边缘很硬，颜色变化处用四次偏移采样抗锯齿（与原着色器一致）。
 * 单独拆出来是为了在高分屏上编译一个不带超采样的轻量版本（见 fragmentShader）。
 */
const AA_MAIN = `
void main() {
    vec4 c = shade(gl_FragCoord.xy);
    vec3 e = fwidth(c.rgb);
    if (max(e.x, max(e.y, e.z)) < 0.06) {
        fragColor = c;
        return;
    }
    fragColor = (shade(gl_FragCoord.xy + vec2(-0.125, -0.375)) + shade(gl_FragCoord.xy + vec2(0.375, -0.125)) + shade(gl_FragCoord.xy + vec2(-0.375, 0.125)) + shade(gl_FragCoord.xy + vec2(0.125, 0.375))) * 0.25;
}`;

const FAST_MAIN = `
void main() {
    fragColor = shade(gl_FragCoord.xy);
}`;

/**
 * 高分屏（画布每单位 ≥ 1 像素）用不带 4x 超采样的变体：边缘本身已经足够细腻，
 * 直接编译掉 4 次额外采样（在部分软件渲染器上运行时分支也会被展开执行，所以做成编译期变体）。
 */
function fragmentShader(antialias: boolean): string {
	return `${FRAGMENT_SHADER_BODY}${antialias ? AA_MAIN : FAST_MAIN}`;
}

export interface CatRenderer {
	draw(frame: RigFrame): void;
	dispose(): void;
}

/** 创建 WebGL2 渲染器；浏览器不支持或着色器编译失败时返回 null（此时不要隐藏系统光标）。 */
export function createCatRenderer(
	canvas: HTMLCanvasElement,
): CatRenderer | null {
	// 调用方先按 DPR 设好画布像素尺寸；低分辨率（每单位不足 1 像素）才需要 4x 超采样抗锯齿
	const antialias = canvas.width / CANVAS_W < 1;
	const gl = canvas.getContext("webgl2", {
		alpha: true,
		premultipliedAlpha: true,
		antialias: false,
		depth: false,
		stencil: false,
	});
	if (!gl) return null;

	let program: WebGLProgram | null = null;
	let uLoc: WebGLUniformLocation | null = null;
	let pLoc: WebGLUniformLocation | null = null;
	let vao: WebGLVertexArrayObject | null = null;
	let disposed = false;

	const compile = (type: number, source: string): WebGLShader | null => {
		const shader = gl.createShader(type);
		if (!shader) return null;
		gl.shaderSource(shader, source);
		gl.compileShader(shader);
		if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
			console.error(
				"[cat-cursor] 着色器编译失败:",
				gl.getShaderInfoLog(shader),
			);
			gl.deleteShader(shader);
			return null;
		}
		return shader;
	};

	const setup = (): boolean => {
		const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
		const fs = compile(gl.FRAGMENT_SHADER, fragmentShader(antialias));
		if (!vs || !fs) {
			if (vs) gl.deleteShader(vs);
			if (fs) gl.deleteShader(fs);
			return false;
		}
		const prog = gl.createProgram();
		if (!prog) {
			gl.deleteShader(vs);
			gl.deleteShader(fs);
			return false;
		}
		gl.attachShader(prog, vs);
		gl.attachShader(prog, fs);
		gl.linkProgram(prog);
		gl.deleteShader(vs);
		gl.deleteShader(fs);
		if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
			console.error("[cat-cursor] 着色器链接失败:", gl.getProgramInfoLog(prog));
			gl.deleteProgram(prog);
			return false;
		}
		program = prog;
		uLoc =
			gl.getUniformLocation(prog, "u") ?? gl.getUniformLocation(prog, "u[0]");
		pLoc =
			gl.getUniformLocation(prog, "prims") ??
			gl.getUniformLocation(prog, "prims[0]");
		if (!uLoc || !pLoc) return false;
		if (!vao) vao = gl.createVertexArray();
		return vao !== null;
	};

	if (!setup()) return null;

	// 驱动重置或显存吃紧时上下文会丢失：恢复后重新编译即可，猫的逻辑不受影响
	const onLost = (event: Event): void => {
		event.preventDefault();
		program = null;
		uLoc = null;
		pLoc = null;
	};
	const onRestored = (): void => {
		vao = null;
		setup();
	};
	canvas.addEventListener("webglcontextlost", onLost);
	canvas.addEventListener("webglcontextrestored", onRestored);

	return {
		draw(frame: RigFrame): void {
			if (
				disposed ||
				!program ||
				!vao ||
				!uLoc ||
				!pLoc ||
				frame.primCount === 0
			)
				return;
			const w = canvas.width;
			const h = canvas.height;
			if (w < 1 || h < 1) return;
			// 着色器需要的像素密度与画布像素高，每帧同步（画布尺寸变化后立即生效）
			frame.uniforms[0] = w / CANVAS_W;
			frame.uniforms[1] = h;
			gl.viewport(0, 0, w, h);
			gl.disable(gl.BLEND);
			gl.clearColor(0, 0, 0, 0);
			gl.clear(gl.COLOR_BUFFER_BIT);
			gl.useProgram(program);
			gl.bindVertexArray(vao);
			gl.uniform4fv(uLoc, frame.uniforms);
			gl.uniform4fv(pLoc, frame.prims);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
			gl.bindVertexArray(null);
		},
		dispose(): void {
			disposed = true;
			canvas.removeEventListener("webglcontextlost", onLost);
			canvas.removeEventListener("webglcontextrestored", onRestored);
			if (program) gl.deleteProgram(program);
			if (vao) gl.deleteVertexArray(vao);
			program = null;
			vao = null;
		},
	};
}
