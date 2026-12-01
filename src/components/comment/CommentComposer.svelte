<script lang="ts">
import {
	ArrowUp,
	ChevronDown,
	Eye,
	EyeOff,
	LoaderCircle,
	LogOut,
	RotateCcw,
	UserRound,
	X,
} from "lucide-svelte";
import { tick } from "svelte";
import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import type {
	GuestbookAuthUser,
	GuestbookProfile,
} from "@/types/guestbook-chat";
import { buildMailAvatarUrl } from "@/utils/avatar-utils";
import { serializeEmoji, serializeEmojiSync } from "@/utils/comment-emoji";
import { getGuestbookTextLength } from "@/utils/guestbook-chat";
import { renderGuestbookMessage } from "@/utils/guestbook-chat-markup";
import CommentEmojiButton from "./CommentEmojiButton.svelte";
import CommentImageButton from "./CommentImageButton.svelte";

interface Props {
	profile: GuestbookProfile;
	authUser: GuestbookAuthUser | null;
	draft: string;
	/** 楼层里点「登录」时自增，收到后展开登录区并高亮身份条 */
	loginHintToken: number;
	error: string;
	isSending: boolean;
	loggingIn: boolean;
	onProfileChange: (profile: GuestbookProfile) => void;
	onDraftChange: (draft: string) => void;
	onLogin: () => void;
	onLogout: () => void;
	onSend: (content: string) => Promise<boolean>;
	onError: (message: string) => void;
}

let {
	profile,
	authUser,
	draft,
	loginHintToken,
	error,
	isSending,
	loggingIn,
	onProfileChange,
	onDraftChange,
	onLogin,
	onLogout,
	onSend,
	onError,
}: Props = $props();

const MIN_LENGTH = 2;
const MAX_LENGTH = 300;
const TEXTAREA_MAX_HEIGHT = 200;
const PROFILE_SAVE_DELAY = 400;

let textarea = $state<HTMLTextAreaElement | null>(null);
let panelBody = $state<HTMLDivElement | null>(null);
let nickInput = $state<HTMLInputElement | null>(null);

let isProfileOpen = $state(false);
let profileDraft = $state<GuestbookProfile>({ ...profile });
let profileError = $state("");
let showPreview = $state(false);
let uploading = $state(false);
let isLoginHinted = $state(false);
let profileSaveTimer: number | null = null;

const identityName = $derived(
	authUser?.display_name || profile.nick.trim() || i18n(I18nKey.gbNotLoggedIn),
);
// 身份条左侧头像：登录用账号头像，游客用邮箱推导
const identityAvatar = $derived(
	authUser?.avatar || buildMailAvatarUrl(profile.mail),
);
// 收起时提示这一条能点开做什么，展开时换成关闭动作
const identityHint = $derived(
	isProfileOpen
		? i18n(I18nKey.gbCloseGuestProfile)
		: authUser
			? i18n(I18nKey.gbLoggedIn)
			: i18n(I18nKey.gbGuestFill),
);
const charCount = $derived(getGuestbookTextLength(draft));
const isOverLimit = $derived(charCount > MAX_LENGTH);
const canSend = $derived(
	!isSending && !uploading && !isOverLimit && draft.trim().length > 0,
);
const counterLabel = $derived(
	i18n(I18nKey.gbCharCount)
		.replace("{count}", String(charCount))
		.replace("{max}", String(MAX_LENGTH)),
);
// 预览复用留言板的安全 Markdown 渲染（marked + 白名单过滤），SSR 阶段不取值
const previewHtml = $derived(
	showPreview && typeof window !== "undefined"
		? renderGuestbookMessage(serializeEmojiSync(draft.trim()))
		: "",
);

function resizeTextarea(): void {
	if (!textarea) return;
	textarea.style.height = "auto";
	textarea.style.height = `${Math.min(textarea.scrollHeight, TEXTAREA_MAX_HEIGHT)}px`;
}

function handleInput(event: Event): void {
	onDraftChange((event.currentTarget as HTMLTextAreaElement).value);
	resizeTextarea();
}

function validateProfile(next: GuestbookProfile): string {
	if (next.nick.length < MIN_LENGTH) {
		return i18n(I18nKey.gbNicknameMinLength).replace(
			"{min}",
			String(MIN_LENGTH),
		);
	}
	if (next.mail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(next.mail)) {
		return i18n(I18nKey.gbEmailInvalid);
	}
	if (next.link) {
		try {
			const website = new URL(next.link);
			if (website.protocol !== "http:" && website.protocol !== "https:") {
				return i18n(I18nKey.gbLinkProtocolInvalid);
			}
		} catch {
			return i18n(I18nKey.gbLinkInvalid);
		}
	}
	return "";
}

function flushProfile(): void {
	if (profileSaveTimer !== null) {
		window.clearTimeout(profileSaveTimer);
		profileSaveTimer = null;
	}
	const next = {
		nick: profileDraft.nick.trim(),
		mail: profileDraft.mail.trim(),
		link: profileDraft.link.trim(),
	};
	profileError = validateProfile(next);
	if (profileError) return;
	onProfileChange(next);
}

