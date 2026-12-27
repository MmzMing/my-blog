/**
 * 黑猫的动作系统：移植自 cat-cursor 的 Sources/Pose.swift（与 windows/Pose.cs 对照）。
 *
 * Pose 是一组用弹簧互相追赶的关节目标；Animator 把「猫在干什么」翻译成姿态目标，
 * 让每个关节按各自的刚度与阻尼平滑地追过去，所以换动作时身体会自然地甩一下。
 *
 * Pose 的数值存在一个 42 个 float 的扁平数组里（顺序与 Swift 结构体内存布局一致），
 * 弹簧可以像原实现那样直接遍历内存；对外的 Vec3 字段返回写穿的引用，写法保持原样。
 */
import {
	add3,
	clamp01,
	frac,
	randomRange,
	smooth,
	type Vec3,
	v3,
	wrapAngle,
} from "./math";
import { Plaything, pickToy, toyHappy, toyPose } from "./toys";

export enum Act {
	Idle = "idle",
	Walk = "walk",
	Run = "run",
	Sit = "sit",
	Loading = "loading",
	Sleep = "sleep",
	Wake = "wake",
	LeftPaw = "leftPaw",
	RightPaw = "rightPaw",
	BothPaws = "bothPaws",
	Drag = "drag",
	Fall = "fall",
	Purr = "purr",
	Stretch = "stretch",
	Meow = "meow",
	Roll = "roll",
	Play = "play",
}

export enum EyeMode {
	Open = 0,
	Happy = 1,
	Closed = 2,
	Dizzy = 3,
}

/** 一次动作的时长；null 表示一直持续到情境改变。 */
export function actDuration(act: Act): number | null {
	switch (act) {
		case Act.LeftPaw:
		case Act.RightPaw:
			return 0.42;
		case Act.BothPaws:
			return 0.5;
		case Act.Fall:
			return 2.6;
		case Act.Purr:
			return 2.0;
		case Act.Stretch:
			return 1.3;
		case Act.Wake:
			return 0.9;
		case Act.Meow:
			return 1.1;
		default:
			return null;
	}
}

const FIELDS = 42;
const HIP = 0;
const CHEST = 3;
const HEAD = 6;
const FL = 9;
const FR = 12;
const HL = 15;
const HR = 18;
const TAIL_BASE = 21;
const HEAD_YAW = 24;
const HEAD_PITCH = 25;
const HEAD_ROLL = 26;
const EAR_BACK = 27;
const TAIL_UP = 28;
const TAIL_CURL = 29;
const TAIL_SIDE = 30;
const TAIL_SIDE_CURL = 31;
const ROLL_X = 32;
const ROLL_Y = 33;
const LIFT = 34;
const HIP_R = 35;
const CHEST_R = 36;
const EYE_OPEN = 37;
const MOUTH = 38;
const TUCK = 39;
const SQUASH = 40;
const TAIL_WAVE = 41;

const REST = new Float32Array(FIELDS);
REST.set(
	[
		-17, 0, 33, 11, 0, 34, 23, 0, 58, 13, 7, 5, 13, -7, 5, -20, 7.5, 5, -20,
		-7.5, 5, -11, 0, 7,
	],
	HIP,
);
REST[HEAD_PITCH] = 0.24;
REST[TAIL_UP] = 0.98;
REST[TAIL_CURL] = 0.135;
REST[HIP_R] = 14.5;
REST[CHEST_R] = 13.5;
REST[EYE_OPEN] = 1;
REST[TAIL_WAVE] = 0.1;

/** 每个关节跟随目标的速度；1 = 直接跟，越松的部件摆得越厉害。 */
const SPEED = new Float32Array(FIELDS);
SPEED.set(
	[
		1, 1, 1, 1, 1, 1, 0.82, 0.82, 0.82, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5,
		1.5, 1.5, 1.5, 1.5, 1, 1, 1,
	],
	HIP,
);
SPEED.set(
	[
		0.8, 0.8, 0.7, 0.95, 0.55, 0.42, 0.5, 0.4, 0.8, 0.8, 1, 1, 1, 2, 1.4, 1.2,
		0.9, 0.6,
	],
	HEAD_YAW,
);

