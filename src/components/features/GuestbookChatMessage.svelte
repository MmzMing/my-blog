<script lang="ts">
import {
	Check,
	Copy,
	ImagePlus,
	Laptop,
	LoaderCircle,
	MapPin,
	Monitor,
	Pencil,
	Reply,
	RotateCcw,
	Smile,
	Trash2,
	X,
} from "lucide-svelte";
import { commentConfig } from "@/config/commentConfig";
import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import type {
	GuestbookChatMessage,
	GuestbookEmojiPack,
} from "@/types/guestbook-chat";
import {
	getGuestbookInitials,
	getGuestbookTextLength,
	loadGuestbookEmojiPacks,
	uploadGuestbookImage,
	WALINE_INLINE_IMAGE_SIZE_LIMIT,
} from "@/utils/guestbook-chat";
import {
	renderGuestbookMessage,
	renderGuestbookQuotePreview,
} from "@/utils/guestbook-chat-markup";

interface Props {
	message: GuestbookChatMessage;
	showFingerprint: boolean;
	referencedMessage?: GuestbookChatMessage;
	timeLabel: string;
	canManage: boolean;
	isEditing: boolean;
	isMutating: boolean;
	editDraft: string;
	actionError?: string;
	onReply: (message: GuestbookChatMessage) => void;
	onEdit: (message: GuestbookChatMessage) => void;
	onEditDraftChange: (draft: string) => void;
	onEditCancel: () => void;
	onEditSave: (message: GuestbookChatMessage) => void;
	onDelete: (message: GuestbookChatMessage) => void;
	onJump: (message: GuestbookChatMessage) => void;
	onRetry: (message: GuestbookChatMessage) => void;
	onDiscard: (message: GuestbookChatMessage) => void;
	onCopyError: (message: string) => void;
}

let {
	message,
	showFingerprint,
	referencedMessage,
	timeLabel,
	canManage,
	isEditing,
	isMutating,
	editDraft,
	actionError,
	onReply,
	onEdit,
	onEditDraftChange,
	onEditCancel,
	onEditSave,
	onDelete,
	onJump,
	onRetry,
	onDiscard,
	onCopyError,
}: Props = $props();

let copied = $state(false);

const EDIT_MAX_LENGTH = 300;
const EDIT_MAX_REMOTE_IMAGE_SIZE = 5 * 1024 * 1024;
const EDIT_TEXTAREA_MAX_HEIGHT = 192;
const editEmojiSources = commentConfig.waline?.emoji ?? [];
const editImageUploadURL = commentConfig.waline?.imageUploadURL ?? "";
const editMaxImageSize = editImageUploadURL
	? EDIT_MAX_REMOTE_IMAGE_SIZE
	: WALINE_INLINE_IMAGE_SIZE_LIMIT;
const editSupportedImageTypes = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
]);

let editTextarea = $state<HTMLTextAreaElement | null>(null);
let editEmojiTrigger = $state<HTMLButtonElement | null>(null);
let editEmojiPanel = $state<HTMLDivElement | null>(null);
let editImageInput = $state<HTMLInputElement | null>(null);
let showEditEmojiPicker = $state(false);
let editEmojiPacks = $state<GuestbookEmojiPack[]>([]);
let editActiveEmojiPackIndex = $state(0);
let editEmojiLoading = $state(false);
let editEmojiError = $state("");
let editUploading = $state(false);
const editActiveEmojiPack = $derived(
	editEmojiPacks[editActiveEmojiPackIndex] ?? null,
);

const quotePreview = $derived(
	referencedMessage
		? renderGuestbookQuotePreview(referencedMessage.body)
		: i18n(I18nKey.gbQuoteNotLoaded),
);
const renderedBody = $derived(renderGuestbookMessage(message.body));

async function copyMessage() {
	try {
		await navigator.clipboard.writeText(message.body);
		copied = true;
		window.setTimeout(() => (copied = false), 1600);
	} catch {
		onCopyError(i18n(I18nKey.gbCopyFailed));
	}
}

function resizeEditTextarea() {
	if (!editTextarea) return;
	const cssMax = Number.parseFloat(getComputedStyle(editTextarea).maxHeight);
	editTextarea.style.height = "auto";
	editTextarea.style.height = `${Math.min(
		editTextarea.scrollHeight,
		Number.isFinite(cssMax) ? cssMax : EDIT_TEXTAREA_MAX_HEIGHT,
	)}px`;
}

function handleEditInput(event: Event) {
	onEditDraftChange((event.currentTarget as HTMLTextAreaElement).value);
	resizeEditTextarea();
}

