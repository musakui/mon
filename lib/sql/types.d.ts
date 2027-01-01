import type { SqlFragment } from '../core/frag'
import type { IdType, Rec } from '../util/types'

export type TableName = string | string[]

export type AssocDef = [joinTable: string, ownerCol: string, relatedCol: string]

/** Async database driver interface (for `node:sqlite`, `better-sqlite3`, `pg`, `postgres`, etc.) */
export type Driver = {
	get(frag: SqlFragment): Promise<Rec | undefined> | Rec | undefined
	all(frag: SqlFragment): Promise<Rec[]> | Rec[]
	run(frag: SqlFragment): Promise<{ changes: number | bigint }> | { changes: number | bigint }
	transaction<T>(fn: (tx: Driver) => Promise<T>, opts?: { readOnly?: boolean }): Promise<T>
	savepoint<T>(fn: (tx: Driver) => Promise<T>, opts?: { name?: string }): Promise<T>
	readonly isTransaction: boolean
}

/** SQL dialect helpers used by `createTableDef` and `createRepo` */
export type Dialect = {
	assoc: {
		related(def: AssocDef, owner: SqlFragment): SqlFragment
		has(def: AssocDef, owner: SqlFragment, id: IdType): SqlFragment
		hasAny(def: AssocDef, owner: SqlFragment, ids: Iterable<IdType>): SqlFragment
		hasAll(def: AssocDef, owner: SqlFragment, ids: Iterable<IdType>): SqlFragment
		replace(def: AssocDef, owner: IdType, ids: Iterable<IdType>): SqlFragment[]
		clear(def: AssocDef, owner: IdType): SqlFragment
	}
	classifyError(err: unknown): 'conflict' | 'constraint' | null
	distinctFrom(expr: SqlFragment, value: unknown): SqlFragment
	fromHex(text: string): SqlFragment
	hexOf(expr: SqlFragment): SqlFragment
	inValues(expr: SqlFragment, values: Iterable<string | number>): SqlFragment
	jsonMerge?: (column: SqlFragment, patch: string) => SqlFragment
	like(expr: SqlFragment, pattern: string): SqlFragment
	limitOffset(limit?: number, offset?: number): SqlFragment
	/** Parse JSON/assoc columns with `JSON.parse` (when the DB returns JSON as text) */
	parseJson?: boolean
	sortsAfter(
		expr: SqlFragment,
		value: string | number | null,
		desc: boolean,
		nullable?: boolean,
	): SqlFragment
}
