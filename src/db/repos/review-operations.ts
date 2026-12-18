import type { CardRow, RevlogEntry } from "../../srs/types";
import type { DbClient } from "../client";

export interface ReviewOperationRecord {
	userId: string;
	clientOperationId: string;
	cardId: string;
	rating: number;
	due: number;
}

export async function findReviewOperation(
	db: DbClient,
	userId: string,
	clientOperationId: string,
): Promise<ReviewOperationRecord | null> {
	const row = await db.queryFirst<Record<string, unknown>>(
		"SELECT user_id, client_operation_id, card_id, rating, due " +
			"FROM review_operations WHERE user_id = ? AND client_operation_id = ?",
		userId,
		clientOperationId,
	);
	if (!row) return null;
	return {
		userId: String(row.user_id),
		clientOperationId: String(row.client_operation_id),
		cardId: String(row.card_id),
		rating: Number(row.rating),
		due: Number(row.due),
	};
}

/**
 * Apply a review exactly once for a given clientOperationId.
 *
 * The operation row is inserted with a per-attempt claim token. The card update
 * and revlog insert only run when that exact token won the insert; a replayed
 * or concurrent request uses a different token, so its insert is ignored and
 * its update/revlog statements match no rows. All three statements run in one
 * D1 batch transaction.
 */
export async function applyReviewOperation(
	db: DbClient,
	input: {
		userId: string;
		clientOperationId: string;
		cardId: string;
		rating: number;
		claimToken: string;
		now: number;
		next: CardRow;
		revlog: RevlogEntry;
	},
): Promise<void> {
	const { userId, clientOperationId, cardId, rating, claimToken, now, next, revlog } = input;
	const revlogId = crypto.randomUUID();
	await db.batch([
		{
			sql:
				"INSERT OR IGNORE INTO review_operations " +
				"(user_id, client_operation_id, card_id, rating, due, claim_token, created_at) " +
				"SELECT ?, ?, ?, ?, ?, ?, ? " +
				"WHERE EXISTS (SELECT 1 FROM cards WHERE user_id = ? AND id = ?)",
			params: [
				userId,
				clientOperationId,
				cardId,
				rating,
				next.due,
				claimToken,
				now,
				userId,
				cardId,
			],
		},
		{
			sql:
				"UPDATE cards SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, " +
				"scheduled_days = ?, reps = ?, lapses = ?, state = ?, last_review = ? " +
				"WHERE user_id = ? AND id = ? AND EXISTS (" +
				"SELECT 1 FROM review_operations WHERE user_id = ? AND client_operation_id = ? AND claim_token = ?" +
				")",
			params: [
				next.due,
				next.stability,
				next.difficulty,
				next.elapsed_days,
				next.scheduled_days,
				next.reps,
				next.lapses,
				next.state,
				next.last_review,
				userId,
				cardId,
				userId,
				clientOperationId,
				claimToken,
			],
		},
		{
			sql:
				"INSERT INTO revlog " +
				"(id, user_id, card_id, rating, state, due, stability, difficulty, " +
				"elapsed_days, scheduled_days, review_time, created_at) " +
				"SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (" +
				"SELECT 1 FROM review_operations WHERE user_id = ? AND client_operation_id = ? AND claim_token = ?" +
				")",
			params: [
				revlogId,
				userId,
				revlog.cardId,
				revlog.rating,
				revlog.state,
				revlog.due,
				revlog.stability,
				revlog.difficulty,
				revlog.elapsed_days,
				revlog.scheduled_days,
				revlog.review_time,
				now,
				userId,
				clientOperationId,
				claimToken,
			],
		},
	]);
}