/** 阻尼：越大越不容易冲过头（1 = 不冲过头）。 */
const CALM = new Float32Array(FIELDS);
CALM.set(
	[
		0.68, 0.68, 0.68, 0.68, 0.68, 0.68, 0.55, 0.55, 0.55, 1, 1, 1, 1, 1, 1, 1,
		1, 1, 1, 1, 1, 1, 1, 1,
	],
	HIP,
);
CALM.set(
	[
		0.6, 0.5, 0.5, 0.35, 0.75, 0.7, 0.5, 0.55, 0.8, 1, 0.8, 0.6, 0.6, 1, 0.7, 1,
		0.34, 1,
	],
	HEAD_YAW,
);

/** 直接读写扁平数组的 Vec3 视图，`p.head.z += x` 这类写法才能写回 Pose。 */
class Vec3Ref implements Vec3 {
	constructor(
		private readonly data: Float32Array,
		private readonly offset: number,
	) {}

	get x(): number {
		return this.data[this.offset];
	}
	set x(value: number) {
		this.data[this.offset] = value;
	}
	get y(): number {
		return this.data[this.offset + 1];
	}
	set y(value: number) {
		this.data[this.offset + 1] = value;
	}
	get z(): number {
		return this.data[this.offset + 2];
	}
	set z(value: number) {
		this.data[this.offset + 2] = value;
	}
}

export class Pose {
	readonly data: Float32Array;

	constructor() {
		this.data = new Float32Array(FIELDS);
		this.reset();
	}

	reset(): void {
		this.data.set(REST);
	}

	get hip(): Vec3Ref {
		return new Vec3Ref(this.data, HIP);
	}
	set hip(v: Vec3) {
		this.setV3(HIP, v);
	}
	get chest(): Vec3Ref {
		return new Vec3Ref(this.data, CHEST);
	}
	set chest(v: Vec3) {
		this.setV3(CHEST, v);
	}
	get head(): Vec3Ref {
		return new Vec3Ref(this.data, HEAD);
	}
	set head(v: Vec3) {
		this.setV3(HEAD, v);
	}
	get fl(): Vec3Ref {
		return new Vec3Ref(this.data, FL);
	}
	set fl(v: Vec3) {
		this.setV3(FL, v);
	}
	get fr(): Vec3Ref {
		return new Vec3Ref(this.data, FR);
	}
	set fr(v: Vec3) {
		this.setV3(FR, v);
	}
	get hl(): Vec3Ref {
		return new Vec3Ref(this.data, HL);
	}
	set hl(v: Vec3) {
		this.setV3(HL, v);
	}
	get hr(): Vec3Ref {
		return new Vec3Ref(this.data, HR);
	}
	set hr(v: Vec3) {
		this.setV3(HR, v);
	}
	get tailBase(): Vec3Ref {
		return new Vec3Ref(this.data, TAIL_BASE);
	}
	set tailBase(v: Vec3) {
		this.setV3(TAIL_BASE, v);
	}

	private setV3(offset: number, v: Vec3): void {
		this.data[offset] = v.x;
		this.data[offset + 1] = v.y;
		this.data[offset + 2] = v.z;
	}

	get headYaw(): number {
		return this.data[HEAD_YAW];
	}
	set headYaw(v: number) {
		this.data[HEAD_YAW] = v;
	}
	get headPitch(): number {
		return this.data[HEAD_PITCH];
	}
	set headPitch(v: number) {
		this.data[HEAD_PITCH] = v;
	}
	get headRoll(): number {
		return this.data[HEAD_ROLL];
	}
	set headRoll(v: number) {
		this.data[HEAD_ROLL] = v;
	}
	get earBack(): number {
		return this.data[EAR_BACK];
	}
	set earBack(v: number) {
		this.data[EAR_BACK] = v;
	}
	get tailUp(): number {
		return this.data[TAIL_UP];
	}
	set tailUp(v: number) {
		this.data[TAIL_UP] = v;
	}
	get tailCurl(): number {
		return this.data[TAIL_CURL];
	}
	set tailCurl(v: number) {
		this.data[TAIL_CURL] = v;
	}
	get tailSide(): number {
		return this.data[TAIL_SIDE];
	}
	set tailSide(v: number) {
		this.data[TAIL_SIDE] = v;
	}
	get tailSideCurl(): number {
		return this.data[TAIL_SIDE_CURL];
	}
	set tailSideCurl(v: number) {
		this.data[TAIL_SIDE_CURL] = v;
	}
	get rollX(): number {
		return this.data[ROLL_X];
	}
	set rollX(v: number) {
		this.data[ROLL_X] = v;
	}
	get rollY(): number {
		return this.data[ROLL_Y];
	}
	set rollY(v: number) {
		this.data[ROLL_Y] = v;
	}
	get lift(): number {
		return this.data[LIFT];
	}
	set lift(v: number) {
		this.data[LIFT] = v;
	}
	get hipR(): number {
		return this.data[HIP_R];
	}
	set hipR(v: number) {
		this.data[HIP_R] = v;
	}
	get chestR(): number {
		return this.data[CHEST_R];
	}
	set chestR(v: number) {
		this.data[CHEST_R] = v;
	}
	get eyeOpen(): number {
		return this.data[EYE_OPEN];
	}
	set eyeOpen(v: number) {
		this.data[EYE_OPEN] = v;
	}
	get mouth(): number {
		return this.data[MOUTH];
	}
	set mouth(v: number) {
		this.data[MOUTH] = v;
	}
	get tuck(): number {
		return this.data[TUCK];
	}
	set tuck(v: number) {
		this.data[TUCK] = v;
	}
	get squash(): number {
		return this.data[SQUASH];
	}
	set squash(v: number) {
		this.data[SQUASH] = v;
	}
	get tailWave(): number {
		return this.data[TAIL_WAVE];
	}
	set tailWave(v: number) {
		this.data[TAIL_WAVE] = v;
	}
}

