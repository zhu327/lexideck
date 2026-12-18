import { type Enrichment, fetchDue, type ReviewCardView } from "./api";
import { errorMessage } from "./helpers";
import {
	appendReviewQueueCards,
	getPendingOps,
	getReviewQueue,
	saveReviewQueue,
	scopeForDeck,
	todayServiceDate,
} from "./offline-review";

const BATCH_LIMIT = 50;
const API_MAX_LIMIT = 200;

export type ReviewBatchErrorKind = "offline" | "network" | "server";

/** A failure loading another batch — distinct from "no more cards". */
export class ReviewBatchError extends Error {
	readonly kind: ReviewBatchErrorKind;
	constructor(kind: ReviewBatchErrorKind, message: string) {
		super(message);
		this.name = "ReviewBatchError";
		this.kind = kind;
	}
}

export interface ReviewSession {
	cards: ReviewCardView[];
	/** Expected due count at the start of this session (for progress display). */
	total: number;
	/** Cards whose ratings were accepted (online or queued for sync). */
	reviewedCount: number;
	/** Every card loaded into this session, so changed server offsets never repeat one. */
	seenCardIds: Set<string>;
	cleanupKeys: (() => void) | null;
	deck: string | null;
	scope: string;
	offlineCached: boolean;
	/** Per-note enrichment cache for this session; null = fetched and absent. */
	enrichmentCache: Map<string, Enrichment | null>;
	/** Invoked when the completion page is acknowledged — re-renders review. */
	onComplete?: () => void;
}

/**
 * Create an initial empty review session for the given deck.
 */
export function createSession(deck: string | null): ReviewSession {
	return {
		cards: [],
		total: 0,
		reviewedCount: 0,
		seenCardIds: new Set(),
		cleanupKeys: null,
		deck,
		scope: scopeForDeck(deck),
		offlineCached: false,
		enrichmentCache: new Map(),
	};
}

/**
 * Determine if an error is a network-level failure (offline, fetch TypeError,
 * timeout). HTTP business errors (401, 400, etc.) are NOT network errors.
 */
function isNetworkError(err: unknown): boolean {
	if (err instanceof TypeError) return true;
	if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
	if (err instanceof Error && err.message.startsWith("HTTP ")) return false;
	return false;
}

async function pendingOpsForSession(scope: string) {
	try {
		// Card IDs are global across all/deck scopes, so exclude every pending
		// card even if the user switched the Review deck filter while offline.
		const ops = (await getPendingOps()) ?? [];
		return {
			all: ops,
			scopedCount: scope === "all" ? ops.length : ops.filter((op) => op.scope === scope).length,
		};
	} catch {
		// IndexedDB unavailable — online review still works, just without a queue.
		return { all: [], scopedCount: 0 };
	}
}

/**
 * Fetch enough unseen cards for one batch. The server's due list changes as
 * cards are reviewed, so always scan from offset 0 and filter out cards already
 * loaded in this session (or waiting to sync). This avoids skipping cards that
 * shifted into an old offset.
 */
async function fetchAvailableCards(
	session: ReviewSession,
	limit: number,
	pendingOps: Awaited<ReturnType<typeof pendingOpsForSession>>,
): Promise<{ cards: ReviewCardView[]; total: number }> {
	const excluded = new Set(session.seenCardIds);
	for (const op of pendingOps.all) excluded.add(op.cardId);

	const available: ReviewCardView[] = [];
	let offset = 0;
	let total = 0;

	while (available.length < limit) {
		const remaining = limit - available.length;
		const pageLimit = Math.min(API_MAX_LIMIT, Math.max(BATCH_LIMIT, remaining));
		const page = await fetchDue(session.deck, pageLimit, offset);
		total = page.total;
		if (page.cards.length === 0) break;

		for (const card of page.cards) {
			if (excluded.has(card.cardId)) continue;
			excluded.add(card.cardId);
			available.push(card);
			if (available.length >= limit) break;
		}

		offset += page.cards.length;
		if (offset >= total) break;
	}

	return { cards: available, total };
}

/**
 * Fetch the initial batch of due cards into the session.
 * On network failure, falls back to a cached queue for today.
 * Cache-write failure is non-fatal (best-effort).
 */
