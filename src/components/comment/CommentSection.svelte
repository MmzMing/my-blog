<script lang="ts">
import { ChevronDown, LoaderCircle, MessageSquare } from "lucide-svelte";
import { onMount } from "svelte";
import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import type { CommentNode, CommentSort } from "@/types/comment";
import type {
	GuestbookAuthUser,
	GuestbookProfile,
} from "@/types/guestbook-chat";
import {
	clearCommentAuthUser,
	commentLoginMode,
	commentServerURL,
	editComment,
	fetchComments,
	forgetLikedId,
	getCommentErrorMessage,
	likeComment,
	loginWalineUser,
	pinComment,
	readCommentAuthUser,
	readCommentProfile,
	readLikedIds,
	readWalineLoginToken,
	rememberLikedId,
	removeComment,
	removeWalineLoginToken,
	restoreWalineLoginToken,
	saveCommentAuthUser,
	saveCommentProfile,
	setCommentStatus,
	submitComment,
} from "@/utils/comment-api";
import CommentComposer from "./CommentComposer.svelte";
import CommentItem from "./CommentItem.svelte";

interface Props {
	/** 评论挂载路径，与 Waline 服务端 path 一致 */
	path: string;
}

let { path }: Props = $props();

const SORT_OPTIONS: { value: CommentSort; label: I18nKey }[] = [
	{ value: "asc", label: I18nKey.cmSortAsc },
	{ value: "desc", label: I18nKey.cmSortDesc },
	{ value: "hot", label: I18nKey.cmSortHot },
];

let roots = $state<CommentNode[]>([]);
let total = $state(0);
let page = $state(1);
let totalPages = $state(1);
let sort = $state<CommentSort>("desc");
let isLoading = $state(true);
let isLoadingMore = $state(false);
let loadError = $state("");
let draft = $state("");
let replyTarget = $state<CommentNode | null>(null);
let isSending = $state(false);
let isLoggingIn = $state(false);
let composerError = $state("");
let profile = $state<GuestbookProfile>({ nick: "", mail: "", link: "" });
let authUser = $state<GuestbookAuthUser | null>(null);
let likedIds = $state<Set<number>>(new Set());
let composerHost = $state<HTMLDivElement | null>(null);
// 楼层里点「登录」时自增，用来让顶部输入框展开并高亮身份条
let loginHintToken = $state(0);

let requestController: AbortController | null = null;

const countLabel = $derived(
	i18n(I18nKey.cmCommentCount).replace("{count}", String(total)),
);
const hasMore = $derived(page < totalPages);
const isAdmin = $derived(authUser?.type === "administrator");
// 订阅走 Waline 自带的评论 RSS，按 path 取本篇的全部评论
const rssHref = $derived(
	commentServerURL
		? `${commentServerURL.replace(/\/+$/u, "")}/api/comment/rss?path=${encodeURIComponent(path)}`
		: "",
);

function canDelete(node: CommentNode): boolean {
	if (isAdmin) return true;
	return Boolean(authUser && node.userId && node.userId === authUser.objectId);
}

function patchNode(objectId: number, patch: Partial<CommentNode>): void {
	roots = roots.map((root) => {
		if (root.objectId === objectId) return { ...root, ...patch };
		if (root.children.some((child) => child.objectId === objectId)) {
			return {
				...root,
				children: root.children.map((child) =>
					child.objectId === objectId ? { ...child, ...patch } : child,
				),
			};
		}
		return root;
	});
}

function removeNode(objectId: number): void {
	roots = roots
		.filter((root) => root.objectId !== objectId)
		.map((root) =>
			root.children.some((child) => child.objectId === objectId)
				? {
						...root,
						children: root.children.filter(
							(child) => child.objectId !== objectId,
						),
					}
				: root,
		);
}

function mergeRoots(
	current: CommentNode[],
	incoming: CommentNode[],
): CommentNode[] {
	const seen = new Set(current.map((root) => root.objectId));
	return [...current, ...incoming.filter((root) => !seen.has(root.objectId))];
}