function scheduleProfileSave(): void {
	if (profileSaveTimer !== null) window.clearTimeout(profileSaveTimer);
	profileSaveTimer = window.setTimeout(() => {
		profileSaveTimer = null;
		flushProfile();
	}, PROFILE_SAVE_DELAY);
}

async function toggleProfilePanel(): Promise<void> {
	isProfileOpen = !isProfileOpen;
	if (!isProfileOpen) {
		flushProfile();
		return;
	}
	profileDraft = { ...profile };
	profileError = "";
	await tick();
	nickInput?.focus();
}

function resetProfile(): void {
	if (profileSaveTimer !== null) {
		window.clearTimeout(profileSaveTimer);
		profileSaveTimer = null;
	}
	profileDraft = { nick: "", mail: "", link: "" };
	profileError = "";
	onProfileChange({ nick: "", mail: "", link: "" });
	void tick().then(() => nickInput?.focus());
}

function insertContent(content: string): void {
	if (!textarea) {
		onDraftChange(`${draft}${content}`);
		return;
	}
	const start = textarea.selectionStart;
	const end = textarea.selectionEnd;
	const next = `${draft.slice(0, start)}${content}${draft.slice(end)}`;
	onDraftChange(next);
	void tick().then(() => {
		if (!textarea) return;
		textarea.focus();
		textarea.setSelectionRange(start + content.length, start + content.length);
		resizeTextarea();
	});
}

async function submit(): Promise<void> {
	if (!canSend) return;
	if (draft.trim().length < MIN_LENGTH) {
		onError(i18n(I18nKey.gbMsgMinLength).replace("{min}", String(MIN_LENGTH)));
		return;
	}
	if (!authUser) {
		// 面板里刚输入的资料可能还在防抖窗口内，提交前先落盘
		flushProfile();
		if (profileError) {
			onError(profileError);
			isProfileOpen = true;
			void tick().then(() => nickInput?.focus());
			return;
		}
	}
	const accepted = await onSend(await serializeEmoji(draft.trim()));
	if (accepted) {
		showPreview = false;
		isProfileOpen = false;
	}
}

function handleKeydown(event: KeyboardEvent): void {
	if (event.key !== "Enter" || (!event.metaKey && !event.ctrlKey)) return;
	event.preventDefault();
	void submit();
}

function handleWindowPointerdown(event: PointerEvent): void {
	const target = event.target;
	if (!(target instanceof Node)) return;
	if (
		isProfileOpen &&
		!panelBody?.contains(target) &&
		!(target instanceof Element && target.closest(".cm-composer__identity"))
	) {
		flushProfile();
		isProfileOpen = false;
	}
}

$effect(() => {
	draft;
	if (textarea) resizeTextarea();
});

// 父级从 localStorage 恢复资料晚于子组件挂载，收起面板时同步一次草稿
$effect(() => {
	if (!isProfileOpen) profileDraft = { ...profile };
});

// 楼层里点「登录」：展开登录区并把身份条高亮 1.8s
$effect(() => {
	const token = loginHintToken;
	if (!token) return;
	isProfileOpen = true;
	isLoginHinted = true;
	const timer = window.setTimeout(() => {
		isLoginHinted = false;
	}, 1800);
	return () => window.clearTimeout(timer);
});

$effect(() => () => {
	if (profileSaveTimer !== null) {
		window.clearTimeout(profileSaveTimer);
		profileSaveTimer = null;
	}
});
</script>

<svelte:window onpointerdown={handleWindowPointerdown} />