export async function loadInitialBatch(session: ReviewSession): Promise<void> {
	session.cards = [];
	session.total = 0;
	session.reviewedCount = 0;
	session.seenCardIds.clear();
	session.offlineCached = false;

	const pendingOps = await pendingOpsForSession(session.scope);
	try {
		const fetched = await fetchAvailableCards(session, BATCH_LIMIT, pendingOps);
		session.cards = fetched.cards;
		session.total = Math.max(fetched.cards.length, fetched.total - pendingOps.scopedCount);
		for (const card of fetched.cards) session.seenCardIds.add(card.cardId);
		session.offlineCached = false;
		try {
			await saveReviewQueue({
				scope: session.scope,
				serviceDate: todayServiceDate(),
				total: session.total,
				cards: fetched.cards,
			});
		} catch {
			// Cache write failure is non-fatal
		}
		return;
	} catch (err) {
		// Only fallback on network-level errors, not business errors
		if (!isNetworkError(err)) throw err;

		// Network failure — try cached queue
		let cached: Awaited<ReturnType<typeof getReviewQueue>> = null;
		try {
			cached = await getReviewQueue(session.scope);
		} catch {
			// IndexedDB unavailable — nothing to fall back to.
		}
		if (cached && cached.serviceDate === todayServiceDate()) {
			const pendingIds = new Set(pendingOps.all.map((op) => op.cardId));
			const cards = cached.cards.filter((card) => !pendingIds.has(card.cardId));
			session.cards = cards;
			session.total = Math.max(cards.length, cached.total - pendingOps.scopedCount);
			session.reviewedCount = 0;
			session.offlineCached = true;
			for (const card of cards) session.seenCardIds.add(card.cardId);
			return;
		}
		throw err;
	}
}

async function cachedUnseenCards(session: ReviewSession): Promise<ReviewCardView[]> {
	try {
		const cached = await getReviewQueue(session.scope);
		if (!cached || cached.serviceDate !== todayServiceDate()) return [];
		const pendingOps = await pendingOpsForSession(session.scope);
		const pendingIds = new Set(pendingOps.all.map((op) => op.cardId));
		return cached.cards.filter(
			(card) => !session.seenCardIds.has(card.cardId) && !pendingIds.has(card.cardId),
		);
	} catch {
		return [];
	}
}

/**
 * Load the next batch of cards when the current batch is exhausted.
 * Returns the new cards, null only when the server confirms there are no more
 * unseen due cards, or throws ReviewBatchError when more cards may exist but
 * cannot be loaded (offline / server error).
 */
export async function loadNextBatch(session: ReviewSession): Promise<ReviewCardView[] | null> {
	let networkFailure = false;

	if (typeof navigator === "undefined" || navigator.onLine !== false) {
		try {
			const pendingOps = await pendingOpsForSession(session.scope);
			const fetched = await fetchAvailableCards(session, BATCH_LIMIT, pendingOps);
			if (fetched.cards.length === 0) return null;
			session.cards = fetched.cards;
			session.offlineCached = false;
			for (const card of fetched.cards) session.seenCardIds.add(card.cardId);
			session.total = Math.max(session.total, session.reviewedCount + fetched.cards.length);
			try {
				await appendReviewQueueCards(session.scope, fetched.cards, session.total);
			} catch {
				// Cache write failure is non-fatal; the cards are still usable online.
			}
			return fetched.cards;
		} catch (err) {
			if (!isNetworkError(err)) {
				throw new ReviewBatchError("server", errorMessage(err));
			}
			networkFailure = true;
		}
	} else {
		networkFailure = true;
	}

	const cachedCards = await cachedUnseenCards(session);
	if (cachedCards.length > 0) {
		session.cards = cachedCards.slice(0, BATCH_LIMIT);
		session.offlineCached = true;
		for (const card of session.cards) session.seenCardIds.add(card.cardId);
		session.total = Math.max(session.total, session.reviewedCount + session.cards.length);
		return session.cards;
	}

	if (networkFailure) {
		const offline = typeof navigator !== "undefined" && navigator.onLine === false;
		throw new ReviewBatchError(
			"offline",
			offline
				? "You're offline. Reconnect to load the remaining cards."
				: "Couldn't reach the server to load the remaining cards.",
		);
	}
	return null;
}

/**
 * Extract error message from a caught value, prefixed with context.
 */
export function batchErrorMessage(err: unknown, prefix: string): string {
	return `${prefix}: ${errorMessage(err)}`;
}