async function loadFirst(nextSort: CommentSort = sort): Promise<void> {
	requestController?.abort();
	const controller = new AbortController();
	requestController = controller;
	isLoading = true;
	loadError = "";
	try {
		const result = await fetchComments({
			path,
			page: 1,
			sort: nextSort,
			token: authUser?.token,
			signal: controller.signal,
		});
		roots = result.roots;
		total = result.count;
		page = result.page;
		totalPages = result.totalPages;
		sort = nextSort;
	} catch (caught) {
		if (controller.signal.aborted) return;
		loadError = getCommentErrorMessage(caught) || i18n(I18nKey.cmLoadFailed);
	} finally {
		if (requestController === controller) {
			isLoading = false;
			requestController = null;
		}
	}
}

async function loadMore(): Promise<void> {
	if (isLoadingMore || !hasMore) return;
	isLoadingMore = true;
	try {
		const result = await fetchComments({
			path,
			page: page + 1,
			sort,
			token: authUser?.token,
		});
		roots = mergeRoots(roots, result.roots);
		total = result.count;
		page = result.page;
		totalPages = result.totalPages;
	} catch (caught) {
		composerError =
			getCommentErrorMessage(caught) || i18n(I18nKey.cmLoadFailed);
	} finally {
		isLoadingMore = false;
	}
}

function changeSort(nextSort: CommentSort): void {
	if (nextSort === sort || isLoading) return;
	void loadFirst(nextSort);
}

/** 提交成功后把新评论插到当前列表里，回复挂到对应楼层 */
/** 提交评论：成功返回空串，失败返回可直接展示的错误文案 */
async function sendComment(
	content: string,
	target: CommentNode | null,
): Promise<string> {
	if (commentLoginMode === "force" && !authUser) {
		return i18n(I18nKey.gbLoginRequired);
	}
	isSending = true;
	try {
		const node = await submitComment({
			path,
			content,
			profile,
			user: authUser,
			replyTo: target,
		});
		if (node.pid) {
			const rootIndex = roots.findIndex(
				(root) => root.objectId === node.rootId,
			);
			if (rootIndex === -1) {
				await loadFirst(sort);
			} else {
				roots = roots.map((root) =>
					root.objectId === node.rootId
						? { ...root, children: [...root.children, node] }
						: root,
				);
			}
		} else {
			total += 1;
			roots = sort === "desc" ? [node, ...roots] : [...roots, node];
		}
		return "";
	} catch (caught) {
		return getCommentErrorMessage(caught) || i18n(I18nKey.gbSendFailed);
	} finally {
		isSending = false;
	}
}

/** 顶部输入框只发主楼 */
async function handleSend(content: string): Promise<boolean> {
	const failure = await sendComment(content, null);
	if (failure) {
		composerError = failure;
		return false;
	}
	draft = "";
	composerError = "";
	return true;
}

/** 楼层下方就地回复：错误就地显示在该楼层，不跳到顶部 */
async function handleReplySubmit(
	node: CommentNode,
	content: string,
): Promise<string> {
	const failure = await sendComment(content, node);
	if (!failure) replyTarget = null;
	return failure;
}

async function handleLike(node: CommentNode): Promise<void> {
	const wasLiked = likedIds.has(node.objectId);
	const previousLike = node.like;
	patchNode(node.objectId, {
		like: Math.max(0, node.like + (wasLiked ? -1 : 1)),
	});
	likedIds = new Set(likedIds);
	if (wasLiked) likedIds.delete(node.objectId);
	else likedIds.add(node.objectId);
	try {
		await likeComment(node.objectId, !wasLiked, authUser?.token);
		if (wasLiked) forgetLikedId(path, node.objectId);
		else rememberLikedId(path, node.objectId);
	} catch (caught) {
		patchNode(node.objectId, { like: previousLike });
		likedIds = new Set(likedIds);
		if (wasLiked) likedIds.add(node.objectId);
		else likedIds.delete(node.objectId);
		composerError =
			getCommentErrorMessage(caught) || i18n(I18nKey.gbSendFailed);
	}
}

