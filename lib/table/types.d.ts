import type { SqlFragment } from '../core/frag'
import type { AssocDef, Dialect } from '../sql/types'
import type { IdType, Rec } from '../util/types'

export type { Dialect }

/** Value type of a field */
export type FieldType = 'int' | 'real' | 'text' | 'json' | 'blob'

export type InListOpts = {
	/** Max values (default: 1000) */
	max?: number
	/** Required value type */
	type?: FieldType
}

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export type ComparisonOp = '=' | '<' | '>' | '<=' | '>=' | '!='

/** Leaf condition operator */
export type FilterOp = Extract<Condition, { s: string }>['op']

/**
 * Serializable filter tree
 *
 * - Empty `and` is true, empty `or` is false
 * - Empty `in` / `hasAny` is false, empty `hasAll` is true
 * - `!=` matches `NULL`; other comparisons do not
 */
export type Condition = (
	| { op: 'and' | 'or'; v: Condition[] }
	| { op: ComparisonOp; s: string; v: string | number }
	| { op: 'null'; s: string }
	| { op: 'like'; s: string; v: string }
	| { op: 'in'; s: string; v: (string | number)[] }
	| { op: 'has'; s: string; v: IdType }
	| { op: 'hasAny' | 'hasAll'; s: string; v: IdType[] }
) & { not?: boolean }

export type OrderTerm = { field: string; desc?: boolean }

export type PageOpts = {
	/** `LIMIT` (no limit if not set) */
	limit?: number

	/** `OFFSET` */
	offset?: number
}

export type QueryOpts = PageOpts & {
	filter?: Condition
	/** Sort terms; primary key is appended as tie-breaker */
	order?: OrderTerm[]
	/** Keyset cursor for next page (`null` = no cursor) */
	after?: Rec | null
	/** Keyset cursor for previous page (`null` = no cursor) */
	before?: Rec | null
	/** Select only the primary key */
	ids?: boolean
}

export type Limits = {
	/** Max `and`/`or` nesting depth (default: 5) */
	maxDepth: number
	/** Max total conditions including groups (default: 50) */
	maxConditions: number
	/** Max items in `in`/`hasAny`/`hasAll` and assoc writes (default: 1000) */
	maxList: number
	/** Max items per bulk write request (default: 1000) */
	maxBulk: number
	/** Max page `limit` (default: 1000) */
	maxLimit: number
	/** Default page size (default: 100, clamped to `maxLimit`) */
	defaultLimit: number
	/** Max `json` text length (default: 1,000,000) */
	maxJson: number
	/** Max `blob` size in bytes (default: 1,000,000) */
	maxBlob: number
}

/** JS value type for each {@link FieldType} */
export type TypeOf = {
	int: number
	real: number
	text: string
	json: Exclude<Json, null>
	/** Hex text */
	blob: string
}

/** Resolved JS value type of a field definition */
export type ValueOf<D> = D extends FieldType
	? TypeOf[D]
	: D extends { assoc: AssocDef; type: infer T extends FieldType }
		? TypeOf[T][]
		: D extends { type: infer T extends FieldType; nullable: true }
			? TypeOf[T] | null
			: D extends { type: infer T extends FieldType }
				? TypeOf[T]
				: never

export type FieldInfo = {
	/** `computed` fields are always read-only */
	kind: 'column' | 'assoc' | 'computed'
	/** Value type (related id type for associations) */
	type: FieldType
	/** Allowed filter operators */
	filter: FilterOp[]
	nullable: boolean
	readonly: boolean
	sortable: boolean
	/** `json` field merged (RFC 7396) on update/upsert instead of replaced */
	merge?: true
	/** Related collection name for an assoc or foreign-key field */
	resource?: string
}

/** Client-facing field capabilities */
export type Caps = {
	/** Allow sorting (default: `false`) */
	sortable?: boolean
	/** Reject client writes (default: `false`; always `true` for computed fields) */
	readonly?: boolean
	/** Allowed filter operators (`true` = all valid for the field) */
	filter?: boolean | FilterOp[]
}

/**
 * Field definition:
 *
 * - `'int' | 'real' | 'text' | 'json' | 'blob'`: column matching key name
 * - `{ type, column }`: renamed column
 * - `{ type, expr }`: read-only computed expression (trusted SQL)
 * - `{ type, assoc }`: join-table association (`int` or `text` ids)
 * - `blob`: hex text in items; only `null`-filterable, unsortable
 * - `{ type: 'json', merge: true }`: RFC 7396 merge on update/upsert
 */
