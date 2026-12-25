import {
	addComment,
	deleteComment,
	getComment,
	updateComment,
	type WalineChildComment,
	type WalineComment,
	type WalineRootComment,
} from "@waline/api";
import { commentConfig } from "@/config/commentConfig";
import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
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
	// 登录态持久化在 localStorage，关掉浏览器再打开仍是登录状态；
	// sessionStorage 只作为旧版管理员会话的兼容回退
	const persistentUser = readStoredValue<unknown>(
		localStorage,
		AUTH_STORAGE_KEY,
	);
	if (isStoredAuthUser(persistentUser)) return persistentUser;
	const sessionUser = readStoredValue<unknown>(
		sessionStorage,
		AUTH_STORAGE_KEY,
	);
	return isStoredAuthUser(sessionUser) ? sessionUser : null;
}

export function saveCommentAuthUser(user: GuestbookAuthUser): void {
	// 管理员与游客统一写 localStorage：sessionStorage 关浏览器即失效，会掉登录态
	removeStoredValue(sessionStorage, AUTH_STORAGE_KEY);
	writeStoredValue(localStorage, AUTH_STORAGE_KEY, user);
}

export function clearCommentAuthUser(): void {
	removeStoredValue(localStorage, AUTH_STORAGE_KEY);
	removeStoredValue(sessionStorage, AUTH_STORAGE_KEY);
}

/**
 * 拼出 Waline 账号登录页地址，并让服务端登录完成后带 token 跳回当前页。
 * 必须带 redirect：弹窗内的 OAuth 回跳和密码登录（管理员）都靠它把登录结果送回博客，
 * 不带的话会停在后端的 /ui/profile。
 */
export function buildWalineLoginUrl(returnHref: string): string {
	const returnUrl = new URL(returnHref);
	returnUrl.searchParams.delete("token");
	returnUrl.hash = "";
	const loginUrl = new URL(`${commentServerURL.replace(/\/+$/u, "")}/ui/login`);
	loginUrl.searchParams.set("lng", commentLang);
	loginUrl.searchParams.set("redirect", returnUrl.toString());
	return loginUrl.toString();
}

const MOBILE_USER_AGENT =
	/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/iu;
// 与 @waline/api 登录弹窗保持一致的尺寸与居中方式
const LOGIN_POPUP_WIDTH = 1024;
const LOGIN_POPUP_HEIGHT = 600;
const POPUP_CLOSED_POLL_INTERVAL = 500;

function getWalineServerOrigin(): string | null {
	try {
		return new URL(commentServerURL).origin;
	} catch {
		return null;
	}
}

/**
 * 登录入口：桌面端打开弹窗（保持原有登录体验），移动端沿用整页跳转。
 * 登录结果统一通过两条路回到当前页：
 * - 密码登录：Waline 登录页直接 postMessage { type: "userInfo" }；
 * - OAuth / 管理员回跳：服务端 302 带 ?token= 回到博客页，由 restoreWalineLoginToken 校验后回传 opener。
 */
export function loginWalineUser(): Promise<GuestbookAuthUser> {
	if (!commentServerURL) {
		return Promise.reject(new Error(i18n(I18nKey.gbServerNotConfiguredLogin)));
	}
	const loginUrl = buildWalineLoginUrl(window.location.href);

	if (MOBILE_USER_AGENT.test(navigator.userAgent)) {
		window.location.href = loginUrl;
		return new Promise<GuestbookAuthUser>(() => {});
	}

	const left = (window.innerWidth - LOGIN_POPUP_WIDTH) / 2;
	const top = (window.innerHeight - LOGIN_POPUP_HEIGHT) / 2;
	const popup = window.open(
		loginUrl,
		"_blank",
		`width=${LOGIN_POPUP_WIDTH},height=${LOGIN_POPUP_HEIGHT},left=${left},top=${top},scrollbars=no,resizable=no,status=no,location=no,toolbar=no,menubar=no`,
	);
	if (!popup) {
		// 弹窗被浏览器拦截时退回整页跳转，保证还能登录
		window.location.href = loginUrl;
		return new Promise<GuestbookAuthUser>(() => {});
	}

	const walineOrigin = getWalineServerOrigin();
	return new Promise<GuestbookAuthUser>((resolve, reject) => {
		let pollTimer: number | undefined;

		const cleanup = (): void => {
			window.removeEventListener("message", onMessage);
			if (pollTimer !== undefined) window.clearInterval(pollTimer);
		};
		const onMessage = (event: MessageEvent): void => {
			if (event.source !== popup) return;
			const isFromWaline =
				walineOrigin !== null && event.origin === walineOrigin;
			const isFromBlog = event.origin === window.location.origin;
			if (!isFromWaline && !isFromBlog) return;
			const payload = event.data as { type?: unknown; data?: unknown } | null;
			if (!payload || payload.type !== "userInfo") return;
			if (!isStoredAuthUser(payload.data)) return;
			cleanup();
			popup.close();
			resolve(payload.data);
		};

		window.addEventListener("message", onMessage);
		// 用户手动关掉弹窗时结束等待，避免按钮一直停在“登录中”
		pollTimer = window.setInterval(() => {
			if (!popup.closed) return;
			cleanup();
			reject(new Error(i18n(I18nKey.gbLoginFailed)));
		}, POPUP_CLOSED_POLL_INTERVAL);
	});
}

