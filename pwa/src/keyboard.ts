export type KeyBinding = { key: string; handler: () => void };

/**
 * Register keyboard shortcuts. Returns a cleanup function that removes all
 * listeners. Events from <input>, <textarea>, and contenteditable targets
 * are ignored so shortcuts don't interfere with text entry.
 */
type DocLike = {
	addEventListener(type: string, listener: (e: unknown) => void): void;
	removeEventListener(type: string, listener: (e: unknown) => void): void;
};

export function registerShortcuts(bindings: KeyBinding[]): () => void {
	const doc = (
		globalThis as unknown as { document: DocLike & { querySelector?: (s: string) => unknown } }
	).document;

	function onKeydown(event: unknown) {
		const ev = event as {
			key?: string;
			target?: unknown;
			metaKey?: boolean;
			ctrlKey?: boolean;
			altKey?: boolean;
			preventDefault(): void;
		};
		if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

		const target = ev.target as {
			tagName?: string;
			isContentEditable?: boolean;
			closest?: (selector: string) => unknown;
		} | null;
		if (target) {
			const tag = target.tagName;
			const interactiveTag =
				tag === "INPUT" ||
				tag === "TEXTAREA" ||
				tag === "SELECT" ||
				tag === "BUTTON" ||
				tag === "A" ||
				tag === "OPTION";
			if (interactiveTag || target.isContentEditable) return;
			if (
				typeof target.closest === "function" &&
				target.closest(
					"button, a, input, textarea, select, [contenteditable='true'], [role='dialog']",
				)
			) {
				return;
			}
		}

		// Pause review shortcuts entirely while a modal/dialog is open.
		if (
			typeof doc.querySelector === "function" &&
			doc.querySelector('.edit-modal, .confirm-modal, [role="dialog"][aria-modal="true"]')
		) {
			return;
		}

		for (const binding of bindings) {
			if (ev.key === binding.key) {
				ev.preventDefault();
				binding.handler();
				return;
			}
		}
	}

	doc.addEventListener("keydown", onKeydown);
	return () => {
		doc.removeEventListener("keydown", onKeydown);
	};
}