/** 每个关节挂一根弹簧，把 a 拉向 goal。v 是每个关节当前的速度。 */
function spring(
	a: Pose,
	v: Float32Array,
	goal: Pose,
	rate: number,
	dt: number,
): void {
	const steps = Math.max(1, Math.ceil(dt * 240));
	const h = dt / steps;
	const x = a.data;
	const g = goal.data;
	for (let i = 0; i < FIELDS; i++) {
		const w = rate * SPEED[i];
		const c = CALM[i];
		let u = v[i];
		for (let n = 0; n < steps; n++) {
			u = (u + w * w * h * (g[i] - x[i])) / (1 + 2 * c * w * h);
			x[i] += u * h;
		}
		v[i] = u;
	}
}

/** 把「猫在做什么」翻译成姿态，并在动作之间平滑过渡。 */
export class Animator {
	act: Act = Act.Idle;
	/** 当前动作已经播放的时间 */
	t = 0;
	/** 全局时钟，驱动呼吸、眨眼、尾巴摆动 */
	time = 0;
	readonly pose = new Pose();
	/** 每个关节的速度（弹簧状态） */
	private readonly motion = new Float32Array(FIELDS);
	private readonly goal = new Pose();
	/** 由 Follower 写入：转向速度、加速 (+) / 刹车 (-) */
	turnRate = 0;
	push = 0;
	/** 地面朝向：0 = 向右，-π/2 = 面向观众 */
	heading = -2.3;
	/** 步态相位 */
	phase = 0;
	/** 每秒步态周期数，由 Follower 写入 */
	gait = 1.3;
	/** 鼠标键还按着：让爪子停在落点 */
	held = false;
	rollAngle = 0;
	rollSpeed = 5;
	loudness = 0.7;
	/** 披风被吹起的程度（博客的黑猫没有披风，保留给 Rig 的接口） */
	wind = 0;
	private blinkAt = 2;
	private twitchAt = 3;
	/** 允许玩的玩具，以及正在玩的玩具 */
	toys: Plaything = Plaything.Yarn;
	toy: Plaything = Plaything.Yarn;
	toyTime = 0;
	/** 玩具弹出 / 收起程度 */
	toyShow = 0;

	get finished(): boolean {
		const d = actDuration(this.act);
		return d !== null && this.t >= d;
	}

	play(a: Act, restart = false): void {
		if (a === this.act && !restart) return;
		// 换动作时给 squash 一个冲量，身体会先压一下再弹回来。
		const prev = this.act;
		if (
			(prev === Act.Run && (a === Act.Idle || a === Act.Walk)) ||
			prev === Act.Roll
		) {
			this.motion[SQUASH] -= 2.6;
		} else if (a === Act.Run) {
			this.motion[SQUASH] -= 1.6;
		} else if (a === Act.Sit || a === Act.Sleep) {
			this.motion[SQUASH] -= 1.4;
		} else if (a === Act.Meow || a === Act.Purr) {
			this.motion[SQUASH] += 1.8;
		} else if (a === Act.BothPaws) {
			this.motion[SQUASH] += 2.4;
		} else if (a === Act.Stretch || a === Act.Wake) {
			this.motion[SQUASH] += 1;
		}
		this.act = a;
		this.t = 0;
		if (a === Act.Play) this.toy = pickToy(this.toys);
		if (a === Act.Roll) this.rollAngle = 0;
	}

