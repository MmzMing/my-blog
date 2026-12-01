import {
	addComment,
	deleteComment,
	getComment,
	login,
	updateComment,
	type WalineChildComment,
	type WalineComment,
	type WalineRootComment,
} from "@waline/api";
import { commentConfig } from "@/config/commentConfig";
import type { CommentAuthor, CommentNode, CommentSort } from "@/types/comment";
import type {
	GuestbookAuthUser,
	GuestbookProfile,
} from "@/types/guestbook-chat";

/** 每页根评论数，与 Waline 官方客户端默认一致 */
export const COMMENT_PAGE_SIZE = 10;
// 与留言板共用同一组存储键，两处资料与登录态才能互通
const PROFILE_STORAGE_KEY = "WALINE_USER_META";
const AUTH_STORAGE_KEY = "WALINE_USER";
const LIKED_STORAGE_KEY = "comment-liked";
const MAX_LIKED_RECORDS = 200;

export const commentServerURL = commentConfig.waline?.serverURL ?? "";
export const commentLang = commentConfig.waline?.lang ?? "zh-CN";
export const commentLoginMode = commentConfig.waline?.login ?? "enable";

export interface FetchCommentsOptions {
	path: string;
	page: number;
	sort: CommentSort;
	token?: string;
	signal?: AbortSignal;
}

export interface FetchCommentsResult {
	count: number;
	totalPages: number;
	page: number;
	roots: CommentNode[];
}

export interface SubmitCommentOptions {
	path: string;
	content: string;
	profile: GuestbookProfile;
	user: GuestbookAuthUser | null;
	/** 被回复的评论，为空表示发表根评论 */
	replyTo?: CommentNode | null;
}

function sortToSortBy(sort: CommentSort): string {
	if (sort === "asc") return "insertedAt_asc";
	if (sort === "hot") return "like_desc";
	return "insertedAt_desc";
}

function normalizeTimestamp(value: number): number {
	const numeric = Number(value);
	if (!Number.isFinite(numeric)) return Date.now();
	// 服务端部分历史数据是秒级时间戳，统一换算成毫秒
	return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
}

function toAuthor(comment: WalineComment): CommentAuthor {
	return {
		nick: comment.nick || "",
		avatar: comment.avatar || "",
		link: comment.link || undefined,
		label: comment.label || undefined,
		level: comment.level,
		isAdmin: comment.type === "administrator",
		addr: comment.addr || undefined,
		browser: comment.browser || undefined,
		os: comment.os || undefined,
	};
}

function toNode(comment: WalineComment, rootId: number): CommentNode {
	const child = comment as WalineChildComment;
	return {
		objectId: comment.objectId,
		rootId,
		pid: "pid" in child && child.pid ? child.pid : undefined,
		replyToNick: "reply_user" in child ? child.reply_user?.nick : undefined,
		content: comment.comment,
		raw: comment.orig || "",
		createdAt: normalizeTimestamp(comment.time),
		like: Number(comment.like) || 0,
		status: comment.status,
		sticky: "sticky" in comment ? Boolean(comment.sticky) : false,
		author: toAuthor(comment),
		children: [],
		userId: comment.user_id,
	};
}

export function toRootNode(root: WalineRootComment): CommentNode {
	return {
		...toNode(root, root.objectId),
		children: (root.children ?? []).map((child) =>
			toNode(child, root.objectId),
		),
	};
}

export async function fetchComments({
	path,
	page,
	sort,
	token,
	signal,
}: FetchCommentsOptions): Promise<FetchCommentsResult> {
	if (!commentServerURL) throw new Error("评论服务未配置");
	const response = await getComment({
		serverURL: commentServerURL,
		lang: commentLang,
		path,
		page,
		pageSize: COMMENT_PAGE_SIZE,
		sortBy: sortToSortBy(sort),
		token,
		signal,
	});
	return {
		count: Number(response.count) || 0,
		totalPages: Number(response.totalPages) || 1,
		page: Number(response.page) || page,
		roots: (response.data ?? []).map(toRootNode),
	};
}

