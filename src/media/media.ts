/**
 * Shared helpers for Yomitan/Anki media files.
 *
 * Yomitan calls AnkiConnect `storeMediaFile` with a generated filename such as
 * `yomitan_dictionary_media_<sha1>.webp` and base64-encoded bytes before it
 * calls `addNote`. The note field HTML then references that filename directly
 * (`<img src="yomitan_dictionary_media_...webp">`).
 */

// Leave headroom under D1's per-row limit for the remaining columns.
export const MAX_MEDIA_BYTES = 900_000;

const FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const EXTENSION_CONTENT_TYPES: Record<string, string> = {
	webp: "image/webp",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	svg: "image/svg+xml",
	avif: "image/avif",
	bmp: "image/bmp",
	ico: "image/x-icon",
	mp3: "audio/mpeg",
	ogg: "audio/ogg",
	wav: "audio/wav",
	m4a: "audio/mp4",
	opus: "audio/ogg",
	flac: "audio/flac",
};

export function isValidMediaFilename(filename: string): boolean {
	return (
		filename.length > 0 &&
		filename.length <= 255 &&
		!filename.includes("..") &&
		FILENAME_RE.test(filename)
	);
}

/** Normalize and validate a media filename from an AnkiConnect request. */
export function normalizeMediaFilename(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const filename = raw.trim();
	return isValidMediaFilename(filename) ? filename : null;
}

/**
 * Decode base64 data accepted by AnkiConnect's `storeMediaFile` action.
 * Yomitan sends plain base64, but data URLs are accepted defensively.
 */
export function decodeBase64MediaData(raw: unknown): Uint8Array {
	if (typeof raw !== "string") {
		throw new Error("data must be a base64 string");
	}
	let data = raw.trim();
	if (data.length === 0) {
		throw new Error("empty media data");
	}
	if (data.startsWith("data:")) {
		const comma = data.indexOf(",");
		if (comma < 0) throw new Error("invalid data URL");
		if (!/;base64/i.test(data.slice(0, comma))) {
			throw new Error("only base64 data URLs are supported");
		}
		data = data.slice(comma + 1);
	}
	data = data.replace(/\s+/g, "");
	if (data.length === 0 || data.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
		throw new Error("invalid base64 data");
	}
	let binary: string;
	try {
		binary = atob(data);
	} catch {
		throw new Error("invalid base64 data");
	}
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

function hasAscii(bytes: Uint8Array, offset: number, text: string): boolean {
	if (bytes.length < offset + text.length) return false;
	for (let i = 0; i < text.length; i++) {
		if (bytes[offset + i] !== text.charCodeAt(i)) return false;
	}
	return true;
}

function startsWithBytes(bytes: Uint8Array, signature: number[]): boolean {
	if (bytes.length < signature.length) return false;
	for (let i = 0; i < signature.length; i++) {
		if (bytes[i] !== signature[i]) return false;
	}
	return true;
}

/** Detect the content type from magic bytes, falling back to the file extension. */
export function detectMediaContentType(bytes: Uint8Array, filename: string): string {
	if (hasAscii(bytes, 0, "RIFF") && hasAscii(bytes, 8, "WEBP")) return "image/webp";
	if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
	if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
	if (hasAscii(bytes, 0, "GIF87a") || hasAscii(bytes, 0, "GIF89a")) return "image/gif";
	if (hasAscii(bytes, 0, "BM")) return "image/bmp";
	if (startsWithBytes(bytes, [0x00, 0x00, 0x01, 0x00])) return "image/x-icon";
	if (hasAscii(bytes, 4, "ftypavif") || hasAscii(bytes, 4, "ftypavis")) return "image/avif";
	if (hasAscii(bytes, 0, "OggS")) return "audio/ogg";
	if (hasAscii(bytes, 0, "RIFF") && hasAscii(bytes, 8, "WAVE")) return "audio/wav";
	if (hasAscii(bytes, 0, "fLaC")) return "audio/flac";
	if (
		hasAscii(bytes, 0, "ID3") ||
		(bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
	) {
		return "audio/mpeg";
	}
	const head = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart();
	if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) {
		return "image/svg+xml";
	}

	const extension = filename.includes(".")
		? filename.slice(filename.lastIndexOf(".") + 1).toLowerCase()
		: "";
	return EXTENSION_CONTENT_TYPES[extension] ?? "application/octet-stream";
}

/** Convert D1 blobs (which may surface as Uint8Array, ArrayBuffer, or number[]). */
export function blobToBytes(value: unknown): Uint8Array {
	if (value instanceof Uint8Array) return value;
	if (value instanceof ArrayBuffer) return new Uint8Array(value);
	if (ArrayBuffer.isView(value)) {
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	}
	if (Array.isArray(value)) return Uint8Array.from(value as number[]);
	throw new Error("unsupported media blob value");
}