function insertEditContent(content: string) {
	const textarea = editTextarea;
	if (!textarea) {
		const nextDraft = `${editDraft}${content}`;
		if (getGuestbookTextLength(nextDraft) > EDIT_MAX_LENGTH) {
			onCopyError(
				i18n(I18nKey.gbMsgMaxLength).replace("{max}", String(EDIT_MAX_LENGTH)),
			);
			return;
		}
		onEditDraftChange(nextDraft);
		return;
	}
	const start = textarea.selectionStart;
	const end = textarea.selectionEnd;
	const nextDraft = `${editDraft.slice(0, start)}${content}${editDraft.slice(end)}`;
	if (getGuestbookTextLength(nextDraft) > EDIT_MAX_LENGTH) {
		onCopyError(
			i18n(I18nKey.gbMsgMaxLength).replace("{max}", String(EDIT_MAX_LENGTH)),
		);
		return;
	}
	onEditDraftChange(nextDraft);
	void tick().then(() => {
		if (!editTextarea) return;
		editTextarea.focus();
		editTextarea.setSelectionRange(
			start + content.length,
			start + content.length,
		);
		resizeEditTextarea();
	});
}

async function loadEditEmojis() {
	if (editEmojiLoading) return;
	editEmojiLoading = true;
	editEmojiError = "";
	try {
		editEmojiPacks = await loadGuestbookEmojiPacks(editEmojiSources);
		editActiveEmojiPackIndex = 0;
	} catch (error) {
		editEmojiError =
			error instanceof Error ? error.message : i18n(I18nKey.gbEmojiLoadFailed);
	} finally {
		editEmojiLoading = false;
	}
}

function toggleEditEmojiPicker() {
	showEditEmojiPicker = !showEditEmojiPicker;
	if (showEditEmojiPicker && editEmojiPacks.length === 0) void loadEditEmojis();
}

function insertEditEmoji(emoji: GuestbookEmojiPack["items"][number]) {
	insertEditContent(`![${emoji.key}](${emoji.url})`);
	showEditEmojiPicker = false;
}

function openEditImagePicker() {
	showEditEmojiPicker = false;
	editImageInput?.click();
}

async function handleEditImageSelection(event: Event) {
	const input = event.currentTarget as HTMLInputElement;
	const file = input.files?.[0];
	input.value = "";
	if (!file) return;
	if (!editSupportedImageTypes.has(file.type)) {
		onCopyError(i18n(I18nKey.gbImageTypeUnsupported));
		return;
	}
	if (file.size > editMaxImageSize) {
		onCopyError(
			i18n(
				editImageUploadURL
					? I18nKey.gbImageTooLarge
					: I18nKey.gbImageTooLargeInline,
			),
		);
		return;
	}

	editUploading = true;
	try {
		const url = await uploadGuestbookImage(file, editImageUploadURL);
		const name = file.name
			.replace(/\.[^.]+$/u, "")
			.replace(/[[\]]/gu, "")
			.trim();
		insertEditContent(`![${name || i18n(I18nKey.image)}](${url})`);
	} catch (error) {
		onCopyError(
			error instanceof Error
				? error.message
				: i18n(I18nKey.gbImageUploadFailed),
		);
	} finally {
		editUploading = false;
	}
}

function handleEditWindowPointerdown(event: PointerEvent) {
	if (!showEditEmojiPicker) return;
	const target = event.target;
	if (!(target instanceof Node)) return;
	if (editEmojiTrigger?.contains(target) || editEmojiPanel?.contains(target)) {
		return;
	}
	showEditEmojiPicker = false;
}

$effect(() => {
	if (!isEditing) {
		showEditEmojiPicker = false;
		return;
	}
	editDraft;
	void tick().then(() => resizeEditTextarea());
});
</script>

<svelte:window onpointerdown={handleEditWindowPointerdown} />

<article
	id={`guestbook-message-${message.id}`}
	class:is-admin={message.isAdmin}
	class:is-failed={message.localState === "failed"}
	class:is-sending={message.localState === "sending"}
	class="guestbook-message"