	step(dt: number): void {
		this.time += dt;
		const windGoal =
			this.act === Act.Run
				? 1
				: this.act === Act.Walk || this.act === Act.Drag
					? 0.45
					: this.act === Act.Fall
						? 0.7
						: 0;
		this.wind += (windGoal - this.wind) * (1 - Math.exp(-7 * dt));
		const d = actDuration(this.act);
		// 按键按着时，把拍击定格在接触的那一帧。
		if (
			this.held &&
			(this.act === Act.LeftPaw ||
				this.act === Act.RightPaw ||
				this.act === Act.BothPaws) &&
			this.t > 0.16
		) {
			this.t = 0.16;
		} else {
			this.t += dt;
		}
		if (d !== null && this.t > d) this.t = d;
		if (this.act === Act.Play) this.toyTime = this.t;
		this.toyShow +=
			((this.act === Act.Play ? 1 : 0) - this.toyShow) *
			(1 - Math.exp(-(this.act === Act.Play ? 9 : 16) * dt));
		this.phase = frac(this.phase + this.gait * dt);
		if (this.act === Act.Roll) this.rollAngle += this.rollSpeed * dt;
		if (this.time > this.blinkAt + 0.16)
			this.blinkAt = this.time + randomRange(1.8, 4.5);
		if (this.time > this.twitchAt + 0.25)
			this.twitchAt = this.time + randomRange(2.5, 6);
		let rate: number;
		switch (this.act) {
			case Act.LeftPaw:
			case Act.RightPaw:
			case Act.BothPaws:
				rate = 46;
				break;
			case Act.Walk:
			case Act.Run:
			case Act.Drag:
			case Act.Roll:
				rate = 34;
				break;
			case Act.Sleep:
			case Act.Sit:
			case Act.Loading:
				rate = 11;
				break;
			case Act.Play:
				rate = 24;
				break;
			default:
				rate = 19;
		}
		// 整圈旋转会绕回，先解开再混回普通姿态。
		if (this.act !== Act.Roll && Math.abs(this.pose.rollY) > Math.PI) {
			this.pose.rollY = wrapAngle(this.pose.rollY);
			this.motion[ROLL_Y] = 0;
		}
		const goal = this.target();
		const keepRoll = this.act === Act.Roll;
		spring(this.pose, this.motion, goal, rate, Math.min(dt, 0.05));
		if (keepRoll) {
			this.pose.rollY = goal.rollY;
			this.motion[ROLL_Y] = 0;
		}
		this.pose.squash = Math.max(-0.22, Math.min(0.2, this.pose.squash));
		this.pose.eyeOpen = clamp01(this.pose.eyeOpen);
		this.pose.mouth = Math.max(0, this.pose.mouth);
		this.pose.tuck = clamp01(this.pose.tuck);
		this.pose.earBack = Math.max(-0.15, Math.min(1, this.pose.earBack));
		if (this.act !== Act.Roll) {
			this.pose.tailUp = Math.max(-0.35, this.pose.tailUp);
			this.pose.tailCurl = Math.max(-0.12, this.pose.tailCurl);
		}
	}

	get eyes(): EyeMode {
		switch (this.act) {
			case Act.Sleep:
				return this.t > 0.8 ? EyeMode.Closed : EyeMode.Open;
			case Act.Purr:
			case Act.Meow:
				return EyeMode.Happy;
			case Act.Play:
				return toyHappy(this.toy, this.t) ? EyeMode.Happy : EyeMode.Open;
			case Act.Fall:
				return EyeMode.Dizzy;
			case Act.Wake:
				return this.t < 0.55 ? EyeMode.Closed : EyeMode.Open;
			case Act.Stretch:
				return this.t > 0.35 && this.t < 0.95 ? EyeMode.Closed : EyeMode.Open;
			default:
				return EyeMode.Open;
		}
	}