<div class="cm-composer">
	<div class="cm-composer__card" class:is-previewing={showPreview}>
		<textarea
			bind:this={textarea}
			class="cm-composer__input"
			value={draft}
			oninput={handleInput}
			onkeydown={handleKeydown}
			rows="3"
			placeholder={i18n(I18nKey.cmPlaceholder)}
			aria-label={i18n(I18nKey.cmPlaceholder)}
		></textarea>

		{#if showPreview}
			<div class="cm-composer__preview cm-content">
				{#if previewHtml}
					<div class="cm-composer__preview-body">{@html previewHtml}</div>
				{:else}
					<p class="cm-composer__preview-empty">{i18n(I18nKey.cmPreviewEmpty)}</p>
				{/if}
			</div>
		{/if}

		<div class="cm-composer__bar">
			<div class="cm-composer__tools">
				<CommentImageButton
					onInsert={insertContent}
					onError={onError}
					onBusyChange={(busy) => (uploading = busy)}
				/>
				<CommentEmojiButton onInsert={insertContent} />
				<button
					class="cm-composer__tool"
					class:is-active={showPreview}
					type="button"
					onclick={() => (showPreview = !showPreview)}
					aria-pressed={showPreview}
					aria-label={showPreview
						? i18n(I18nKey.cmPreviewBack)
						: i18n(I18nKey.cmPreview)}
					data-tooltip={showPreview
						? i18n(I18nKey.cmPreviewBack)
						: i18n(I18nKey.cmPreview)}
				>
					{#if showPreview}
						<EyeOff size={18} aria-hidden="true" />
					{:else}
						<Eye size={18} aria-hidden="true" />
					{/if}
				</button>
			</div>

			<div class="cm-composer__actions">
				<span class="cm-composer__count" class:is-over={isOverLimit}>
					{counterLabel}
				</span>
				<button
					class="cm-composer__send"
					type="button"
					onclick={() => void submit()}
					disabled={!canSend}
					aria-busy={isSending}
					aria-label={i18n(I18nKey.send)}
					title={i18n(I18nKey.send)}
				>
					{#if isSending}
						<LoaderCircle class="is-spinning" size={18} aria-hidden="true" />
					{:else}
						<ArrowUp size={18} aria-hidden="true" />
					{/if}
				</button>
			</div>
		</div>

	</div>

	<div class="cm-composer__stack" class:is-open={isProfileOpen}>
		<button
			class="cm-composer__identity"
			class:is-hinted={isLoginHinted}
			type="button"
			onclick={() => void toggleProfilePanel()}
			aria-expanded={isProfileOpen}
			aria-controls="cm-profile-panel"
		>
			<span class="cm-composer__identity-mark" aria-hidden="true">
				<UserRound size={14} />
				{#if identityAvatar}
					<img
						src={identityAvatar}
						alt=""
						loading="lazy"
						referrerpolicy="no-referrer"
						onerror={(event) =>
							((event.currentTarget as HTMLImageElement).style.display = "none")}
					/>
				{/if}
			</span>
			<span class="cm-composer__identity-name">{identityName}</span>
			{#if authUser?.type === "administrator"}
				<span class="cm-composer__identity-role">{i18n(I18nKey.gbAdmin)}</span>
			{/if}
			<span class="cm-composer__identity-hint">{identityHint}</span>
			<ChevronDown
				class={isProfileOpen
					? "cm-composer__identity-chevron is-open"
					: "cm-composer__identity-chevron"}
				size={15}
				aria-hidden="true"
			/>
		</button>

		<div
			bind:this={panelBody}
			id="cm-profile-panel"
			class="cm-composer__panel"
			aria-hidden={!isProfileOpen}
			inert={!isProfileOpen}
		>
			<div class="cm-composer__panel-inner">
				{#if authUser}
					<div class="cm-composer__signed">
						<span>
							{authUser.type === "administrator"
								? i18n(I18nKey.gbAdminRole)
								: i18n(I18nKey.gbLoggedIn)} · {authUser.display_name}
						</span>
						<button class="cm-composer__logout" type="button" onclick={onLogout}>
							<LogOut size={14} aria-hidden="true" />
							{i18n(I18nKey.logout)}
						</button>
					</div>
				{:else}
					<div class="cm-composer__fields">
						<label class="cm-composer__field">
							<span>{i18n(I18nKey.gbNickname)}</span>
							<input
								bind:this={nickInput}
								bind:value={profileDraft.nick}
								oninput={scheduleProfileSave}
								maxlength="30"
								autocomplete="nickname"
								placeholder={i18n(I18nKey.gbNicknamePlaceholder)}
							/>
						</label>
						<label class="cm-composer__field">
							<span>{i18n(I18nKey.gbEmail)}</span>
							<input
								bind:value={profileDraft.mail}
								oninput={scheduleProfileSave}
								maxlength="100"
								type="email"
								autocomplete="email"
								placeholder={i18n(I18nKey.gbEmailPlaceholder)}
							/>
						</label>
						<label class="cm-composer__field">
							<span>{i18n(I18nKey.gbLink)}</span>
							<input
								bind:value={profileDraft.link}
								oninput={scheduleProfileSave}
								maxlength="200"
								type="url"
								autocomplete="url"
								placeholder={i18n(I18nKey.gbOptional)}
							/>
						</label>
					</div>
					{#if profileError}
						<p class="cm-composer__panel-error" role="alert">{profileError}</p>
					{/if}
					<div class="cm-composer__panel-foot">
						<div class="cm-composer__account">
							<span class="cm-composer__divider">{i18n(I18nKey.gbAccountLogin)}</span>
						</div>
						<div class="cm-composer__panel-actions">
							<button
								class="cm-composer__reset"
								type="button"
								onclick={resetProfile}
								aria-label={i18n(I18nKey.gbResetProfile)}
								title={i18n(I18nKey.gbResetProfile)}
							>
								<RotateCcw size={14} aria-hidden="true" />
							</button>
							<button
								class="cm-composer__login"
								type="button"
								onclick={onLogin}
								disabled={loggingIn}
							>
								{loggingIn ? i18n(I18nKey.gbLoggingIn) : i18n(I18nKey.login)}
							</button>
						</div>
					</div>
				{/if}
			</div>
		</div>
	</div>

	{#if error}
		<p class="cm-composer__error" role="alert">
			<span>{error}</span>
			<button type="button" onclick={() => onError("")} aria-label={i18n(I18nKey.gbCloseTip)}>
				<X size={13} aria-hidden="true" />
			</button>
		</p>
	{/if}
</div>
