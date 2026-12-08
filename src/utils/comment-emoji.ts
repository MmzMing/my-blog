import { commentConfig } from "@/config";
import type { GuestbookEmojiPack } from "@/types/guestbook-chat";
import { loadGuestbookEmojiPacks } from "@/utils/guestbook-chat";

const EMOJI_SOURCES = commentConfig.waline?.emoji ?? [];
const HAS_SHORTCODE = /:[A-Za-z0-9_-]+:/u;
const SHORTCODE = /:([A-Za-z0-9_-]+):/gu;
const EMOJI_IMAGE =
	/!\[([A-Za-z0-9_-]+)\]\([^)\s]*\/@waline\/emojis[^)\s]*\)/gu;

let pending: Promise<GuestbookEmojiPack[]> | null = null;
// 已加载完成的包，供同步渲染（预览）使用
let resolved: GuestbookEmojiPack[] = [];

/** 表情包全局只拉一次，评论区多个输入框共用 */
export function loadCommentEmojiPacks(): Promise<GuestbookEmojiPack[]> {
	if (!pending) {
		pending = loadGuestbookEmojiPacks(EMOJI_SOURCES)
			.then((packs) => {
				resolved = packs;
				return packs;
			})
			.catch((error: unknown) => {
				pending = null;
				throw error;
			});
	}
	return pending;
}

function replaceShortcodes(
	content: string,
	packs: GuestbookEmojiPack[],
): string {
	if (!packs.length) return content;
	const byKey = new Map(
		packs.flatMap((pack) =>
			pack.items.map((item) => [item.key, item.url] as const),
		),
	);
	return content.replace(SHORTCODE, (shortcode, key: string) => {
		const url = byKey.get(key);
		return url ? `![${key}](${url})` : shortcode;
	});
}

/** 同步版：只用手上已加载的表情包，供预览等不能 await 的场景 */
export function serializeEmojiSync(content: string): string {
	return replaceShortcodes(content, resolved);
}

/** 提交前把 `:key:` 短码换成图片语法，避免依赖服务端表情配置 */
export async function serializeEmoji(content: string): Promise<string> {
	if (!HAS_SHORTCODE.test(content)) return content;
	const packs = await loadCommentEmojiPacks().catch(() => []);
	return replaceShortcodes(content, packs);
}

/** 编辑已有评论时把表情图片还原成 `:key:`，编辑器里不出现整段图片链接 */
export function restoreEmojiShortcodes(content: string): string {
	return content.replace(EMOJI_IMAGE, (_match, key: string) => `:${key}:`);
}