	/** 朝向之外额外加的转身（转圈、呼噜时转一圈）。 */
	get spin(): number {
		switch (this.act) {
			case Act.Purr:
				return smooth(this.t / 2) * 2 * Math.PI;
			case Act.Fall:
				return smooth(this.t / 0.8) * 4 * Math.PI;
			default:
				return 0;
		}
	}

	private get viewSide(): number {
		return Math.cos(this.heading) <= 0 ? 1 : -1;
	}

	private foot(p: number, amp: number, lift: number): Vec3 {
		const q = frac(p);
		if (q < 0.55) return v3(amp * (1 - (2 * q) / 0.55), 0, 0);
		const s = (q - 0.55) / 0.45;
		return v3(amp * (-1 + 2 * smooth(s)), 0, lift * Math.sin(Math.PI * s));
	}

	private target(): Pose {
		const p = this.goal;
		p.reset();
		const t = this.t;
		const time = this.time;
		const breathe = Math.sin(time * 2.4);
		switch (this.act) {
			case Act.Idle:
			case Act.Purr:
			case Act.Meow:
			case Act.LeftPaw:
			case Act.RightPaw:
			case Act.BothPaws:
				p.head.z += breathe * 0.7;
				p.chest.z += breathe * 0.4;
				p.tailUp += Math.sin(time * 1.7) * 0.14;
				p.tailCurl += Math.sin(time * 1.7 - 0.9) * 0.1;
				p.tailSide = Math.sin(time * 1.1) * 0.3;
				break;
			case Act.Walk:
				this.walk(p);
				break;
			case Act.Run:
				this.run(p);
				break;
			case Act.Sit:
				this.sit(p);
				break;
			case Act.Play:
				toyPose(this.toy, p, t);
				break;
			case Act.Loading:
				this.sit(p);
				p.headRoll = Math.sin(time * 2.6) * 0.2;
				p.head.y = -Math.sin(time * 2.6) * 2.5;
				break;
			case Act.Sleep:
				if (t < 0.45) this.sit(p);
				else this.loaf(p);
				break;
			case Act.Wake:
				if (t < 0.12) this.loaf(p);
				else if (t < 0.65) this.bow(p);
				break;
			case Act.Stretch:
				if (t < 1.1) {
					this.bow(p);
					p.tailUp += Math.sin(time * 6) * 0.1;
				}
				break;
			case Act.Drag: {
				this.walk(p);
				// 后腿保持走路姿态，前半身压低（原实现先复制后腿再盖回去）
				const hl = { x: p.hl.x, y: p.hl.y, z: p.hl.z };
				const hr = { x: p.hr.x, y: p.hr.y, z: p.hr.z };
				this.bow(p);
				p.hl = hl;
				p.hr = hr;
				p.hip = v3(-13, 0, 35);
				p.chest = v3(15, 0, 24);
				p.head = v3(25, 0, 41);
				p.fl = v3(32, 5, 7);
				p.fr = v3(32, -5, 7);
				break;
			}
			case Act.Roll:
				p.hip = v3(-6, 0, 21);
				p.chest = v3(6, 0, 23);
				p.head = v3(9, 0, 27);
				p.hipR = 18.5;
				p.chestR = 18;
				p.fl = v3(12, 5, 11);
				p.fr = v3(12, -5, 11);
				p.hl = v3(3, 7, 7);
				p.hr = v3(3, -7, 7);
				p.headPitch = -0.7;
				p.earBack = 0.8;
				p.tuck = 1;
				p.tailBase = v3(-13, 0, -4);
				p.tailUp = -1.2;
				p.tailCurl = 0.62;
				p.tailWave = 0;
				p.rollY = this.rollAngle;
				break;
			case Act.Fall:
				p.tailUp = 0.5;
				if (t < 0.8) {
					this.run(p);
					p.head.z += 4;
				} else if (t < 2.15) {
					const k = Math.sin(time * 9) * 1.5;
					p.rollX = Math.PI * 0.9;
					p.lift = 2;
					p.hip = v3(-16, 0, 33);
					p.chest = v3(12, 0, 34);
					p.head = v3(34, 0, 37);
					p.headPitch = -0.85;
					p.headYaw = 0.35 * this.viewSide;
					p.fl = v3(14 + k, 8, 1);
					p.fr = v3(10 - k, -8, 1);
					p.hl = v3(-20 - k, 8, 1);
					p.hr = v3(-16 + k, -8, 1);
					p.tailUp = 0;
					p.tailCurl = 0.02;
				} else {
					this.loaf(p);
					p.head.z += 8;
				}
				break;
			default:
				break;
		}

		switch (this.act) {
			case Act.LeftPaw:
			case Act.RightPaw:
			case Act.BothPaws: {
				const both = this.act === Act.BothPaws;
				const hit = 0.07;
				if (t < hit) {
					// 抬爪
					const up = v3(25, 0, 32);
					p.squash = 0.07;
					if (both) {
						p.lift = 9;
						p.fl = add3(up, v3(4, 6, -6));
						p.fr = add3(up, v3(4, -6, -6));
						p.chest.z += 6;
						p.head = add3(p.head, v3(0, 0, 5));
					} else {
						p.chest = add3(p.chest, v3(0, 0, 4));
						p.head = add3(p.head, v3(-2, 0, 4));
						if (this.act === Act.LeftPaw) p.fl = add3(up, v3(0, 7, 0));
						else p.fr = add3(up, v3(0, -7, 0));
					}
				} else if (t < 0.3) {
					// 拍在指针上
					p.chest = v3(16, 0, 26);
					p.head = v3(28, 0, 45);
					p.headPitch = 0.05;
					if (both || this.act === Act.LeftPaw) p.fl = v3(32, 4, 5);
					if (both || this.act === Act.RightPaw) p.fr = v3(32, -4, 5);
					p.tailUp = 1.5;
					p.squash = both ? -0.12 : -0.07;
				}
				break;
			}
			case Act.Meow: {
				const k = smooth(t / 0.12) * (1 - smooth((t - 0.8) / 0.25));
				p.squash = 0.07 * k;
				p.headPitch = 0.24 + 0.3 * k;
				p.head.z += 3 * k;
				p.mouth = k;
				p.earBack = 0.35 * k;
				break;
			}
			case Act.Purr: {
				p.head.y = Math.sin(time * 40) * 0.5;
				p.hip.y = -Math.sin(time * 40) * 0.5;
				p.headPitch = 0.22;
				const f = this.phase;
				p.fl = add3(p.fl, this.foot(f, 3, 4));
				p.hr = add3(p.hr, this.foot(f, 3, 4));
				p.fr = add3(p.fr, this.foot(f + 0.5, 3, 4));
				p.hl = add3(p.hl, this.foot(f + 0.5, 3, 4));
				break;
			}
			default:
				break;
		}

		// 静止时看向屏幕前的人，尾巴搭在看得见的一侧。
		const look = wrapAngle(-Math.PI / 2 - this.heading);
		switch (this.act) {
			case Act.Sit:
			case Act.Loading:
			case Act.Sleep:
				p.headYaw = Math.max(-0.5, Math.min(0.5, look));
				p.tailSide *= this.viewSide;
				p.tailSideCurl *= this.viewSide;
				break;
			case Act.Idle:
				p.headYaw = Math.max(-0.25, Math.min(0.25, look));
				break;
			default:
				break;
		}
		if (
			this.act === Act.Idle ||
			this.act === Act.Walk ||
			this.act === Act.Run
		) {
			const lean = this.push * 6;
			const bend = Math.max(-1, Math.min(1, this.turnRate * 0.09));
			p.chest.x -= lean * 0.4;
			p.head.x -= lean;
			p.head.z -= Math.abs(lean) * 0.3;
			p.hip.z -= Math.max(0, -lean) * 0.6;
			p.earBack += Math.max(0, this.push) * 0.5;
			p.tailUp -= this.push * 0.12;
			p.tailSide -= bend * 0.8;
			p.tailSideCurl -= bend * 0.05;
			p.headYaw += bend * 0.35;
			p.headRoll -= bend * 0.16;
			p.head.y += bend * 3;
			p.hip.y -= bend * 2;
		}
		if (
			this.act === Act.Idle ||
			this.act === Act.Sit ||
			this.act === Act.Walk ||
			this.act === Act.Loading ||
			this.act === Act.Play
		) {
			if (time > this.blinkAt) p.eyeOpen = 0;
			if (time > this.twitchAt) p.earBack += 0.3;
		}
		return p;
	}