async function handleDelete(node: CommentNode): Promise<void> {
	if (!authUser) return;
	try {
		await removeComment(node.objectId, authUser.token);
		removeNode(node.objectId);
		total = Math.max(0, total - 1);
	} catch (caught) {
		composerError =
			getCommentErrorMessage(caught) || i18n(I18nKey.gbDeleteFailed);
	}
}

async function handlePin(node: CommentNode): Promise<void> {
	if (!authUser) return;
	try {
		await pinComment(node.objectId, !node.sticky, authUser.token);
		patchNode(node.objectId, { sticky: !node.sticky });
		await loadFirst(sort);
	} catch (caught) {
		composerError =
			getCommentErrorMessage(caught) || i18n(I18nKey.gbSendFailed);
	}
}

async function handleEdit(node: CommentNode, content: string): Promise<string> {
	if (!authUser) return i18n(I18nKey.gbLoginRequired);
	try {
		const result = await editComment(node.objectId, content, authUser.token);
		patchNode(node.objectId, { content: result.content, raw: result.raw });
		return "";
	} catch (caught) {
		return getCommentErrorMessage(caught) || i18n(I18nKey.gbEditFailed);
	}
}

async function handleStatus(
	node: CommentNode,
	status: "approved" | "waiting" | "spam",
): Promise<void> {
	if (!authUser) return;
	try {
		await setCommentStatus(node.objectId, status, authUser.token);
		patchNode(node.objectId, { status });
	} catch (caught) {
		composerError =
			getCommentErrorMessage(caught) || i18n(I18nKey.gbSendFailed);
	}
}

function applyAuthUser(user: GuestbookAuthUser): void {
	authUser = user;
	const nextProfile = {
		nick: user.display_name,
		mail: user.email ?? "",
		link: user.url ?? "",
	};
	profile = nextProfile;
	saveCommentProfile(nextProfile);
}

async function handleLogin(): Promise<void> {
	if (isLoggingIn) return;
	isLoggingIn = true;
	composerError = "";
	try {
		const user = await loginWalineUser();
		saveCommentAuthUser(user);
		applyAuthUser(user);
		await loadFirst(sort);
	} catch (caught) {
		composerError =
			getCommentErrorMessage(caught) || i18n(I18nKey.gbLoginFailed);
	} finally {
		isLoggingIn = false;
	}
}

async function restoreReturnedLogin(token: string): Promise<void> {
	isLoggingIn = true;
	try {
		const user = await restoreWalineLoginToken(token);
		applyAuthUser(user);
		composerError = "";
	} catch (caught) {
		composerError =
			getCommentErrorMessage(caught) || i18n(I18nKey.gbLoginVerifyFailed);
	} finally {
		isLoggingIn = false;
	}
}

function handleLogout(): void {
	clearCommentAuthUser();
	authUser = null;
	composerError = "";
	void loadFirst(sort);
}

function handleProfileChange(next: GuestbookProfile): void {
	profile = next;
	saveCommentProfile(next);
}

// 再点一次同一条就收起，回复框直接开在这一条下方
function handleReply(node: CommentNode): void {
	replyTarget = replyTarget?.objectId === node.objectId ? null : node;
}

/** 楼层里点「登录」：滚到顶部输入框，并让它展开登录区 + 高亮身份条 */
function handleRequestLogin(): void {
	composerHost?.scrollIntoView({ behavior: "smooth", block: "center" });
	loginHintToken += 1;
}

onMount(() => {
	profile = readCommentProfile();
	authUser = readCommentAuthUser();
	likedIds = readLikedIds(path);
	const returnedToken = readWalineLoginToken(window.location.href);
	if (returnedToken && commentLoginMode !== "disable") {
		void (async () => {
			await restoreReturnedLogin(returnedToken);
			await loadFirst(sort);
		})();
	} else {
		if (returnedToken) removeWalineLoginToken();
		void loadFirst(sort);
	}
	return () => {
		requestController?.abort();
	};
});
</script>