export async function submitComment({
	path,
	content,
	profile,
	user,
	replyTo,
}: SubmitCommentOptions): Promise<CommentNode> {
	if (!commentServerURL) throw new Error("评论服务未配置");
	const response = await addComment({
		serverURL: commentServerURL,
		lang: commentLang,
		token: user?.token,
		comment: {
			nick: user?.display_name || profile.nick.trim(),
			// 必须下发空串：服务端头像模板对 null 取 trim 会 500
			mail: user?.email || profile.mail.trim() || "",
			link: user?.url || profile.link.trim() || undefined,
			comment: content,
			ua: navigator.userAgent,
			url: path,
			...(replyTo
				? {
						pid: replyTo.objectId,
						rid: replyTo.rootId,
						at: replyTo.author.nick,
					}
				: {}),
		},
	});
	if (response.errno || !response.data) {
		throw new Error(response.errmsg || "评论提交失败");
	}
	const node = toNode(response.data, replyTo?.rootId ?? response.data.objectId);
	if (replyTo) {
		// 服务端回包字段偶有缺失，回复关系以本地提交的上下文为准
		node.pid = replyTo.objectId;
		node.rootId = replyTo.rootId;
		node.replyToNick = replyTo.author.nick;
	}
	return node;
}

export async function likeComment(
	objectId: number,
	liked: boolean,
	token?: string,
): Promise<void> {
	if (!commentServerURL) throw new Error("评论服务未配置");
	await updateComment({
		serverURL: commentServerURL,
		lang: commentLang,
		objectId,
		token: token ?? "",
		comment: { like: liked },
	});
}

export async function removeComment(
	objectId: number,
	token: string,
): Promise<void> {
	if (!commentServerURL) throw new Error("评论服务未配置");
	await deleteComment({
		serverURL: commentServerURL,
		lang: commentLang,
		objectId,
		token,
	});
}

export async function pinComment(
	objectId: number,
	sticky: boolean,
	token: string,
): Promise<void> {
	if (!commentServerURL) throw new Error("评论服务未配置");
	await updateComment({
		serverURL: commentServerURL,
		lang: commentLang,
		objectId,
		token,
		comment: { sticky: sticky ? 1 : 0 },
	});
}

/** 修改评论正文，返回服务端重新渲染后的 HTML */
export async function editComment(
	objectId: number,
	content: string,
	token: string,
): Promise<{ content: string; raw: string }> {
	if (!commentServerURL) throw new Error("评论服务未配置");
	const response = await updateComment({
		serverURL: commentServerURL,
		lang: commentLang,
		objectId,
		token,
		comment: { comment: content },
	});
	if (response.errno) throw new Error(response.errmsg || "评论修改失败");
	return { content: response.data?.comment ?? content, raw: content };
}

/** 审核状态流转：通过 / 待审核 / 垃圾 */
export async function setCommentStatus(
	objectId: number,
	status: "approved" | "waiting" | "spam",
	token: string,
): Promise<void> {
	if (!commentServerURL) throw new Error("评论服务未配置");
	const response = await updateComment({
		serverURL: commentServerURL,
		lang: commentLang,
		objectId,
		token,
		comment: { status },
	});
	if (response.errno) throw new Error(response.errmsg || "评论状态更新失败");
}

function readStoredValue<T>(storage: Storage, key: string): T | null {
	try {
		const raw = storage.getItem(key);
		return raw ? (JSON.parse(raw) as T) : null;
	} catch {
		return null;
	}
}

function writeStoredValue(storage: Storage, key: string, value: unknown): void {
	try {
		storage.setItem(key, JSON.stringify(value));
	} catch {
		// 隐私模式下 storage 不可用，保留内存态即可
	}
}

function removeStoredValue(storage: Storage, key: string): void {
	try {
		storage.removeItem(key);
	} catch {
		// 同上
	}
}

export function isStoredProfile(value: unknown): value is GuestbookProfile {
	if (!value || typeof value !== "object") return false;
	const profile = value as Partial<GuestbookProfile>;
	return (
		typeof profile.nick === "string" &&
		typeof profile.mail === "string" &&
		typeof profile.link === "string"
	);
}