export function readWalineLoginToken(href: string): string | null {
	const token = new URL(href).searchParams.get("token");
	return token || null;
}

export function removeWalineLoginToken(): void {
	const url = new URL(window.location.href);
	if (!url.searchParams.has("token")) return;
	url.searchParams.delete("token");
	window.history.replaceState(
		window.history.state,
		"",
		`${url.pathname}${url.search}${url.hash}`,
	);
}

/** 用回跳带回的 token 换取用户信息，校验通过才认为登录成功 */
async function verifyWalineLoginToken(
	token: string,
): Promise<GuestbookAuthUser> {
	if (!commentServerURL)
		throw new Error(i18n(I18nKey.gbServerNotConfiguredLogin));
	const response = await fetch(
		`${commentServerURL.replace(/\/+$/u, "")}/api/token?lang=${encodeURIComponent(commentLang)}`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);
	if (!response.ok) throw new Error(i18n(I18nKey.gbLoginVerifyFailed));

	const result = (await response.json()) as {
		errno: number;
		errmsg?: string;
		data?: unknown;
	};
	const user =
		result.errno === 0 && result.data && typeof result.data === "object"
			? { ...(result.data as Record<string, unknown>), token, remember: false }
			: null;
	if (!isStoredAuthUser(user)) {
		throw new Error(result.errmsg || i18n(I18nKey.gbLoginExpired));
	}
	return user;
}

let pendingLoginRestore: {
	token: string;
	promise: Promise<GuestbookAuthUser>;
} | null = null;

/** 是否是同源的站内弹窗；跨源 opener 不接收登录回传，也不关闭自身窗口 */
function isSameOriginPopup(): boolean {
	if (!window.opener || window.opener === window) return false;
	try {
		return window.opener.location.origin === window.location.origin;
	} catch {
		return false;
	}
}

/**
 * 校验回跳带回的 token 并落盘登录态，成功后清掉地址栏里的 token。
 * 布局层与评论区/留言板可能同时触发，同一个 token 复用同一个 Promise，
 * 避免重复校验；失败结果也保留，让后挂载的组件能读到同一条报错。
 */
export function restoreWalineLoginToken(
	token: string,
): Promise<GuestbookAuthUser> {
	if (pendingLoginRestore?.token === token) {
		return pendingLoginRestore.promise;
	}
	const promise = (async () => {
		try {
			const user = await verifyWalineLoginToken(token);
			saveCommentAuthUser(user);
			// 弹窗经 redirect 带着 token 回到博客页时，由该弹出窗口把登录结果回传并自行关闭；
			// 移动端整页跳转没有 opener，不会走到这里
			if (isSameOriginPopup()) {
				window.opener.postMessage(
					{ type: "userInfo", data: user },
					window.location.origin,
				);
				window.close();
			}
			return user;
		} finally {
			removeWalineLoginToken();
		}
	})();
	pendingLoginRestore = { token, promise };
	return promise;
}

/** 供全站初始化调用：地址栏没有 token 时直接返回空 */
export function restoreWalineLoginFromUrl(): Promise<GuestbookAuthUser | null> {
	const token = readWalineLoginToken(window.location.href);
	if (!token) return Promise.resolve(null);
	if (commentLoginMode === "disable") {
		removeWalineLoginToken();
		return Promise.resolve(null);
	}
	return restoreWalineLoginToken(token);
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
