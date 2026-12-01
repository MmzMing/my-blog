/**
 * 头像地址推导：与站点 Waline 服务端当前的头像源保持一致
 * （QQ 邮箱走 qlogo，其余邮箱走 Libravatar 的 MD5 哈希），
 * 用于在输入邮箱时提前预览自己的头像。
 */

const MD5_SHIFTS = [
	7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5,
	9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11,
	16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15,
	21,
];

// K[i] = floor(2^32 * |sin(i + 1)|)，现场算出来避免手抄 64 个常量出错
const MD5_K = Array.from({ length: 64 }, (_, index) =>
	Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000),
);

const QQ_MAIL = /^(\d+)@qq\.com$/iu;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const LIBRAVATAR_BASE = "https://seccdn.libravatar.org/avatar/";
const QQ_AVATAR_BASE = "https://q1.qlogo.cn/g?b=qq&nk=";

function toLittleEndianHex(value: number): string {
	let hex = "";
	for (let index = 0; index < 4; index += 1) {
		hex += ((value >>> (index * 8)) & 0xff).toString(16).padStart(2, "0");
	}
	return hex;
}

/** 标准 MD5，输出 32 位小写十六进制 */
export function md5Hex(input: string): string {
	const bytes = new TextEncoder().encode(input);
	const bitLength = bytes.length * 8;
	const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) * 64);
	padded.set(bytes);
	padded[bytes.length] = 0x80;

	const view = new DataView(padded.buffer);
	view.setUint32(padded.length - 8, bitLength >>> 0, true);
	view.setUint32(padded.length - 4, Math.floor(bitLength / 0x100000000), true);

	let a0 = 0x67452301;
	let b0 = 0xefcdab89;
	let c0 = 0x98badcfe;
	let d0 = 0x10325476;

	for (let offset = 0; offset < padded.length; offset += 64) {
		const block = Array.from({ length: 16 }, (_, index) =>
			view.getUint32(offset + index * 4, true),
		);
		let a = a0;
		let b = b0;
		let c = c0;
		let d = d0;

		for (let index = 0; index < 64; index += 1) {
			let mixed: number;
			let slot: number;
			if (index < 16) {
				mixed = (b & c) | (~b & d);
				slot = index;
			} else if (index < 32) {
				mixed = (d & b) | (~d & c);
				slot = (5 * index + 1) % 16;
			} else if (index < 48) {
				mixed = b ^ c ^ d;
				slot = (3 * index + 5) % 16;
			} else {
				mixed = c ^ (b | ~d);
				slot = (7 * index) % 16;
			}

			const sum = (a + mixed + MD5_K[index] + block[slot]) >>> 0;
			const shift = MD5_SHIFTS[index];
			const rotated = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;
			a = d;
			d = c;
			c = b;
			b = (b + rotated) >>> 0;
		}

		a0 = (a0 + a) >>> 0;
		b0 = (b0 + b) >>> 0;
		c0 = (c0 + c) >>> 0;
		d0 = (d0 + d) >>> 0;
	}

	return [a0, b0, c0, d0].map(toLittleEndianHex).join("");
}

/** 邮箱 → 头像地址；邮箱为空或格式不对时返回空串，由调用方回退到占位图标 */
export function buildMailAvatarUrl(mail: string): string {
	const normalized = mail.trim().toLowerCase();
	if (!EMAIL_SHAPE.test(normalized)) return "";
	const qq = QQ_MAIL.exec(normalized);
	if (qq) return `${QQ_AVATAR_BASE}${qq[1]}&s=100`;
	return `${LIBRAVATAR_BASE}${md5Hex(normalized)}`;
}
