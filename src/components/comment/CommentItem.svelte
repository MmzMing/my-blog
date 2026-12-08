<script lang="ts">
import {
	ChevronDown,
	ChevronUp,
	Globe,
	Heart,
	Laptop,
	MapPin,
	MessageCircle,
	Monitor,
	Pencil,
	Pin,
	PinOff,
	Rss,
	Trash2,
	UserRound,
} from "lucide-svelte";
import { tick } from "svelte";
import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import type { CommentNode } from "@/types/comment";
import type {
	GuestbookAuthUser,
	GuestbookProfile,
} from "@/types/guestbook-chat";
import { buildMailAvatarUrl } from "@/utils/avatar-utils";
import { restoreEmojiShortcodes, serializeEmoji } from "@/utils/comment-emoji";
import { formatDateI18n, formatDateToYYYYMMDD } from "@/utils/date-utils";
import CommentEmojiButton from "./CommentEmojiButton.svelte";
import CommentImageButton from "./CommentImageButton.svelte";
import Self from "./CommentItem.svelte";

interface Props {
	node: CommentNode;
	/** 回复不参与折叠与连线，只渲染单条 */
	isReply?: boolean;
	likedIds: Set<number>;
	/** 管理员可置顶、改审核状态，作者本人可编辑/删除 */
	canPin: boolean;
	canDelete: boolean;
	/** 本篇评论的 RSS 订阅地址 */
	rssHref: string;
	/** 当前正在回复哪一条，用于在这一条下方就地展开输入框 */
	replyTargetId: number | null;
	/** 就地回复框里要显示的身份信息 */
	authUser: GuestbookAuthUser | null;
	profile: GuestbookProfile;
	onReply: (node: CommentNode) => void;
	/** 未登录时跳到顶部输入框的登录位置 */
	onRequestLogin: () => void;
	onReplySubmit: (node: CommentNode, content: string) => Promise<string>;
	onReplyCancel: () => void;
	onLike: (node: CommentNode) => void;
	onDelete: (node: CommentNode) => void;
	onPin: (node: CommentNode) => void;
	onEdit: (node: CommentNode, content: string) => Promise<string>;
	onStatus: (
		node: CommentNode,
		status: "approved" | "waiting" | "spam",
	) => Promise<void>;
}

let {
	node,
	isReply = false,
	likedIds,
	canPin,
	canDelete,
	rssHref,
	replyTargetId,
	authUser,
	profile,
	onReply,
	onRequestLogin,
	onReplySubmit,
	onReplyCancel,
	onLike,
	onDelete,
	onPin,
	onEdit,
	onStatus,
}: Props = $props();

// 超过这个数量的回复默认收起，避免单条评论撑满整屏
const COLLAPSE_THRESHOLD = 3;
const STATUS_OPTIONS: {
	value: "approved" | "waiting" | "spam";
	label: I18nKey;
}[] = [
	{ value: "approved", label: I18nKey.cmApprove },
	{ value: "waiting", label: I18nKey.cmWaiting },
	{ value: "spam", label: I18nKey.cmSpam },
];

let expanded = $state(false);
// 删除是不可逆操作，先在操作行内就地二次确认，避免误触
let confirmingDelete = $state(false);
let isEditing = $state(false);
let editDraft = $state("");
let isSaving = $state(false);
let isUploadingEdit = $state(false);
let editError = $state("");
let isStatusPending = $state(false);
let editTextarea = $state<HTMLTextAreaElement | null>(null);
let replyDraft = $state("");
let replyError = $state("");
let isSubmittingReply = $state(false);
let replyTextarea = $state<HTMLTextAreaElement | null>(null);

const isReplying = $derived(replyTargetId === node.objectId);
// 就地回复框顶部的身份信息，与主输入框同源
const replyIdentityName = $derived(
	authUser?.display_name || profile.nick.trim() || i18n(I18nKey.gbVisitor),
);
const replyIdentityState = $derived(
	authUser ? i18n(I18nKey.gbLoggedIn) : i18n(I18nKey.gbNotLoggedIn),
);
const replyIdentityAvatar = $derived(
	authUser?.avatar || buildMailAvatarUrl(profile.mail),
);

