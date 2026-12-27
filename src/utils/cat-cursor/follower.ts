/**
 * 决定猫做什么、站在哪：移植自 cat-cursor 的 Sources/Follower.swift。
 * 位置是猫的脚（屏幕坐标，y 向下，与网页客户端坐标一致）。
 *
 * 行为与原实现一一对应：
 *  - 鼠标移动 → 跟着跑 / 走；停下 6 秒 → 坐下；再久 → 伸懒腰 / 睡觉；长时间无操作 → 玩毛线球
 *  - 左键 → 左爪拍；右键 → 右爪拍；中键 → 双爪；按住拖动 → 压低身子被拖着走
 *  - 滚轮 → 打滚；快速左右甩鼠标 → 呼噜转圈（很快则转晕摔倒）
 *  - 键盘输入 → 重置「安静」计时（真正躲开由控制器按输入框焦点决定）
 */
import { clamp, randomRange, wrapAngle } from "./math";
import { Act, Animator, actDuration } from "./pose";
import { projectGround } from "./rig";
import { Plaything } from "./toys";

/** 一帧的鼠标状态，字段与 Swift 的 MouseSample 对应。 */
export interface MouseSample {
	x: number;
	y: number;
	/** 当前按着的键 */
	left: boolean;
	right: boolean;
	other: boolean;
	/** 上一帧以来新按下的次数 */
	leftClicks: number;
	rightClicks: number;
	otherClicks: number;
	/** 上一帧以来的滚动量（像素，正负对应方向） */
	scroll: number;
	/** 刚触发的「说话」（网页上用切回标签页代替桌面端的音量变化） */
	volume: number | null;
	/** 正在切页（原实现用于应用启动时的加载姿态） */
	busy: boolean;
	/** 悬停在菜单上时缩小（博客没有对应场景，保留字段） */
	small: boolean;
	/** 这一帧有键盘输入 */
	typed: boolean;
}

interface Point {
	x: number;
	y: number;
}

export class Follower {
	readonly anim = new Animator();
	pos: Point = { x: 400, y: 400 };
	/** 每 rig 单位多少像素 */
	size = 1;
	allowSleep = true;
	/** 没事干时玩的玩具 */
	toy: Plaything = Plaything.None;
	shrink = 1;
	idle = 0;
	gap = 0;
	/** 这一帧刚开始一个有音效的动作 */
	cue: Act | null = null;
	calm = 0;
	private last: Point | null = null;
	/** 像牵引绳一样被拖在指针后面，让猫朝着前进的方向 */
	private trail: Point | null = null;
	private velocity = 0;
	private wanted = -2.3;
	private downAt: Point | null = null;
	private dragging = false;
	private scrollIdle = 9;
	private reversals: Array<{ at: number; speed: number }> = [];
	private dirX = 0;
	private runX = 0;
	private runStart = 0;
	private clock = 0;
	private cooldown = 0;
	private nextStretch = 14;
	private playFrom = 12;
	private playFor = 15;

