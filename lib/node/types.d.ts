import type {
	SQLInputValue,
	SQLOutputValue,
	SQLTagStore,
	StatementResultingChanges,
	StatementSync,
} from 'node:sqlite'

import type { SqlFragment } from '../core/frag'

export { SqlFragment }

export type SqlRecord = Record<string, SQLOutputValue>

export type SqlInVal = SQLInputValue | SqlFragment

export type StatementWithParams = readonly [
	statement: StatementSync,
	...parameters: SQLInputValue[],
]

export interface TagStore extends SQLTagStore {
	all(s: TemplateStringsArray, ...params: SqlInVal[]): SqlRecord[]
	all(frag: SqlFragment): SqlRecord[]

	get(s: TemplateStringsArray, ...params: SqlInVal[]): SqlRecord | undefined
	get(frag: SqlFragment): SqlRecord | undefined

	run(s: TemplateStringsArray, ...params: SqlInVal[]): StatementResultingChanges
	run(frag: SqlFragment): StatementResultingChanges

	iterate(s: TemplateStringsArray, ...params: SqlInVal[]): NodeJS.Iterator<SqlRecord>
	iterate(frag: SqlFragment): NodeJS.Iterator<SqlRecord>

	/** Create an embeddable {@link SqlFragment} */
	raw(s: TemplateStringsArray, ...params: SqlInVal[]): SqlFragment

	/** Get or prepare a cached statement for `str` */
	prepare(str: string): StatementSync

	/** Prepare query and return `[statement, ...params]` */
	statement(s: TemplateStringsArray, ...params: SqlInVal[]): StatementWithParams
	statement(frag: SqlFragment): StatementWithParams
}