const liked = $derived(likedIds.has(node.objectId));
const children = $derived(node.children);
const hasChildren = $derived(children.length > 0);
const hiddenCount = $derived(
	!expanded && children.length > COLLAPSE_THRESHOLD
		? children.length - COLLAPSE_THRESHOLD
		: 0,
);
const visibleChildren = $derived(
	hiddenCount > 0 ? children.slice(0, COLLAPSE_THRESHOLD) : children,
);
const initials = $derived(
	Array.from(node.author.nick.trim() || "访")
		.slice(0, 2)
		.join("")
		.toUpperCase(),
);
const createdDate = $derived(new Date(node.createdAt));
const timeLabel = $derived(formatDateToYYYYMMDD(createdDate));
const timeTitle = $derived(formatDateI18n(createdDate, true));
const hasProfileInfo = $derived(
	Boolean(
		node.author.link ||
			node.author.addr ||
			node.author.browser ||
			node.author.os,
	),
);
// 资料卡里只展示站点主机名，完整地址放在 title 与链接目标里
const siteHost = $derived(
	node.author.link ? formatSiteHost(node.author.link) : "",
);

function formatSiteHost(link: string): string {
	try {
		return new URL(link).host;
	} catch {
		return link;
	}
}

/**
 * 历史评论的 orig 有时存成了 HTML（老客户端/后台提交），直接塞进编辑器会看到标签。
 * 这里把图片和换行还原成 Markdown，其余标签拍平成纯文本；
 * 表情图片再还原成 `:key:` 短码，编辑器里不至于出现一整串链接。
 */
function toEditableSource(raw: string): string {
	if (!raw) return raw;
	if (!/<[a-z][^>]*>/iu.test(raw)) return restoreEmojiShortcodes(raw);
	const doc = new DOMParser().parseFromString(raw, "text/html");
	for (const image of Array.from(doc.body.querySelectorAll("img"))) {
		const alt = image.getAttribute("alt") ?? "";
		const src = image.getAttribute("src") ?? "";
		image.replaceWith(doc.createTextNode(`![${alt}](${src})`));
	}
	for (const br of Array.from(doc.body.querySelectorAll("br"))) {
		br.replaceWith(doc.createTextNode("\n"));
	}
	return restoreEmojiShortcodes((doc.body.textContent ?? "").trim());
}

function startEdit(): void {
	editDraft = toEditableSource(node.raw ?? "");
	editError = "";
	isEditing = true;
	void tick().then(() => {
		editTextarea?.focus();
		const end = editDraft.length;
		editTextarea?.setSelectionRange(end, end);
	});
}

function cancelEdit(): void {
	isEditing = false;
	editError = "";
}

async function saveEdit(): Promise<void> {
	const content = editDraft.trim();
	if (!content || isSaving || isUploadingEdit) return;
	isSaving = true;
	const failure = await onEdit(node, await serializeEmoji(content));
	isSaving = false;
	if (!failure) isEditing = false;
	else editError = failure;
}

async function changeStatus(
	status: "approved" | "waiting" | "spam",
): Promise<void> {
	if (isStatusPending || node.status === status) return;
	isStatusPending = true;
	await onStatus(node, status);
	isStatusPending = false;
}

async function submitReply(): Promise<void> {
	const content = replyDraft.trim();
	if (!content || isSubmittingReply) return;
	isSubmittingReply = true;
	replyError = "";
	const failure = await onReplySubmit(node, await serializeEmoji(content));
	isSubmittingReply = false;
	if (!failure) replyDraft = "";
	else replyError = failure;
}

function handleReplyKeydown(event: KeyboardEvent): void {
	if (event.key !== "Enter" || (!event.metaKey && !event.ctrlKey)) return;
	event.preventDefault();
	void submitReply();
}

/** 表情短码 / 图片语法插到光标处 */
function insertReplyContent(text: string): void {
	const element = replyTextarea;
	if (!element) {
		replyDraft += text;
		return;
	}
	const start = element.selectionStart ?? replyDraft.length;
	const end = element.selectionEnd ?? start;
	replyDraft = `${replyDraft.slice(0, start)}${text}${replyDraft.slice(end)}`;
	void tick().then(() => {
		const position = start + text.length;
		element.focus();
		element.setSelectionRange(position, position);
	});
}

