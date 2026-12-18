import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { createAnkiconnectApp } from "../src/ankiconnect/router";
import { type AuthUser, apiKeyAuth } from "../src/auth/apiKey";
import { createDbClient } from "../src/db/client";
import type { Env } from "../src/env";
import { createMediaApp } from "../src/media/router";

// 1x1 transparent PNG.
const PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function base64Bytes(data: string): Uint8Array {
	const binary = atob(data);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

// 12-byte RIFF/WEBP header + arbitrary payload, enough for magic detection.
function webpBase64(payload: number[]): string {
	const bytes = new Uint8Array([
		0x52,
		0x49,
		0x46,
		0x46,
		0,
		0,
		0,
		0,
		0x57,
		0x45,
		0x42,
		0x50,
		...payload,
	]);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function ankiApp() {
	const app = new Hono<{ Bindings: Env; Variables: { user: AuthUser } }>();
	app.use("*", apiKeyAuth());
	app.route("/", createAnkiconnectApp({ db: createDbClient(env.DB) }));
	return app;
}

function mediaApp() {
	const app = new Hono<{ Bindings: Env }>();
	app.route("/media", createMediaApp({ db: createDbClient(env.DB) }));
	return app;
}

async function post(action: string, params: unknown = {}) {
	return ankiApp().fetch(
		new Request("http://localhost/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ action, version: 6, params }),
		}),
		env,
	);
}

async function fetchMedia(filename: string) {
	return mediaApp().fetch(new Request(`http://localhost/media/${filename}`), env);
}

beforeEach(async () => {
	await env.DB.prepare("DELETE FROM media").run();
	await env.DB.prepare("DELETE FROM cards").run();
	await env.DB.prepare("DELETE FROM notes").run();
});

describe("storeMediaFile", () => {
	it("stores base64 dictionary media and serves it from /media/:filename", async () => {
		const filename = "yomitan_dictionary_media_test.png";
		const res = await post("storeMediaFile", { filename, data: PNG_BASE64 });
		expect(await res.json()).toEqual({ result: filename, error: null });

		const mediaRes = await fetchMedia(filename);
		expect(mediaRes.status).toBe(200);
		expect(mediaRes.headers.get("content-type")).toBe("image/png");
		expect(mediaRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
		expect(mediaRes.headers.get("x-content-type-options")).toBe("nosniff");
		const bytes = new Uint8Array(await mediaRes.arrayBuffer());
		expect(Array.from(bytes)).toEqual(Array.from(base64Bytes(PNG_BASE64)));
	});

	it("detects content type from magic bytes and overwrites an existing filename", async () => {
		const filename = "yomitan_dictionary_media_same.webp";
		await post("storeMediaFile", { filename, data: PNG_BASE64 });

		const second = webpBase64([1, 2, 3]);
		const res = await post("storeMediaFile", { filename, data: second });
		expect(await res.json()).toEqual({ result: filename, error: null });

		const mediaRes = await fetchMedia(filename);
		expect(mediaRes.headers.get("content-type")).toBe("image/webp");
		expect(Array.from(new Uint8Array(await mediaRes.arrayBuffer()))).toEqual(
			Array.from(base64Bytes(second)),
		);
	});

	it("accepts data URL input for compatibility", async () => {
		const filename = "yomitan_dictionary_media_dataurl.png";
		const res = await post("storeMediaFile", {
			filename,
			data: `data:image/png;base64,${PNG_BASE64}`,
		});
		expect(await res.json()).toEqual({ result: filename, error: null });
		expect((await fetchMedia(filename)).status).toBe(200);
	});

	it("rejects invalid filenames and base64 data", async () => {
		const badName = await post("storeMediaFile", {
			filename: "../evil.png",
			data: PNG_BASE64,
		});
		expect(await badName.json()).toEqual({ result: null, error: "invalid filename" });

		const badData = await post("storeMediaFile", {
			filename: "yomitan_dictionary_media_bad.png",
			data: "not base64!!!",
		});
		const body = (await badData.json()) as { result: null; error: string };
		expect(body.result).toBeNull();
		expect(body.error).toContain("base64");
	});

	it("supports the full Yomitan image flow: storeMediaFile then addNote with img field", async () => {
		const filename = "yomitan_dictionary_media_library.webp";
		await post("storeMediaFile", { filename, data: webpBase64([9, 8, 7]) });

		const add = await post("addNote", {
			note: {
				deckName: "Default",
				modelName: "Basic",
				fields: {
					Front: "library",
					Back: `<div class="yomitan-glossary"><img src="${filename}"></div>`,
				},
			},
		});
		const addBody = (await add.json()) as { result: number; error: string | null };
		expect(addBody.error).toBeNull();

		const info = await post("notesInfo", { notes: [addBody.result] });
		const infoBody = (await info.json()) as {
			result: Array<{ fields: Record<string, { value: string }> }>;
		};
		expect(infoBody.result[0].fields.Back.value).toContain(`src="${filename}"`);
		expect((await fetchMedia(filename)).status).toBe(200);
	});

	it("returns 404 for unknown or invalid media filenames", async () => {
		expect((await fetchMedia("unknown.webp")).status).toBe(404);
		const bad = await mediaApp().fetch(new Request("http://localhost/media/not%2Fa-file.png"), env);
		expect(bad.status).toBe(404);
	});
});
