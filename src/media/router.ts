import { Hono } from "hono";
import type { DbClient } from "../db/client";
import { getMediaFileByFilename } from "../db/repos/media";
import type { Env } from "../env";
import { isValidMediaFilename } from "./media";

export interface MediaDeps {
	db: DbClient;
}

/**
 * Serve Yomitan/Anki media files by filename.
 *
 * This route is intentionally mounted outside `/api/*`: `<img src="/media/...">`
 * tags rendered from note fields cannot attach the Bearer API key. Yomitan's
 * dictionary media filenames are content hashes, responses are immutable, and
 * non-image types are served with `nosniff` + a sandbox CSP.
 */
export function createMediaApp(deps: MediaDeps): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();

	app.on(["GET", "HEAD"], "/:filename", async (c) => {
		const filename = c.req.param("filename");
		if (!isValidMediaFilename(filename)) {
			return c.text("not found", 404);
		}

		const media = await getMediaFileByFilename(deps.db, filename);
		if (!media) {
			return c.text("not found", 404);
		}

		const etag = `"${media.filename}-${media.size}"`;
		const headers: Record<string, string> = {
			"Content-Type": media.contentType,
			"Content-Length": String(media.size),
			"Cache-Control": "public, max-age=31536000, immutable",
			ETag: etag,
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
			"Content-Disposition": `inline; filename="${filename}"`,
		};
		if (c.req.header("if-none-match") === etag) {
			return c.body(null, 304, headers);
		}
		if (c.req.method === "HEAD") {
			return c.body(null, 200, headers);
		}

		const copy = new Uint8Array(media.data.byteLength);
		copy.set(media.data);
		return c.body(copy.buffer, 200, headers);
	});

	return app;
}
