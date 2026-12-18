import { blobToBytes } from "../../media/media";
import type { DbClient } from "../client";

export interface MediaRecord {
	filename: string;
	contentType: string;
	size: number;
	data: Uint8Array;
}

interface MediaDbRow {
	filename: string;
	content_type: string;
	size: number;
	data: unknown;
}

/** Insert or replace a user's media file (Yomitan uses content-hashed names). */
export async function upsertMediaFile(
	db: DbClient,
	userId: string,
	input: { filename: string; contentType: string; data: Uint8Array },
): Promise<void> {
	const now = Date.now();
	await db.exec(
		"INSERT INTO media (id, user_id, filename, content_type, size, data, created_at, updated_at) " +
			"VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
			"ON CONFLICT(user_id, filename) DO UPDATE SET " +
			"content_type = excluded.content_type, size = excluded.size, " +
			"data = excluded.data, updated_at = excluded.updated_at",
		crypto.randomUUID(),
		userId,
		input.filename,
		input.contentType,
		input.data.byteLength,
		input.data,
		now,
		now,
	);
}

/**
 * Fetch a media file by filename. Media filenames are content-hashed by
 * Yomitan, so looking up by filename alone is safe for the public `/media`
 * route (and remains stable across a future multi-user setup for identical
 * bytes).
 */
export async function getMediaFileByFilename(
	db: DbClient,
	filename: string,
): Promise<MediaRecord | null> {
	const row = await db.queryFirst<MediaDbRow>(
		"SELECT filename, content_type, size, data FROM media WHERE filename = ? ORDER BY created_at ASC LIMIT 1",
		filename,
	);
	if (!row) return null;
	return {
		filename: row.filename,
		contentType: row.content_type,
		size: row.size,
		data: blobToBytes(row.data),
	};
}

/**
 * Return media rows referenced by any of the supplied field HTML strings.
 * Used by APKG export so note fields referencing local media filenames keep
 * working after import into Anki.
 */
export async function getReferencedMediaFiles(
	db: DbClient,
	userId: string,
	fieldHtml: string[],
): Promise<MediaRecord[]> {
	if (fieldHtml.length === 0) return [];
	const combined = fieldHtml.join("\n");
	const names = await db.query<{ filename: string }>(
		"SELECT filename FROM media WHERE user_id = ? ORDER BY filename ASC",
		userId,
	);
	const referenced = names.map((row) => row.filename).filter((name) => combined.includes(name));
	if (referenced.length === 0) return [];

	const results: MediaRecord[] = [];
	const chunkSize = 50;
	for (let i = 0; i < referenced.length; i += chunkSize) {
		const chunk = referenced.slice(i, i + chunkSize);
		const placeholders = chunk.map(() => "?").join(", ");
		const rows = await db.query<MediaDbRow>(
			"SELECT filename, content_type, size, data FROM media " +
				`WHERE user_id = ? AND filename IN (${placeholders}) ORDER BY filename ASC`,
			userId,
			...chunk,
		);
		for (const row of rows) {
			results.push({
				filename: row.filename,
				contentType: row.content_type,
				size: row.size,
				data: blobToBytes(row.data),
			});
		}
	}
	return results;
}