<section class="cm-section" aria-label={i18n(I18nKey.commentSection)}>
	<div bind:this={composerHost} class="cm-section__composer">
		<p class="cm-agreement">
			<span>{i18n(I18nKey.cmAgreementPrefix)}</span>
			<button
				class="cm-agreement__link"
				type="button"
				onclick={() => window.openPrivacyModal && window.openPrivacyModal()}
			>
				{i18n(I18nKey.cmAgreementLink)}
			</button>
			<span>{i18n(I18nKey.cmAgreementSuffix)}</span>
		</p>

		<CommentComposer
			{profile}
			{authUser}
			{draft}
			{loginHintToken}
			error={composerError}
			isSending={isSending}
			loggingIn={isLoggingIn}
			onProfileChange={handleProfileChange}
			onDraftChange={(value) => (draft = value)}
			onLogin={() => void handleLogin()}
			onLogout={handleLogout}
			onSend={handleSend}
			onError={(message) => (composerError = message)}
		/>
	</div>

	<div class="cm-toolbar">
		<h3 class="cm-toolbar__count">
			{isLoading ? i18n(I18nKey.comments) : countLabel}
		</h3>
		<div class="cm-sort" role="group" aria-label={i18n(I18nKey.commentSection)}>
			{#each SORT_OPTIONS as option (option.value)}
				<button
					class="cm-sort__item"
					class:is-active={sort === option.value}
					type="button"
					aria-pressed={sort === option.value}
					onclick={() => changeSort(option.value)}
				>
					{i18n(option.label)}
				</button>
			{/each}
		</div>
	</div>

	{#if isLoading}
		<div class="cm-skeleton" aria-busy="true">
			{#each [0, 1, 2] as row (row)}
				<div class="cm-skeleton__row">
					<span class="cm-skeleton__avatar"></span>
					<div class="cm-skeleton__copy">
						<span class="cm-skeleton__line cm-skeleton__line--short"></span>
						<span class="cm-skeleton__line"></span>
						<span class="cm-skeleton__line cm-skeleton__line--half"></span>
					</div>
				</div>
			{/each}
		</div>
	{:else if loadError}
		<div class="cm-state" role="alert">
			<MessageSquare size={22} aria-hidden="true" />
			<p>{loadError}</p>
			<button class="cm-state__action" type="button" onclick={() => void loadFirst(sort)}>
				{i18n(I18nKey.cmReload)}
			</button>
		</div>
	{:else if roots.length === 0}
		<div class="cm-state">
			<MessageSquare size={22} aria-hidden="true" />
			<p>{i18n(I18nKey.cmEmpty)}</p>
		</div>
	{:else}
		<div class="cm-list">
			{#each roots as root (root.objectId)}
				<CommentItem
					node={root}
					{likedIds}
					canPin={isAdmin}
					canDelete={canDelete(root)}
					{rssHref}
					replyTargetId={replyTarget?.objectId ?? null}
					{authUser}
					{profile}
					onReply={handleReply}
					onRequestLogin={handleRequestLogin}
					onReplySubmit={handleReplySubmit}
					onReplyCancel={() => (replyTarget = null)}
					onLike={(node) => void handleLike(node)}
					onDelete={(node) => void handleDelete(node)}
					onPin={(node) => void handlePin(node)}
					onEdit={handleEdit}
					onStatus={handleStatus}
				/>
			{/each}
		</div>

		{#if hasMore}
			<button class="cm-expand cm-expand--more" type="button" onclick={() => void loadMore()} disabled={isLoadingMore}>
				{#if isLoadingMore}
					<LoaderCircle class="is-spinning" size={15} aria-hidden="true" />
					{i18n(I18nKey.cmLoadMore)}
				{:else}
					{i18n(I18nKey.cmLoadMore)}
					<ChevronDown size={15} aria-hidden="true" />
				{/if}
			</button>
		{/if}
	{/if}
</section>
