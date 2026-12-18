import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteSearchResult } from "../pwa/src/api";
import { buildCardHTML } from "../pwa/src/card-renderer";
import { sanitizeFieldHtml } from "../pwa/src/dom";
import { renderFields } from "../pwa/src/fields";
import {
	buildDueUrl,
	enrichUnavailableMessage,
	errorMessage,
	formatInterval,
	RATING_LABELS,
	stateClass,
	stateLabel,
} from "../pwa/src/helpers";
import { speak, stopSpeaking } from "../pwa/src/tts";

describe("buildDueUrl", () => {
	it("returns only the limit query when deck is null", () => {
		expect(buildDueUrl(null, 20)).toBe("?limit=20");
	});

	it("includes deck and limit when a deck is provided", () => {
		expect(buildDueUrl("Default", 20)).toBe("?deck=Default&limit=20");
	});

	it("URL-encodes special characters in the deck name", () => {
		expect(buildDueUrl("My Deck", 20)).toBe("?deck=My%20Deck&limit=20");
	});

	it("includes offset when provided", () => {
		expect(buildDueUrl("Default", 50, 10)).toBe("?deck=Default&limit=50&offset=10");
	});

	it("omits offset when not provided", () => {
		expect(buildDueUrl("Default", 50)).toBe("?deck=Default&limit=50");
	});

	it("includes offset with null deck", () => {
		expect(buildDueUrl(null, 50, 5)).toBe("?limit=50&offset=5");
	});

	it("omits offset when zero", () => {
		expect(buildDueUrl(null, 50, 0)).toBe("?limit=50");
	});
});

describe("RATING_LABELS", () => {
	it("maps each rating to its FSRS-style label", () => {
		expect(RATING_LABELS[1]).toBe("Again");
		expect(RATING_LABELS[2]).toBe("Hard");
		expect(RATING_LABELS[3]).toBe("Good");
		expect(RATING_LABELS[4]).toBe("Easy");
	});
});

describe("buildCardHTML", () => {
	it("keeps the enrich action in its own padded area above ratings", () => {
		const html = buildCardHTML().replace(/\s+/g, " ");

		expect(html).toContain('<div class="enrich-actions"> <button id="enrich-btn"');
		expect(html).toContain('</button> </div> <div id="enrich-result"></div> <div class="ratings"');
	});
});

describe("errorMessage", () => {
	it("returns the message of an Error", () => {
		expect(errorMessage(new Error("boom"))).toBe("boom");
	});

	it("stringifies non-Error values", () => {
		expect(errorMessage("oops")).toBe("oops");
		expect(errorMessage(42)).toBe("42");
	});
});

describe("enrichUnavailableMessage", () => {
	it("returns a 'not configured' message for HTTP 503", () => {
		expect(enrichUnavailableMessage(503)).toContain("not configured");
	});

	it("returns a generic message for other statuses", () => {
		const message = enrichUnavailableMessage(502);
		expect(message).not.toContain("not configured");
		expect(message.length).toBeGreaterThan(0);
	});
});

// ---------------------------------------------------------------------------
// registerShortcuts — keyboard module tests
// Uses a mocked document to simulate keydown events in the Workers test env.
// ---------------------------------------------------------------------------

describe("formatInterval", () => {
	it("returns 'now' for past due times", () => {
		expect(formatInterval(Date.now() - 1000)).toBe("now");
	});
	it("returns minutes for < 1 hour", () => {
		const result = formatInterval(Date.now() + 180_000); // 3 min
		expect(result).toBe("3m");
	});
	it("returns hours for < 1 day", () => {
		const result = formatInterval(Date.now() + 7_200_000); // 2 hours
		expect(result).toBe("2h");
	});
	it("returns days for < 30 days", () => {
		const result = formatInterval(Date.now() + 259_200_000); // 3 days
		expect(result).toBe("3d");
	});
	it("returns months for >= 30 days", () => {
		const result = formatInterval(Date.now() + 2_592_000_000); // ~30 days
		expect(result).toBe("1.0mo");
	});
});