/** 编辑框同理：图片与表情插在光标处，保存时再统一转成图片语法 */
function insertEditContent(text: string): void {
	const element = editTextarea;
	if (!element) {
		editDraft += text;
		return;
	}
	const start = element.selectionStart ?? editDraft.length;
	const end = element.selectionEnd ?? start;
	editDraft = `${editDraft.slice(0, start)}${text}${editDraft.slice(end)}`;
	void tick().then(() => {
		const position = start + text.length;
		element.focus();
		element.setSelectionRange(position, position);
	});
}

// 打开就地回复时展开全部楼中楼，保证新回复不会藏在折叠里
$effect(() => {
	if (!isReplying) {
		replyDraft = "";
		replyError = "";
		return;
	}
	expanded = true;
	void tick().then(() => replyTextarea?.focus());
});
</script>

<article
	id={`comment-${node.objectId}`}
	class="cm-comment"
	class:cm-comment--reply={isReply}
	class:cm-comment--threaded={hasChildren}
>
	<div class="cm-rail">
		<span class="cm-avatar">
			{#if node.author.avatar}
				<img
					src={node.author.avatar}
					alt=""
					loading="lazy"
					referrerpolicy="no-referrer"
					onerror={(event) =>
						((event.currentTarget as HTMLImageElement).style.display = "none")}
				/>
			{/if}
			<span class="cm-avatar__fallback" aria-hidden="true">{initials}</span>
		</span>
	</div>

	<div class="cm-body">
		<header class="cm-head">
			<div class="cm-identity">
				{#if node.sticky}
					<span class="cm-badge cm-badge--sticky">{i18n(I18nKey.pinnedBadge)}</span>
				{/if}
				{#if node.author.link}
					<a
						class="cm-name"
						href={node.author.link}
						target="_blank"
						rel="nofollow noopener noreferrer"
						title={i18n(I18nKey.gbVisitSiteTitle).replace("{nick}", node.author.nick)}
					>
						{node.author.nick || i18n(I18nKey.gbVisitor)}
					</a>
				{:else}
					<span class="cm-name">{node.author.nick || i18n(I18nKey.gbVisitor)}</span>
				{/if}
				{#if node.author.isAdmin}
					<span class="cm-badge cm-badge--role">{i18n(I18nKey.gbAdmin)}</span>
				{/if}
				{#if node.author.label}
					<span class="cm-badge">{node.author.label}</span>
				{/if}
				{#if node.status === "waiting"}
					<span class="cm-badge cm-badge--waiting">{i18n(I18nKey.gbPendingReview)}</span>
				{/if}
				<span class="cm-sep" aria-hidden="true">·</span>
				<time class="cm-time" datetime={createdDate.toISOString()} title={timeTitle}>
					{timeLabel}
				</time>
			</div>

			{#if canPin && !isEditing}
				<div class="cm-status" role="group">
					{#each STATUS_OPTIONS as option (option.value)}
						<button
							class="cm-status__btn"
							class:is-current={node.status === option.value}
							type="button"
							data-status={option.value}
							disabled={isStatusPending || node.status === option.value}
							onclick={() => void changeStatus(option.value)}
						>
							{i18n(option.label)}
						</button>
					{/each}
				</div>
			{/if}

			{#if hasProfileInfo}
				<div class="cm-profile" role="tooltip">
					{#if node.author.link}
						<a
							class="cm-profile__row cm-profile__row--link"
							href={node.author.link}
							target="_blank"
							rel="nofollow noopener noreferrer"
							title={node.author.link}
						>
							<Globe size={13} aria-hidden="true" />
							<span class="cm-profile__label">{i18n(I18nKey.gbLink)}</span>
							<span class="cm-profile__value">{siteHost}</span>
						</a>
					{/if}
					{#if node.author.addr}
						<span class="cm-profile__row">
							<MapPin size={13} aria-hidden="true" />
							<span class="cm-profile__label">{i18n(I18nKey.cmLocation)}</span>
							<span class="cm-profile__value">{node.author.addr}</span>
						</span>
					{/if}
					{#if node.author.browser}
						<span class="cm-profile__row">
							<Monitor size={13} aria-hidden="true" />
							<span class="cm-profile__label">{i18n(I18nKey.cmBrowser)}</span>
							<span class="cm-profile__value">{node.author.browser}</span>
						</span>
					{/if}
					{#if node.author.os}
						<span class="cm-profile__row">
							<Laptop size={13} aria-hidden="true" />
							<span class="cm-profile__label">{i18n(I18nKey.cmSystem)}</span>
							<span class="cm-profile__value">{node.author.os}</span>
						</span>
					{/if}
				</div>
			{/if}
		</header>

		{#if isReply && node.replyToNick}
			<p class="cm-reply-to">
				{i18n(I18nKey.gbComposerReplyTo).replace("{nick}", node.replyToNick)}
			</p>
		{/if}

		{#if isEditing}
			<div class="cm-edit">
				<textarea
					bind:this={editTextarea}
					class="cm-edit__input"
					bind:value={editDraft}
					rows="3"
					aria-label={i18n(I18nKey.cmEdit)}
					disabled={isSaving}
				></textarea>
				<div class="cm-edit__bar">
					<div class="cm-edit__tools">
						<CommentImageButton
							onInsert={insertEditContent}
							onError={(message) => (editError = message)}
							onBusyChange={(busy) => (isUploadingEdit = busy)}
							disabled={isSaving}
						/>
						<CommentEmojiButton onInsert={insertEditContent} disabled={isSaving} />
					</div>
					{#if editError}
						<span class="cm-edit__error" role="alert">{editError}</span>
					{/if}
					<button
						class="cm-edit__cancel"
						type="button"
						onclick={cancelEdit}
						disabled={isSaving}
					>
						{i18n(I18nKey.cancel)}
					</button>
					<button
						class="cm-edit__save"
						type="button"
						onclick={() => void saveEdit()}
						disabled={isSaving || isUploadingEdit || !editDraft.trim()}
					>
						{isSaving ? i18n(I18nKey.saving) : i18n(I18nKey.save)}
					</button>
				</div>
			</div>
		{:else}
			<div class="cm-content">{@html node.content}</div>
		{/if}

		{#if !isEditing}
		<footer class="cm-actions">
			{#if confirmingDelete}
				<div
					class="cm-confirm"
					role="alertdialog"
					aria-label={i18n(I18nKey.cmDeleteWarning)}
				>
					<span class="cm-confirm__text">{i18n(I18nKey.cmDeleteWarning)}</span>
					<button
						class="cm-confirm__danger"
						type="button"
						onclick={() => {
							confirmingDelete = false;
							onDelete(node);
						}}
					>
						{i18n(I18nKey.deleteLabel)}
					</button>
					<button
						class="cm-confirm__cancel"
						type="button"
						onclick={() => (confirmingDelete = false)}
					>
						{i18n(I18nKey.cancel)}
					</button>
				</div>
			{:else}
				<button
					class="cm-action"
					type="button"
					onclick={() => onReply(node)}
					aria-label={i18n(I18nKey.gbReplyAria).replace(
						"{nick}",
						node.author.nick || i18n(I18nKey.gbVisitor),
					)}
					data-tooltip={i18n(I18nKey.cmReply)}
				>
					<MessageCircle size={16} aria-hidden="true" />
					{#if hasChildren}<span class="cm-action__count">{children.length}</span>{/if}
				</button>
				<button
					class="cm-action"
					class:is-liked={liked}
					type="button"
					onclick={() => onLike(node)}
					aria-pressed={liked}
					aria-label={i18n(I18nKey.cmLike)}
					data-tooltip={i18n(I18nKey.cmLike)}
				>
					<Heart size={16} aria-hidden="true" />
					{#if node.like > 0}<span class="cm-action__count">{node.like}</span>{/if}
				</button>
				{#if rssHref}
					<a
						class="cm-action"
						href={rssHref}
						target="_blank"
						rel="noopener noreferrer"
						aria-label={i18n(I18nKey.cmSubscribe)}
						data-tooltip={i18n(I18nKey.cmSubscribe)}
					>
						<Rss size={16} aria-hidden="true" />
					</a>
				{/if}

				{#if canPin || canDelete}
					<div class="cm-actions__tools">
						{#if canDelete}
							<button
								class="cm-action"
								type="button"
								onclick={startEdit}
								aria-label={i18n(I18nKey.cmEdit)}
								data-tooltip={i18n(I18nKey.cmEdit)}
							>
								<Pencil size={15} aria-hidden="true" />
							</button>
						{/if}
						{#if canPin}
							<button
								class="cm-action"
								type="button"
								onclick={() => onPin(node)}
								aria-label={node.sticky ? i18n(I18nKey.cmUnpin) : i18n(I18nKey.cmPin)}
								data-tooltip={node.sticky ? i18n(I18nKey.cmUnpin) : i18n(I18nKey.cmPin)}
							>
								{#if node.sticky}
									<PinOff size={15} aria-hidden="true" />
								{:else}
									<Pin size={15} aria-hidden="true" />
								{/if}
							</button>
						{/if}
						{#if canDelete}
							<button
								class="cm-action cm-action--danger"
								type="button"
								onclick={() => (confirmingDelete = true)}
								aria-label={i18n(I18nKey.deleteLabel)}
								data-tooltip={i18n(I18nKey.deleteLabel)}
							>
								<Trash2 size={15} aria-hidden="true" />
							</button>
						{/if}
					</div>
				{/if}
			{/if}
		</footer>
		{/if}

		{#if isReplying}
			<div class="cm-inline-reply">
				<div class="cm-inline-reply__identity">
					<span class="cm-inline-reply__mark" aria-hidden="true">
						<UserRound size={13} />
						{#if replyIdentityAvatar}
							<img
								src={replyIdentityAvatar}
								alt=""
								loading="lazy"
								referrerpolicy="no-referrer"
								onerror={(event) =>
									((event.currentTarget as HTMLImageElement).style.display =
										"none")}
							/>
						{/if}
					</span>
					<span class="cm-inline-reply__name">{replyIdentityName}</span>
					<span class="cm-inline-reply__state">{replyIdentityState}</span>
					{#if !authUser}
						<button
							class="cm-inline-reply__login"
							type="button"
							onclick={onRequestLogin}
						>
							{i18n(I18nKey.login)}
						</button>
					{/if}
				</div>
				<textarea
					bind:this={replyTextarea}
					class="cm-inline-reply__input"
					bind:value={replyDraft}
					onkeydown={handleReplyKeydown}
					rows="2"
					maxlength="300"
					placeholder={i18n(I18nKey.gbComposerReplyTo).replace(
						"{nick}",
						node.author.nick || i18n(I18nKey.gbVisitor),
					)}
					aria-label={i18n(I18nKey.gbReplyAria).replace(
						"{nick}",
						node.author.nick || i18n(I18nKey.gbVisitor),
					)}
					disabled={isSubmittingReply}
				></textarea>
				<div class="cm-inline-reply__bar">
					<div class="cm-inline-reply__tools">
						<CommentImageButton
							onInsert={insertReplyContent}
							onError={(message) => (replyError = message)}
						/>
						<CommentEmojiButton onInsert={insertReplyContent} />
					</div>
					<span class="cm-inline-reply__count">
						{replyDraft.length}/300
					</span>
					{#if replyError}
						<span class="cm-inline-reply__error" role="alert">{replyError}</span>
					{/if}
					<button
						class="cm-inline-reply__cancel"
						type="button"
						onclick={onReplyCancel}
						disabled={isSubmittingReply}
					>
						{i18n(I18nKey.cancel)}
					</button>
					<button
						class="cm-inline-reply__send"
						type="button"
						onclick={() => void submitReply()}
						disabled={isSubmittingReply || !replyDraft.trim()}
					>
						{isSubmittingReply ? i18n(I18nKey.sending) : i18n(I18nKey.send)}
					</button>
				</div>
			</div>
		{/if}
	</div>

	{#if hasChildren}
		<div class="cm-replies">
			{#each visibleChildren as child (child.objectId)}
				<Self
					node={child}
					{likedIds}
					{canPin}
					{canDelete}
					{rssHref}
					{replyTargetId}
					{authUser}
					{profile}
					{onReply}
					{onRequestLogin}
					{onReplySubmit}
					{onReplyCancel}
					{onLike}
					{onDelete}
					{onPin}
					{onEdit}
					{onStatus}
					isReply
				/>
			{/each}

			{#if hiddenCount > 0}
				<button class="cm-expand" type="button" onclick={() => (expanded = true)}>
					{i18n(I18nKey.cmExpandReplies).replace(
						"{count}",
						String(hiddenCount),
					)}
					<ChevronDown size={15} aria-hidden="true" />
				</button>
			{:else if expanded && children.length > COLLAPSE_THRESHOLD}
				<button class="cm-expand" type="button" onclick={() => (expanded = false)}>
					{i18n(I18nKey.cmCollapseReplies)}
					<ChevronUp size={15} aria-hidden="true" />
				</button>
			{/if}
		</div>
	{/if}
</article>
