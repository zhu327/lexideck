export type SqlBinding = string | number | boolean | null | ArrayBuffer | Uint8Array;

export interface DbStatement {
	sql: string;
	params?: SqlBinding[];
}

export interface DbClient {
	exec(sql: string, ...params: SqlBinding[]): Promise<D1Result>;
	query<T = Record<string, unknown>>(sql: string, ...params: SqlBinding[]): Promise<T[]>;
	queryFirst<T = Record<string, unknown>>(sql: string, ...params: SqlBinding[]): Promise<T | null>;
	/** Execute statements atomically in a single D1 transaction. */
	batch(statements: DbStatement[]): Promise<D1Result[]>;
}

export function createDbClient(d1: D1Database): DbClient {
	return {
		exec: async (sql: string, ...params: SqlBinding[]) =>
			d1
				.prepare(sql)
				.bind(...params)
				.run(),
		batch: async (statements: DbStatement[]) =>
			d1.batch(
				statements.map((statement) => d1.prepare(statement.sql).bind(...(statement.params ?? []))),
			),
		query: async <T = Record<string, unknown>>(sql: string, ...params: SqlBinding[]) => {
			const result = await d1
				.prepare(sql)
				.bind(...params)
				.all<T>();
			return result.results;
		},
		queryFirst: async <T = Record<string, unknown>>(sql: string, ...params: SqlBinding[]) =>
			d1
				.prepare(sql)
				.bind(...params)
				.first<T>(),
	};
}