describe("registerShortcuts", () => {
	type Listener = (event: { key: string; target: unknown; preventDefault: () => void }) => void;

	let listeners: Listener[];
	let mockDocument: {
		addEventListener: ReturnType<typeof vi.fn>;
		removeEventListener: ReturnType<typeof vi.fn>;
		querySelector: ReturnType<typeof vi.fn>;
	};

	beforeEach(() => {
		listeners = [];
		mockDocument = {
			addEventListener: vi.fn((_type: string, listener: Listener) => {
				listeners.push(listener);
			}),
			removeEventListener: vi.fn((_type: string, listener: Listener) => {
				listeners = listeners.filter((l) => l !== listener);
			}),
			querySelector: vi.fn(() => null),
		};
		vi.stubGlobal("document", mockDocument);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	function fireKeydown(key: string, target?: unknown) {
		const event = {
			key,
			target: target ?? { tagName: "DIV", isContentEditable: false },
			preventDefault: vi.fn(),
		};
		for (const listener of [...listeners]) {
			listener(event);
		}
		return event;
	}

	it("returns a cleanup function", async () => {
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const cleanup = registerShortcuts([]);
		expect(typeof cleanup).toBe("function");
	});

	it("calls the matching handler on keydown", async () => {
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const handler = vi.fn();
		registerShortcuts([{ key: " ", handler }]);

		fireKeydown(" ");
		expect(handler).toHaveBeenCalledOnce();
	});

	it("does not call handler for non-matching keys", async () => {
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const handler = vi.fn();
		registerShortcuts([{ key: " ", handler }]);

		fireKeydown("a");
		expect(handler).not.toHaveBeenCalled();
	});

	it("after cleanup, keydown no longer triggers handler", async () => {
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const handler = vi.fn();
		const cleanup = registerShortcuts([{ key: " ", handler }]);

		cleanup();
		fireKeydown(" ");
		expect(handler).not.toHaveBeenCalled();
		expect(mockDocument.removeEventListener).toHaveBeenCalledOnce();
	});

	it("ignores events from <input> targets", async () => {
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const handler = vi.fn();
		registerShortcuts([{ key: " ", handler }]);

		fireKeydown(" ", { tagName: "INPUT", isContentEditable: false });
		expect(handler).not.toHaveBeenCalled();
	});

	it("ignores events from <textarea> targets", async () => {
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const handler = vi.fn();
		registerShortcuts([{ key: "1", handler }]);

		fireKeydown("1", { tagName: "TEXTAREA", isContentEditable: false });
		expect(handler).not.toHaveBeenCalled();
	});

	it("ignores events from contenteditable targets", async () => {
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const handler = vi.fn();
		registerShortcuts([{ key: " ", handler }]);

		fireKeydown(" ", { tagName: "DIV", isContentEditable: true });
		expect(handler).not.toHaveBeenCalled();
	});

	it("ignores events from buttons and selects so normal controls keep their behavior", async () => {
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const handler = vi.fn();
		registerShortcuts([{ key: "Enter", handler }]);

		fireKeydown("Enter", { tagName: "BUTTON", isContentEditable: false });
		fireKeydown("Enter", { tagName: "SELECT", isContentEditable: false });
		expect(handler).not.toHaveBeenCalled();
	});

	it("pauses shortcuts while a modal dialog is open", async () => {
		mockDocument.querySelector.mockReturnValue({});
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const handler = vi.fn();
		registerShortcuts([{ key: "1", handler }]);

		fireKeydown("1");
		expect(handler).not.toHaveBeenCalled();
	});

	it("ignores shortcuts with Ctrl/Alt/Meta modifiers", async () => {
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const handler = vi.fn();
		registerShortcuts([{ key: "1", handler }]);
		const event = {
			key: "1",
			target: { tagName: "DIV", isContentEditable: false },
			ctrlKey: true,
			preventDefault: vi.fn(),
		};
		for (const listener of [...listeners]) listener(event);
		expect(handler).not.toHaveBeenCalled();
	});

	it("supports multiple independent bindings", async () => {
		const { registerShortcuts } = await import("../pwa/src/keyboard");
		const handlerA = vi.fn();
		const handlerB = vi.fn();
		registerShortcuts([
			{ key: "1", handler: handlerA },
			{ key: "2", handler: handlerB },
		]);

		fireKeydown("1");
		expect(handlerA).toHaveBeenCalledOnce();
		expect(handlerB).not.toHaveBeenCalled();

		fireKeydown("2");
		expect(handlerA).toHaveBeenCalledOnce();
		expect(handlerB).toHaveBeenCalledOnce();
	});
});

describe("TTS module", () => {
	it("speak does not throw when speechSynthesis is unavailable", () => {
		expect(() => speak("hello")).not.toThrow();
	});

	it("stopSpeaking does not throw when speechSynthesis is unavailable", () => {
		expect(() => stopSpeaking()).not.toThrow();
	});
});

describe("stateLabel", () => {
	it("returns 'New' for state 0", () => {
		expect(stateLabel(0)).toBe("New");
	});
	it("returns 'Learning' for state 1", () => {
		expect(stateLabel(1)).toBe("Learning");
	});
	it("returns 'Review' for state 2", () => {
		expect(stateLabel(2)).toBe("Review");
	});
	it("returns 'Relearning' for state 3", () => {
		expect(stateLabel(3)).toBe("Relearning");
	});
	it("returns 'Unknown' for unrecognized state", () => {
		expect(stateLabel(99)).toBe("Unknown");
	});
});

describe("stateClass", () => {
	it("returns 'state-new' for state 0", () => {
		expect(stateClass(0)).toBe("state-new");
	});
	it("returns 'state-learning' for state 1", () => {
		expect(stateClass(1)).toBe("state-learning");
	});
	it("returns 'state-review' for state 2", () => {
		expect(stateClass(2)).toBe("state-review");
	});
	it("returns 'state-relearning' for state 3", () => {
		expect(stateClass(3)).toBe("state-relearning");
	});
	it("returns 'state-unknown' for unrecognized state", () => {
		expect(stateClass(99)).toBe("state-unknown");
	});
});

describe("renderFields", () => {
	it("renders Basic model (Front/Back) correctly", () => {
		const html = renderFields({ Front: "dog", Back: "犬" }, "Front");
		expect(html).toContain("Back");
		expect(html).toContain("犬");
		expect(html).not.toContain("dog");
	});

	it("renders multi-field model (Word/Definition/Example) correctly", () => {
		const html = renderFields({ Word: "aberration", Definition: "偏离", Example: "例句" }, "Word");
		expect(html).toContain("Definition");
		expect(html).toContain("偏离");
		expect(html).toContain("Example");
		expect(html).toContain("例句");
		expect(html).not.toContain("aberration");
	});

	it("renders HTML in field values (card content from Yomitan contains HTML)", () => {
		const html = renderFields({ Front: "hello", Back: "line1<br>line2" }, "Front");
		expect(html).toContain("<br>");
	});
});

describe("sanitizeFieldHtml", () => {
	it("keeps benign markup used by Yomitan fields", () => {
		const html = `line1<br><i>italic</i> <span style="color:#888">tag</span>`;
		expect(sanitizeFieldHtml(html)).toBe(html);
	});

	it("returns plain text unchanged", () => {
		expect(sanitizeFieldHtml("just words & symbols < 3")).toBe("just words & symbols < 3");
	});

	it("removes script elements including their content", () => {
		expect(sanitizeFieldHtml("a<script>alert(1)</script>b")).toBe("ab");
	});

	it("removes unclosed script tags", () => {
		expect(sanitizeFieldHtml("a<script src=evil>b")).toBe("ab");
	});

	it("removes iframe/object/embed elements", () => {
		expect(sanitizeFieldHtml('<iframe src="https://evil"></iframe>ok')).toBe("ok");
		expect(sanitizeFieldHtml('<object data="x"></object>ok')).toBe("ok");
		expect(sanitizeFieldHtml("<embed src=x>ok")).toBe("ok");
	});

	it("strips inline event handler attributes", () => {
		const out = sanitizeFieldHtml('<img src="x.png" onerror="alert(1)">');
		expect(out).toBe('<img src="/media/x.png">');
		expect(sanitizeFieldHtml("<div onclick='x()'>t</div>")).toBe("<div>t</div>");
	});

	it("rewrites Yomitan dictionary media filenames to /media URLs", () => {
		const html =
			'<a href="yomitan_dictionary_media_abc123.webp"><img src="yomitan_dictionary_media_abc123.webp"></a>';
		expect(sanitizeFieldHtml(html)).toBe(
			'<a href="/media/yomitan_dictionary_media_abc123.webp"><img src="/media/yomitan_dictionary_media_abc123.webp"></a>',
		);
	});

	it("preserves embedded Yomitan dictionary style blocks", () => {
		const html =
			'<div class="yomitan-glossary"><style>.yomitan-glossary [data-sc-part="card"]{display:flex}</style><div data-sc-part="card">释义</div></div>';
		const out = sanitizeFieldHtml(html);
		expect(out).toContain("</style>");
		expect(out).toContain('.yomitan-glossary [data-sc-part="card"]{display:flex}');
		expect(out).toContain('data-sc-part="card"');
	});

	it("leaves external, data, absolute, and path-like URLs untouched", () => {
		const html =
			'<img src="https://example.com/a.webp"><img src="data:image/webp;base64,AA=="><img src="/media/a.webp"><a href="https://example.com/x.png">x</a><img src="nested/a.png">';
		expect(sanitizeFieldHtml(html)).toBe(html);
	});

	it("strips javascript: URLs", () => {
		expect(sanitizeFieldHtml('<a href="javascript:alert(1)">t</a>')).toBe("<a>t</a>");
		expect(sanitizeFieldHtml("<a href=javascript:alert(1)>t</a>")).toBe("<a>t</a>");
	});

	it("strips data:text/html URLs but keeps other data URLs", () => {
		expect(sanitizeFieldHtml('<a href="data:text/html;base64,x">t</a>')).toBe("<a>t</a>");
		expect(sanitizeFieldHtml('<audio src="data:audio/mp3;base64,x"></audio>')).toContain(
			"data:audio/mp3",
		);
	});
});

describe("NoteSearchResult interface", () => {
	it("includes known field", () => {
		// Type-level test: this will fail to compile if 'known' is not in the interface
		const result: NoteSearchResult = {
			noteId: "test-123",
			fields: { Front: "hello", Back: "world" },
			deckName: "Default",
			tags: ["tag1"],
			known: true,
		};
		expect(result.known).toBe(true);
	});

	it("known can be false", () => {
		const result: NoteSearchResult = {
			noteId: "test-456",
			fields: { Front: "bye", Back: "world" },
			deckName: "Default",
			tags: [],
			known: false,
		};
		expect(result.known).toBe(false);
	});
});
