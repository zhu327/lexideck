import { upsertMediaFile } from "../../db/repos/media";
import {
	decodeBase64MediaData,
	detectMediaContentType,
	MAX_MEDIA_BYTES,
	normalizeMediaFilename,
} from "../../media/media";
import type { ActionCtx, ActionResult } from "../router";

// storeMediaFile: AnkiConnect media upload action. Yomitan calls this before
// addNote for dictionary images (and audio/screenshots when configured), then
// references the returned filename from note fields. The result must be the
// stored filename string (or null on failure).
export async function storeMediaFileAction(ctx: ActionCtx): Promise<ActionResult> {
	const filename = normalizeMediaFilename(ctx.params.filename);
	if (!filename) {
		return { result: null, error: "invalid filename" };
	}

	let data: Uint8Array;
	try {
		data = decodeBase64MediaData(ctx.params.data);
	} catch (error) {
		return {
			result: null,
			error: error instanceof Error ? error.message : "invalid media data",
		};
	}
	if (data.byteLength > MAX_MEDIA_BYTES) {
		return { result: null, error: "media file too large" };
	}

	const contentType = detectMediaContentType(data, filename);
	await upsertMediaFile(ctx.db, ctx.userId, { filename, contentType, data });
	return { result: filename, error: null };
}