	private walk(p: Pose): void {
		const a = 11;
		const w = this.phase * 2 * Math.PI;
		p.fl = add3(p.fl, this.foot(this.phase, a, 8));
		p.hr = add3(p.hr, this.foot(this.phase + 0.08, a, 7));
		p.fr = add3(p.fr, this.foot(this.phase + 0.5, a, 8));
		p.hl = add3(p.hl, this.foot(this.phase + 0.58, a, 7));
		const bob = Math.sin(w * 2) * 1.6;
		p.hip.z += bob;
		p.chest.z -= bob * 0.6;
		p.head.z -= bob * 0.5;
		p.head.x += Math.sin(w * 2 + 0.6) * 0.9;
		p.hip.y = Math.sin(w) * 1.2;
		p.chest.y = -Math.sin(w);
		p.tailUp = 0.95 + Math.sin(w * 2) * 0.07;
		p.tailSide = Math.sin(w) * 0.32;
		p.tailCurl = 0.15;
		p.tailWave = 0.14;
		p.squash = Math.sin(w * 2 + 0.5) * 0.022;
		p.headRoll = Math.sin(w) * 0.045;
	}

	private run(p: Pose): void {
		const w = this.phase * 2 * Math.PI;
		const s = Math.sin(w);
		const c = Math.cos(w);
		p.hip = v3(-18 - s * 4, 0, 29 + c * 4);
		p.chest = v3(12 + s * 4, 0, 30 - c * 3);
		p.head = v3(27 + s * 3, 0, 50 - c * 2.5);
		p.lift = Math.max(0, s) * 7;
		p.fl = v3(14 + s * 20, 6, 5 + Math.max(0, c) * 9);
		p.fr = v3(
			14 + Math.sin(w - 0.5) * 20,
			-6,
			5 + Math.max(0, Math.cos(w - 0.5)) * 9,
		);
		p.hl = v3(-17 - s * 19, 6.5, 5 + Math.max(0, -c) * 7);
		p.hr = v3(
			-17 - Math.sin(w - 0.4) * 19,
			-6.5,
			5 + Math.max(0, -Math.cos(w - 0.4)) * 7,
		);
		p.squash = s * 0.05;
		p.tailUp = 0.6 + c * 0.2;
		p.tailCurl = 0.07 + s * 0.05;
		p.tailWave = 0.16;
		p.earBack = 0.35;
		p.hipR = 13.5;
		p.chestR = 12.5;
	}