export type Field =
	| FieldType
	| ({
			type: FieldType
			column?: string
			nullable?: boolean
			merge?: boolean
			/** Related collection name for an `int`/`text` foreign-key column */
			resource?: string
	  } & Caps)
	| ({ type: FieldType; expr: SqlFragment; nullable?: boolean; resource?: string } & Caps)
	| ({ type: 'int' | 'text'; assoc: AssocDef; resource?: string } & Caps)

/** {@link Field} as an object, with the variants merged */
export type RawField = Caps & {
	type: FieldType
	column?: string
	expr?: SqlFragment
	assoc?: AssocDef
	resource?: string
	nullable?: boolean
	merge?: boolean
}

export type Fields = Rec<Field>

/** A validated field */
export type ResolvedField = (
	| { kind: 'column'; column: string; expr: SqlFragment; merge: boolean; resource?: string }
	| { kind: 'computed'; expr: SqlFragment; resource?: string }
	| { kind: 'assoc'; def: AssocDef; resource?: string }
) &
	Omit<FieldInfo, 'kind' | 'merge' | 'resource'>

export type ScalarField = Exclude<ResolvedField, { kind: 'assoc' }>

export type AssocField = Extract<ResolvedField, { kind: 'assoc' }>

/** Row item shape for field map `F` */
export type ItemOf<F extends Fields> = { -readonly [K in keyof F]: ValueOf<F[K]> }

export type TableDefOpts<F extends Fields = Fields> = {
	name: string
	/** Primary key field (default: `id`) */
	pk?: keyof F & string
	fields: F
	limits?: Partial<Limits>
	/** SQL dialect */
	dialect: Dialect
}

/** Trusted server-side query additions */
export type QueryExtra = {
	/** Extra `WHERE` predicate (`AND`-ed with filter) */
	where?: SqlFragment
	/** Custom `FROM` clause (e.g. joins); counts distinct primary keys */
	from?: SqlFragment
	/** Custom `SELECT` list (default: all fields) */
	columns?: SqlFragment
}

export type WriteResult = {
	/** Column values by column name (`undefined` omitted) */
	values: Rec<string | number | null | SqlFragment>
	/** Validated, deduplicated ids by association field */
	assocs: Rec<IdType[]>
}

export type TableDef<F extends Fields = Fields> = {
	readonly name: string
	/** Primary key field name */
	readonly pk: keyof F & string
	/** Primary key column name */
	readonly pkColumn: string
	/** Public field metadata */
	readonly fields: Readonly<Record<keyof F & string, FieldInfo>>
	readonly assocs: Readonly<Rec<AssocDef>>
	/** Resolved query limits */
	readonly limits: Readonly<Limits>

	/** SQL dialect */
	readonly dialect: Dialect

	/** Qualified SQL expression for a column/computed field, or `undefined` for an assoc */
	ref(field: keyof F & string): SqlFragment | undefined

	/** Compile a filter condition (`TRUE` when empty) */
	filter(cond?: Condition | null): SqlFragment

	/** `ORDER BY` clause with primary key tie-breaker */
	order(terms?: OrderTerm[]): SqlFragment

	/** Extract keyset cursor for `item` under `order` */
	cursorOf(item: Partial<ItemOf<F>> | Rec, order?: OrderTerm[]): Rec

	/** `LIMIT` / `OFFSET` clause (clamped to `limits.maxLimit`) */
	page(page?: PageOpts): SqlFragment

	/** `SELECT` list (`expr AS field`) for `fields` (default: all) */
	projection(fields?: (keyof F & string)[]): SqlFragment

	query(
		q?: QueryOpts,
		extra?: QueryExtra,
	): { list: SqlFragment; count: SqlFragment; reverse: boolean }

	/** Validate `value` against primary key type */
	id(value: unknown): IdType

	/** `SELECT` one item by primary key */
	get(id: IdType): SqlFragment

	/** Parse text into `field`'s value type */
	parse(field: keyof F & string, text: string): string | number

	/** Hydrate a DB row into an item (parses `json` and assoc arrays) */
	read(row: Rec): ItemOf<F>

	/** Validate `item` and split into column values and association ids */
	write(item: Partial<ItemOf<F>> | Rec, opts?: { merge?: boolean }): WriteResult
}

/** An order term with its field resolved */
export type Term = {
	key: string
	field: ScalarField
	desc: boolean
}