>
	{#if message.replyToId}
		<button
			class="guestbook-message__quote"
			type="button"
			onclick={() => onJump(message)}
			aria-label={i18n(I18nKey.gbJumpToQuoteAria).replace(
				"{nick}",
				message.replyToNick || i18n(I18nKey.gbVisitor),
			)}
			title={i18n(I18nKey.gbJumpToQuoteTitle)}
		>
			<span class="guestbook-message__quote-avatar" aria-hidden="true">
				<span>{getGuestbookInitials(referencedMessage?.nick || message.replyToNick || i18n(I18nKey.gbVisitor))}</span>
				{#if referencedMessage?.avatar}
					<img
						src={referencedMessage.avatar}
						alt=""
						loading="lazy"
						referrerpolicy="no-referrer"
						onerror={(event) =>
							((event.currentTarget as HTMLImageElement).style.display = "none")}
					/>
				{/if}
			</span>
			<span class="guestbook-message__quote-copy">
				<strong>@{message.replyToNick || i18n(I18nKey.gbVisitor)}</strong>
				<small>{@html quotePreview}</small>
			</span>
		</button>
	{/if}

	<div class="guestbook-message__main">
	<div class="guestbook-message__avatar" aria-hidden="true">
		<span>{getGuestbookInitials(message.nick)}</span>
		{#if message.avatar}
			<img
				src={message.avatar}
				alt=""
				loading="lazy"
				referrerpolicy="no-referrer"
				onerror={(event) =>
					((event.currentTarget as HTMLImageElement).style.display = "none")}
			/>
		{/if}
	</div>

	<div class="guestbook-message__column">
		<div class="guestbook-message__heading">
			<span class="guestbook-message__author">
				{#if message.link}
					<a
						class="guestbook-message__author-link"
						href={message.link}
						target="_blank"
						rel="nofollow noopener noreferrer"
						title={i18n(I18nKey.gbVisitSiteTitle).replace(
							"{nick}",
							message.nick,
						)}
					>
						{message.nick}
					</a>
				{:else}
					<strong>{message.nick}</strong>
				{/if}
			</span>
			{#if message.isAdmin}
				<span class="guestbook-message__badge guestbook-message__badge--admin">{i18n(I18nKey.gbAdmin)}</span>
			{/if}
			{#if message.label}
				<span class="guestbook-message__badge">{message.label}</span>
			{/if}
			<time
				class="guestbook-message__time"
				datetime={new Date(message.createdAt).toISOString()}>{timeLabel}</time
			>
			{#if message.status === "waiting"}
				<span class="guestbook-message__badge guestbook-message__badge--waiting">{i18n(I18nKey.gbPendingReview)}</span>
			{/if}
		</div>

		<div class="guestbook-message__bubble-row">
			<div class="guestbook-message__bubble">
				{#if isEditing}
					<div class="guestbook-message__editor">
						<textarea
							bind:this={editTextarea}
							class="guestbook-message__edit-input"
							value={editDraft}
							oninput={handleEditInput}
							rows="1"
							disabled={isMutating}
							aria-label={i18n(I18nKey.gbEditMessageWithName).replace(
								"{nick}",
								message.nick,
							)}
						></textarea>
						<div class="guestbook-message__edit-actions">
							<div class="guestbook-message__edit-tools">
								<button
									bind:this={editEmojiTrigger}
									type="button"
									class="guestbook-message__edit-tool"
									class:is-active={showEditEmojiPicker}
									onclick={toggleEditEmojiPicker}
									aria-label={i18n(I18nKey.gbEmojiAria)}
									aria-expanded={showEditEmojiPicker}
									aria-controls={`guestbook-edit-emoji-${message.id}`}
									data-tooltip={i18n(I18nKey.emoji)}
									disabled={isMutating}
								>
									<Smile size={18} aria-hidden="true" />
								</button>
								<button
									type="button"
									class="guestbook-message__edit-tool"
									onclick={openEditImagePicker}
									aria-label={i18n(I18nKey.gbUploadImageAria)}
									data-tooltip={i18n(I18nKey.image)}
									disabled={isMutating || editUploading}
								>
									{#if editUploading}
										<LoaderCircle class="is-spinning" size={18} aria-hidden="true" />
									{:else}
										<ImagePlus size={18} aria-hidden="true" />
									{/if}
								</button>
							</div>
							<span class="guestbook-message__edit-count"
								>{i18n(I18nKey.gbCharCount)
									.replace("{count}", String(getGuestbookTextLength(editDraft)))
									.replace("{max}", String(EDIT_MAX_LENGTH))}</span
							>
							<div class="guestbook-message__edit-buttons">
								<button
									type="button"
									class="guestbook-message__edit-cancel"
									onclick={onEditCancel}
									disabled={isMutating}
								>
									{i18n(I18nKey.cancel)}
								</button>
								<button
									type="button"
									class="guestbook-message__edit-save"
									onclick={() => onEditSave(message)}
									disabled={isMutating}
								>
									{#if isMutating}
										<LoaderCircle class="is-spinning" size={14} aria-hidden="true" />
									{/if}
									{isMutating ? i18n(I18nKey.saving) : i18n(I18nKey.save)}
								</button>
							</div>
						</div>
						<input
							bind:this={editImageInput}
							class="guestbook-message__edit-file"
							type="file"
							accept="image/png,image/jpeg,image/gif,image/webp"
							onchange={handleEditImageSelection}
							tabindex="-1"
							aria-hidden="true"
						/>
						{#if showEditEmojiPicker}
							<div
								bind:this={editEmojiPanel}
								id={`guestbook-edit-emoji-${message.id}`}
								class="guestbook-composer__emojis guestbook-message__edit-emojis"
								role="dialog"
								aria-label={i18n(I18nKey.gbWalineEmojiAria)}
							>
								{#if editEmojiLoading}
									<div class="guestbook-composer__emoji-state" role="status">
										<LoaderCircle class="is-spinning" size={18} aria-hidden="true" />{i18n(I18nKey.gbLoadingEmoji)}
									</div>
								{:else if editEmojiError}
									<div class="guestbook-composer__emoji-state" role="alert">
										<span>{editEmojiError}</span>
										<button type="button" onclick={() => void loadEditEmojis()}>
											{i18n(I18nKey.retry)}
										</button>
									</div>
								{:else if editActiveEmojiPack}
									<div
										class="guestbook-composer__emoji-tabs"
										role="tablist"
										aria-label={i18n(I18nKey.gbEmojiPacksAria)}
									>
										{#each editEmojiPacks as pack, index}
											<button
												type="button"
												role="tab"
												aria-selected={editActiveEmojiPackIndex === index}
												class:is-active={editActiveEmojiPackIndex === index}
												onclick={() => (editActiveEmojiPackIndex = index)}
												title={pack.name}
											>
												<img src={pack.icon} alt={pack.name} loading="lazy" />
											</button>
										{/each}
									</div>
									<div class="guestbook-composer__emoji-grid">
										{#each editActiveEmojiPack.items as emoji}
											<button
												type="button"
												onclick={() => insertEditEmoji(emoji)}
												aria-label={i18n(I18nKey.gbInsertEmojiAria).replace(
													"{key}",
													emoji.key,
												)}
												title={emoji.key}
											>
												<img src={emoji.url} alt="" loading="lazy" />
											</button>
										{/each}
									</div>
								{/if}
							</div>
						{/if}
					</div>
				{:else}
					<div class="guestbook-message__body">{@html renderedBody}</div>
				{/if}
			</div>

		</div>

		<!-- 指纹行常驻：关闭指纹后这层仍保留，行尾操作按钮悬停/点按消息时才显示 -->
		<div class="guestbook-message__meta">
			{#if showFingerprint}
				{#if message.browser}
					<span><Monitor size={14} aria-hidden="true" />{message.browser}</span>
				{/if}
				{#if message.os}
					<span><Laptop size={14} aria-hidden="true" />{message.os}</span>
				{/if}
				{#if message.addr}
					<span><MapPin size={14} aria-hidden="true" />{message.addr}</span>
				{/if}
			{/if}
			{#if message.localState === "sending"}
				<span><LoaderCircle class="is-spinning" size={14} aria-hidden="true" />{i18n(I18nKey.sending)}</span>
			{/if}
			{#if !message.localState && !isEditing}
				<div class="guestbook-message__tools" role="group" aria-label={i18n(I18nKey.gbMessageActionsAria)}>
					<button
						type="button"
						onclick={() => onReply(message)}
						aria-label={i18n(I18nKey.gbReplyAria).replace(
							"{nick}",
							message.nick,
						)}
						data-tooltip={i18n(I18nKey.gbQuoteReply)}
					>
						<Reply size={16} aria-hidden="true" />
					</button>
					<button
						type="button"
						onclick={copyMessage}
						aria-label={copied ? i18n(I18nKey.gbCopied) : i18n(I18nKey.gbCopyMessage)}
						data-tooltip={copied
							? i18n(I18nKey.gbCopied)
							: i18n(I18nKey.gbCopyMessage)}
					>
						{#if copied}
							<Check size={16} aria-hidden="true" />
						{:else}
							<Copy size={16} aria-hidden="true" />
						{/if}
					</button>
					{#if canManage}
						<button
							type="button"
							onclick={() => onEdit(message)}
							aria-label={i18n(I18nKey.gbEditMessage)}
							data-tooltip={i18n(I18nKey.gbEditMessage)}
							disabled={isMutating}
						>
							<Pencil size={16} aria-hidden="true" />
						</button>
						<button
							type="button"
							onclick={() => onDelete(message)}
							aria-label={i18n(I18nKey.gbDeleteMessage)}
							data-tooltip={i18n(I18nKey.gbDeleteMessage)}
							disabled={isMutating}
						>
							<Trash2 size={16} aria-hidden="true" />
						</button>
					{/if}
				</div>
			{/if}
		</div>

		{#if message.localState === "failed"}
			<div class="guestbook-message__failure" role="alert">
				<span>{message.failureReason}</span>
				<button type="button" onclick={() => onRetry(message)}>
					<RotateCcw size={14} aria-hidden="true" />{i18n(I18nKey.retry)}
				</button>
				<button type="button" onclick={() => onDiscard(message)}>
					<Trash2 size={14} aria-hidden="true" />{i18n(I18nKey.deleteLabel)}
				</button>
			</div>
		{/if}

		{#if actionError}
			<div class="guestbook-message__failure" role="alert">{actionError}</div>
		{/if}
	</div>
	</div>
</article>