export function isStoredAuthUser(value: unknown): value is GuestbookAuthUser {
	if (!value || typeof value !== "object") return false;
	const user = value as Partial<GuestbookAuthUser>;
	return (
		typeof user.display_name === "string" &&
		typeof user.token === "string" &&
		user.token.length > 0 &&
		typeof user.objectId === "number" &&
		(user.type === "administrator" || user.type === "guest")
	);
}

export function readCommentProfile(): GuestbookProfile {
	const stored = readStoredValue<unknown>(localStorage, PROFILE_STORAGE_KEY);
	return isStoredProfile(stored) ? stored : { nick: "", mail: "", link: "" };
}

export function saveCommentProfile(profile: GuestbookProfile): void {
	writeStoredValue(localStorage, PROFILE_STORAGE_KEY, profile);
}

export function readCommentAuthUser(): GuestbookAuthUser | null {
	const sessionUser = readStoredValue<unknown>(
		sessionStorage,
		AUTH_STORAGE_KEY,
	);
	if (isStoredAuthUser(sessionUser) && sessionUser.type === "administrator") {
		return sessionUser;
	}
	const persistentUser = readStoredValue<unknown>(
		localStorage,
		AUTH_STORAGE_KEY,
	);
	if (isStoredAuthUser(persistentUser)) return persistentUser;
	return isStoredAuthUser(sessionUser) ? sessionUser : null;
}

export function saveCommentAuthUser(user: GuestbookAuthUser): void {
	removeStoredValue(localStorage, AUTH_STORAGE_KEY);
	removeStoredValue(sessionStorage, AUTH_STORAGE_KEY);
	// 管理员按既有策略只写 sessionStorage，游客态与留言板共用 localStorage
	if (user.type === "administrator") {
		writeStoredValue(sessionStorage, AUTH_STORAGE_KEY, user);
		return;
	}
	writeStoredValue(localStorage, AUTH_STORAGE_KEY, user);
}

export function clearCommentAuthUser(): void {
	removeStoredValue(localStorage, AUTH_STORAGE_KEY);
	removeStoredValue(sessionStorage, AUTH_STORAGE_KEY);
}

export async function loginCommentUser(): Promise<GuestbookAuthUser> {
	if (!commentServerURL) throw new Error("评论服务未配置");
	const user = await login({ serverURL: commentServerURL, lang: commentLang });
	if (!isStoredAuthUser(user)) throw new Error("登录返回数据异常");
	return user;
}

type LikedRecords = Record<string, number[]>;

export function readLikedIds(path: string): Set<number> {
	const records = readStoredValue<LikedRecords>(
		localStorage,
		LIKED_STORAGE_KEY,
	);
	const ids = records?.[path];
	return new Set(
		Array.isArray(ids) ? ids.filter((id) => Number.isFinite(id)) : [],
	);
}

export function rememberLikedId(path: string, objectId: number): void {
	const records =
		readStoredValue<LikedRecords>(localStorage, LIKED_STORAGE_KEY) ?? {};
	const ids = new Set(records[path] ?? []);
	if (ids.has(objectId)) return;
	ids.add(objectId);
	// 只保留最近的一批记录，避免键值无限膨胀
	records[path] = [...ids].slice(-MAX_LIKED_RECORDS);
	writeStoredValue(localStorage, LIKED_STORAGE_KEY, records);
}

export function forgetLikedId(path: string, objectId: number): void {
	const records =
		readStoredValue<LikedRecords>(localStorage, LIKED_STORAGE_KEY) ?? {};
	const ids = (records[path] ?? []).filter((id) => id !== objectId);
	if (ids.length > 0) records[path] = ids;
	else delete records[path];
	writeStoredValue(localStorage, LIKED_STORAGE_KEY, records);
}

export function getCommentErrorMessage(error: unknown): string {
	if (error instanceof DOMException && error.name === "AbortError") return "";
	if (error instanceof Error && error.message) return error.message;
	return "评论服务暂时不可用，请稍后重试";
}

export function isCommentAuthError(error: unknown): boolean {
	return (
		error instanceof Error &&
		/(401|403|unauthorized|forbidden|token|登录)/iu.test(error.message)
	);
}