	step(dt: number, m: MouseSample): void {
		this.clock += dt;
		this.cooldown -= dt;
		this.cue = null;
		const from = this.last ?? { x: m.x, y: m.y };
		this.last = { x: m.x, y: m.y };
		const dx = m.x - from.x;
		const moved = Math.hypot(dx, m.y - from.y);
		const wasIdle = this.idle;
		if (
			moved > 0.5 ||
			m.leftClicks + m.rightClicks + m.otherClicks > 0 ||
			m.scroll !== 0
		) {
			this.idle = 0;
		} else {
			this.idle += dt;
		}
		if (this.idle < wasIdle) this.nextStretch = randomRange(12, 17);
		if (this.idle === 0 || m.typed) {
			if (this.calm > 0) {
				this.playFrom = randomRange(11, 14);
				this.playFor = randomRange(14, 20);
			}
			this.calm = 0;
		} else {
			this.calm += dt;
		}
		this.shrink +=
			((m.small ? 0.62 : 1) - this.shrink) * (1 - Math.exp(-12 * dt));
		const k = this.size * this.shrink;
		const act = this.anim.act;

		// 甩鼠标：连续几次快速的左右折返。速度区分「抚摸」和「甩动」。
		if (dx !== 0) {
			if (dx * this.dirX < 0) {
				if (Math.abs(this.runX) > 14 && this.clock - this.runStart < 0.6) {
					this.reversals.push({
						at: this.clock,
						speed:
							Math.abs(this.runX) / Math.max(0.01, this.clock - this.runStart),
					});
				}
				this.runX = 0;
				this.runStart = this.clock;
			}
			if (this.runX === 0) this.runStart = this.clock - dt;
			this.runX += dx;
			this.dirX = dx;
		}
		this.reversals = this.reversals.filter((r) => this.clock - r.at <= 1.3);
		let shake: Act | null = null;
		if (this.reversals.length >= 5 && this.cooldown <= 0 && !m.left) {
			const v =
				this.reversals.reduce((sum, r) => sum + r.speed, 0) /
				this.reversals.length;
			shake = v > 1100 ? Act.Fall : Act.Purr;
			this.reversals.length = 0;
			this.cooldown = 3;
		}

		// 看哪、站哪：爪子刚好在指针后面。
		const to = { x: m.x - this.pos.x, y: m.y - this.pos.y };
		const dist = Math.hypot(to.x, to.y);
		const tail = this.trail ?? { x: m.x, y: m.y };
		const pull = { x: m.x - tail.x, y: m.y - tail.y };
		const leash = Math.hypot(pull.x, pull.y);
		const reachLeash = 12 * k;
		this.trail = tail;
		if (leash > reachLeash) {
			this.trail = {
				x: m.x - (pull.x / leash) * reachLeash,
				y: m.y - (pull.y / leash) * reachLeash,
			};
			this.wanted = Math.atan2(pull.y / 0.62, pull.x);
		} else if (
			this.idle > 0.35 &&
			!m.left &&
			act !== Act.Fall &&
			act !== Act.Purr
		) {
			// 停下来就面向观众，别让身子长时间挡住指针所在的内容。
			this.wanted = Math.cos(this.wanted) <= 0 ? -2.35 : -0.8;
		}
		const locked =
			(act === Act.Fall || act === Act.Purr) && !this.anim.finished;
		if (!locked) {
			let turn = wrapAngle(this.wanted - this.anim.heading);
			// 从正面绕过去转身，保证脸一直看得见。
			if (
				Math.abs(turn) > 2.2 &&
				Math.sin(this.wanted) < 0.4 &&
				Math.sin(this.anim.heading + turn / 2) > 0.1
			) {
				turn -= turn > 0 ? 2 * Math.PI : -2 * Math.PI;
			}
			const maxTurn = dt * 15;
			const now = Math.max(
				-maxTurn,
				Math.min(maxTurn, turn * (1 - Math.exp(-18 * dt))),
			);
			this.anim.heading = wrapAngle(this.anim.heading + now);
			this.anim.turnRate +=
				(now / dt - this.anim.turnRate) * (1 - Math.exp(-20 * dt));
		} else {
			this.anim.turnRate = 0;
		}
		const g = projectGround(
			Math.cos(this.anim.heading) * 33,
			Math.sin(this.anim.heading) * 33,
		);
		const ex = m.x - g.x * k - this.pos.x;
		const ey = m.y - (g.y * k - 1) - this.pos.y;
		const err = Math.hypot(ex, ey);
		this.gap = dist;
		let speed = 0;
		// 转圈或呼噜时原地不动，但指针走远了会滑过去跟着。
		const pullIn = locked ? Math.max(0, 1 - 90 / Math.max(err, 1)) : 1;
		if (pullIn > 0) {
			const f = (1 - Math.exp(-(m.left ? 22.0 : 11.0) * dt)) * pullIn;
			this.pos.x += ex * f;
			this.pos.y += ey * f;
			speed = (err * f) / dt;
		}
		const unit = speed / k; // 每秒多少 rig 单位
		const push = (unit - this.velocity) * (1 - Math.exp(-9 * dt));
		this.velocity += push;
		this.anim.push = clamp(push / dt / 2200, -1, 1);

		// 选动作，最紧急的优先。
		this.anim.held = m.left || m.right || m.other;
		if (m.leftClicks > 0) this.downAt = { x: m.x, y: m.y };
		if (!m.left) {
			this.downAt = null;
			this.dragging = false;
		} else if (
			this.downAt &&
			Math.hypot(m.x - this.downAt.x, m.y - this.downAt.y) > 6
		) {
			this.dragging = true;
		}
		this.scrollIdle = m.scroll !== 0 ? 0 : this.scrollIdle + dt;
		const moving = unit > 26 || err > 9 * k;
		const hit = (a: Act): void => {
			this.anim.play(a, true);
			this.cue = a;
		};
		if (shake !== null) {
			if (shake === Act.Fall) {
				this.anim.heading = Math.cos(this.anim.heading) <= 0 ? -2.75 : -0.4;
				this.wanted = this.anim.heading;
			}
			hit(shake);
		} else if (m.leftClicks > 0) {
			hit(Act.LeftPaw);
		} else if (m.rightClicks > 0) {
			hit(Act.RightPaw);
		} else if (m.otherClicks > 0) {
			hit(Act.BothPaws);
		} else if (this.dragging) {
			this.anim.play(Act.Drag);
		} else if (m.volume !== null) {
			this.anim.loudness = m.volume;
			const again = act === Act.Meow;
			hit(Act.Meow);
			if (again) this.anim.step(0.13); // 已经在叫了：跳过弹出的那一帧
		} else if (
			actDuration(act) !== null &&
			!this.anim.finished &&
			!(moving && (act === Act.Stretch || act === Act.Wake) && dist > 70 * k)
		) {
			// 当前动作还没播完，等它
		} else if (
			this.scrollIdle < 0.32 &&
			(Math.abs(m.scroll) > 0 || act === Act.Roll)
		) {
			if (act !== Act.Roll) this.cue = Act.Roll;
			this.anim.play(Act.Roll);
		} else if (moving) {
			if (act === Act.Sleep && this.anim.t > 3 && dist < 90 * k)
				this.anim.play(Act.Wake);
			else
				this.anim.play(
					unit > (act === Act.Run ? 190 : 260) ? Act.Run : Act.Walk,
				);
		} else if (m.busy) {
			this.anim.play(Act.Loading);
		} else if (act === Act.Sleep && this.idle < 0.1) {
			this.anim.play(Act.Wake);
		} else if (
			// 原实现是 80 秒；博客里缩短到 50 秒，不用等太久就能看到猫睡着冒 Zzz
			this.idle > (this.toy === Plaything.None ? 40 : 50) &&
			this.allowSleep
		) {
			this.anim.play(Act.Sleep);
		} else if (this.toy !== Plaything.None && this.calm > this.playFrom) {
			this.anim.toys = this.toy;
			if (this.calm < this.playFrom + this.playFor) {
				this.anim.play(Act.Play);
			} else {
				this.playFrom = this.calm + randomRange(8, 14);
				this.playFor = randomRange(14, 20);
				this.anim.play(Act.Sit);
			}
		} else if (this.idle > 6) {
			if (this.idle > this.nextStretch) {
				this.nextStretch = this.idle + randomRange(14, 24);
				this.anim.play(Act.Stretch, true);
			} else {
				this.anim.play(Act.Sit);
			}
		} else {
			this.anim.play(Act.Idle);
		}

		this.anim.gait =
			this.anim.act === Act.Run
				? Math.min(3.4, Math.max(2, unit / 120))
				: Math.min(2.6, Math.max(1.1, unit / 55));
		if (m.scroll !== 0) {
			this.anim.rollSpeed =
				Math.max(4, Math.min(16, Math.abs(m.scroll) * 1.1 + 4)) *
				(m.scroll > 0 ? -1 : 1);
		}
		this.anim.step(dt);
	}

	jump(to: Point): void {
		this.pos = { x: to.x, y: to.y };
		this.last = { x: to.x, y: to.y };
		this.trail = null;
	}
}
