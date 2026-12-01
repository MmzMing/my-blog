<script lang="ts">
import { ImagePlus, LoaderCircle } from "lucide-svelte";
import { commentConfig } from "@/config";
import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import {
	uploadGuestbookImage,
	WALINE_INLINE_IMAGE_SIZE_LIMIT,
} from "@/utils/guestbook-chat";

interface Props {
	onInsert: (markdown: string) => void;
	onError: (message: string) => void;
	/** 上传期间让父级把发送键禁掉 */
	onBusyChange?: (busy: boolean) => void;
	disabled?: boolean;
}

let { onInsert, onError, onBusyChange, disabled = false }: Props = $props();

const MAX_REMOTE_IMAGE_SIZE = 5 * 1024 * 1024;
const imageUploadURL = commentConfig.waline?.imageUploadURL ?? "";
const maxImageSize = imageUploadURL
	? MAX_REMOTE_IMAGE_SIZE
	: WALINE_INLINE_IMAGE_SIZE_LIMIT;
const supportedImageTypes = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
]);

let input = $state<HTMLInputElement | null>(null);
let uploading = $state(false);

async function handleSelection(event: Event): Promise<void> {
	const target = event.currentTarget as HTMLInputElement;
	const file = target.files?.[0];
	target.value = "";
	if (!file) return;
	if (!supportedImageTypes.has(file.type)) {
		onError(i18n(I18nKey.gbImageTypeUnsupported));
		return;
	}
	if (file.size > maxImageSize) {
		onError(
			i18n(
				imageUploadURL
					? I18nKey.gbImageTooLarge
					: I18nKey.gbImageTooLargeInline,
			),
		);
		return;
	}

	uploading = true;
	onBusyChange?.(true);
	onError("");
	try {
		const url = await uploadGuestbookImage(file, imageUploadURL);
		const name = file.name
			.replace(/\.[^.]+$/u, "")
			.replace(/[[\]]/gu, "")
			.trim();
		onInsert(`\n\n![${name || i18n(I18nKey.image)}](${url})`);
	} catch (caught) {
		onError(
			caught instanceof Error
				? caught.message
				: i18n(I18nKey.gbImageUploadFailed),
		);
	} finally {
		uploading = false;
		onBusyChange?.(false);
	}
}
</script>

<button
	class="cm-composer__tool"
	type="button"
	onclick={() => input?.click()}
	aria-label={i18n(I18nKey.gbUploadImageAria)}
	data-tooltip={i18n(I18nKey.image)}
	disabled={disabled || uploading}
>
	{#if uploading}
		<LoaderCircle class="is-spinning" size={18} aria-hidden="true" />
	{:else}
		<ImagePlus size={18} aria-hidden="true" />
	{/if}
</button>

<input
	bind:this={input}
	class="cm-composer__file"
	type="file"
	accept="image/png,image/jpeg,image/gif,image/webp"
	onchange={handleSelection}
	tabindex="-1"
	aria-hidden="true"
/>
