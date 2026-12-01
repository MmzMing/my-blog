<script lang="ts">
import { LoaderCircle, Smile } from "lucide-svelte";
import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import type {
	GuestbookEmojiItem,
	GuestbookEmojiPack,
} from "@/types/guestbook-chat";
import { loadCommentEmojiPacks } from "@/utils/comment-emoji";

interface Props {
	onInsert: (shortcode: string) => void;
	disabled?: boolean;
}

let { onInsert, disabled = false }: Props = $props();

let open = $state(false);
let packs = $state<GuestbookEmojiPack[]>([]);
let activeIndex = $state(0);
let loading = $state(false);
let error = $state("");
let root = $state<HTMLDivElement | null>(null);

const activePack = $derived(packs[activeIndex] ?? null);

async function load(): Promise<void> {
	loading = true;
	error = "";
	try {
		packs = await loadCommentEmojiPacks();
		activeIndex = 0;
	} catch (caught) {
		error =
			caught instanceof Error
				? caught.message
				: i18n(I18nKey.gbEmojiLoadFailed);
	} finally {
		loading = false;
	}
}

async function toggle(): Promise<void> {
	open = !open;
	if (open && packs.length === 0) await load();
}

function pick(item: GuestbookEmojiItem): void {
	onInsert(`:${item.key}:`);
	open = false;
}

// 点面板以外的地方收起，兼容主输入框与楼层内回复框
function handlePointerDown(event: PointerEvent): void {
	if (!open) return;
	if (root?.contains(event.target as Node)) return;
	open = false;
}
</script>

<svelte:window onpointerdown={handlePointerDown} />

<div class="cm-emoji" bind:this={root}>
	<button
		class="cm-composer__tool"
		class:is-active={open}
		type="button"
		onclick={() => void toggle()}
		aria-label={i18n(I18nKey.gbEmojiAria)}
		aria-expanded={open}
		data-tooltip={i18n(I18nKey.emoji)}
		{disabled}
	>
		<Smile size={18} aria-hidden="true" />
	</button>

	{#if open}
		<div
			class="cm-composer__emojis"
			role="dialog"
			aria-label={i18n(I18nKey.gbWalineEmojiAria)}
		>
			{#if loading}
				<div class="cm-composer__emoji-state" role="status">
					<LoaderCircle class="is-spinning" size={16} aria-hidden="true" />
					{i18n(I18nKey.gbLoadingEmoji)}
				</div>
			{:else if error}
				<div class="cm-composer__emoji-state" role="alert">
					<span>{error}</span>
					<button type="button" onclick={() => void load()}>
						{i18n(I18nKey.retry)}
					</button>
				</div>
			{:else if activePack}
				<div class="cm-composer__emoji-tabs" role="tablist">
					{#each packs as pack, index (pack.name)}
						<button
							type="button"
							role="tab"
							aria-selected={activeIndex === index}
							class:is-active={activeIndex === index}
							onclick={() => (activeIndex = index)}
							title={pack.name}
						>
							<img src={pack.icon} alt={pack.name} loading="lazy" />
						</button>
					{/each}
				</div>
				<div class="cm-composer__emoji-grid">
					{#each activePack.items as emoji (emoji.key)}
						<button
							type="button"
							onclick={() => pick(emoji)}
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

<style>
	.cm-emoji {
		display: contents;
	}
</style>