	private sit(p: Pose): void {
		const b = Math.sin(this.time * 2.1);
		p.hip = v3(-8, 0, 17);
		p.chest = v3(4, 0, 38 + b * 0.5);
		p.head = v3(9, 0, 63 + b * 0.8);
		p.hipR = 18.5 + b * 0.2;
		p.chestR = 14.5;
		p.fl = v3(12, 5, 5);
		p.fr = v3(12, -5, 5);
		p.hl = v3(5, 11, 5);
		p.hr = v3(5, -11, 5);
		p.tailBase = v3(-13, 0, -10);
		p.tailUp = -0.1;
		p.tailCurl = 0.07 + Math.max(0, Math.sin(this.time * 1.3)) * 0.09;
		p.tailSide = 0.85 + Math.sin(this.time * 0.9) * 0.12;
		p.tailSideCurl = 0.25 + Math.sin(this.time * 0.9 - 0.8) * 0.07;
		p.tailWave = 0;
	}

	private loaf(p: Pose): void {
		const b = Math.sin(this.time * 1.6);
		p.hip = v3(-12, 0, 15 + b * 0.5);
		p.chest = v3(6, 0, 14);
		p.head = v3(17, 3, 20 + b * 0.5);
		p.hipR = 16 + b * 0.5;
		p.chestR = 14;
		p.fl = v3(14, 7, 5);
		p.fr = v3(14, -7, 5);
		p.hl = v3(-6, 11, 5);
		p.hr = v3(-6, -11, 5);
		p.headPitch = 0.1;
		p.headRoll = 0.13;
		p.tailBase = v3(-13, 0, -9);
		p.tailUp = 0;
		p.tailCurl = 0;
		p.tailSide = 1;
		p.tailSideCurl = 0.42;
		p.tailWave = 0;
	}

	private bow(p: Pose): void {
		p.hip = v3(-14, 0, 37);
		p.chest = v3(15, 0, 19);
		p.head = v3(24, 0, 34);
		p.headPitch = 0.2;
		p.fl = v3(35, 6, 5);
		p.fr = v3(35, -6, 5);
		p.tailUp = 1.2;
		p.tailCurl = 0.1;
	}
}
