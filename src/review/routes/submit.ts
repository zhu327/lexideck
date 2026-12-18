import type { Context } from "hono";
import type { AuthUser } from "../../auth/apiKey";
import type { DbClient } from "../../db/client";
import { getCardForReview } from "../../db/repos/cards-review";
import { applyReviewOperation, findReviewOperation } from "../../db/repos/review-operations";
import { scheduleReview } from "../../srs/scheduler";
import type { Rating } from "../../srs/types";

type ReviewEnv = { Variables: { user: AuthUser } };

const VALID_RATINGS = new Set<number>([1, 2, 3, 4]);
const MAX_OPERATION_ID_LENGTH = 128;

function parseOperationId(value: unknown): string | null | "invalid" {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") return "invalid";
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > MAX_OPERATION_ID_LENGTH) return "invalid";
	return trimmed;
}

export function createSubmitHandler(deps: { db: DbClient }) {
	return async (c: Context<ReviewEnv>) => {
		const userId = c.get("user")?.userId ?? "local";
		const body = await c.req.json<{
			cardId?: string;
			rating?: number;
			clientOperationId?: unknown;
		}>();
		const rating = body.rating;
		if (!body.cardId || typeof rating !== "number" || !VALID_RATINGS.has(rating)) {
			return c.json({ error: "cardId and rating (1-4) required" }, 400);
		}
		const parsedOperationId = parseOperationId(body.clientOperationId);
		if (parsedOperationId === "invalid") {
			return c.json({ error: "clientOperationId must be a non-empty string (max 128 chars)" }, 400);
		}
		const clientOperationId = parsedOperationId ?? crypto.randomUUID();

		const existing = await findReviewOperation(deps.db, userId, clientOperationId);
		if (existing) {
			if (existing.cardId !== body.cardId || existing.rating !== rating) {
				return c.json({ error: "clientOperationId was already used for a different review" }, 409);
			}
			return c.json({ due: existing.due, replayed: true });
		}

		const row = await getCardForReview(deps.db, userId, body.cardId);
		if (!row) {
			return c.json({ error: "not found" }, 404);
		}

		const { next, revlog } = scheduleReview(row, rating as Rating, new Date());
		const claimToken = crypto.randomUUID();
		await applyReviewOperation(deps.db, {
			userId,
			clientOperationId,
			cardId: body.cardId,
			rating,
			claimToken,
			now: Date.now(),
			next,
			revlog,
		});

		const recorded = await findReviewOperation(deps.db, userId, clientOperationId);
		if (!recorded) {
			// The card disappeared between the read and the batch.
			return c.json({ error: "not found" }, 404);
		}
		if (recorded.cardId !== body.cardId || recorded.rating !== rating) {
			return c.json({ error: "clientOperationId was already used for a different review" }, 409);
		}
		return c.json({ due: recorded.due });
	};
}
