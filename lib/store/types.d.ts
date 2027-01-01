import type { Driver } from '../sql/types'
import type {
	Condition,
	FieldInfo,
	Fields,
	ItemOf,
	Limits,
	QueryExtra,
	QueryOpts,
	TableDef,
} from '../table/types'
import type { IdType, Rec } from '../util/types'

export type { Driver }

/** List query from/to URL params or a `QUERY` body */
export type SearchQuery = Omit<QueryOpts, 'ids'> & {
	/** Include total match count (ignores `limit`, `offset`, cursors) */
	total?: boolean
	/** Include `next` and `prev` keyset cursors */
	cursors?: boolean
}

export type UpsertOutcome = 'inserted' | 'updated' | 'unchanged'

export type RepoOpts<F extends Fields = Fields> = {
	sql: Driver
	table: TableDef<F>
}

export interface Repo<Item extends Rec = Rec> {
	/** Bind this repo to a transaction driver */
	with(tx: Driver): Repo<Item>

	/** Get item by primary key, or `null` */
	get(id: IdType): Promise<Item | null>

	/** Items matching `query` */
	list(query?: QueryOpts, extra?: QueryExtra): Promise<Item[]>

	/** Count items matching `filter` (ignores `limit`/`offset`) */
	count(query?: Pick<QueryOpts, 'filter'>, extra?: QueryExtra): Promise<number>

	/** List items with optional `total` and `next`/`prev` cursors in one snapshot transaction */
	page(
		query?: SearchQuery,
		extra?: QueryExtra,
	): Promise<{ items: Item[]; total?: number; next?: Rec | null; prev?: Rec | null }>

	/** Delete item and its association rows; returns whether it existed */
	delete(id: IdType): Promise<boolean>

	/** Insert item and return stored row; throws on unique/PK conflict */
	insert(item: Partial<Item>): Promise<Item>

	/** Patch item and return updated row, or `null` if not found */
	update(id: IdType, patch: Partial<Item>): Promise<Item | null>

	/** Insert or patch item by primary key */
	upsert(item: Partial<Item>): Promise<{ id: IdType; outcome: UpsertOutcome }>
}

/** Per-item outcome for a partial bulk write */
export type Settled<T> = { ok: true; value: T } | { ok: false; status: number; error: string }

/** Single-item upsert result */
export type Upserted = { id: IdType; outcome: UpsertOutcome }

/** Route-level CRUD operations for one table (string ids from URL params) */
export type Ops<F extends Fields = Fields> = {
	/** Bind these operations to a transaction driver */
	with(tx: Driver): Ops<F>

	get(id: string): Promise<ItemOf<F> | null>

	/** Delete by id; returns whether it existed */
	delete(id: string): Promise<boolean>

	/** Bulk insert; returns stored items or per-item {@link Settled} results when `partial` */
	insert(body: Rec[], opts: { partial: true }): Promise<{ items: Settled<ItemOf<F>>[] }>
	insert(body: Rec[], opts?: { partial?: false }): Promise<{ items: ItemOf<F>[] }>
	insert(body: Rec[], opts?: WriteOpts): Promise<{ items: (ItemOf<F> | Settled<ItemOf<F>>)[] }>

	/** Bulk upsert; returns {@link Upserted} or per-item {@link Settled} results when `partial` */
	upsert(body: Rec[], opts: { partial: true }): Promise<{ items: Settled<Upserted>[] }>
	upsert(body: Rec[], opts?: { partial?: false }): Promise<{ items: Upserted[] }>
	upsert(body: Rec[], opts?: WriteOpts): Promise<{ items: (Upserted | Settled<Upserted>)[] }>

	/** Patch by id; returns updated item or `null` if not found */
	update(id: string, body: Rec): Promise<ItemOf<F> | null>

	list(
		query?: SearchQuery,
		extra?: QueryExtra,
	): Promise<{
		items: ItemOf<F>[]
		total?: number
		next?: Rec | null
		prev?: Rec | null
	}>
}

/** Generated OpenAPI 3.2 document */
export type OpenApiDocument = {
	openapi: string
	info: Rec
	/** Path items keyed by route path */
	paths: Rec<Rec>
	components: { schemas: Rec<Rec> }
}

export type WriteOpts = {
	/** Settle items independently in savepoints, keeping successes */
	partial?: boolean
}

export type OpsOpts<F extends Fields = Fields> = RepoOpts<F>

export type OpenApiOpts<F extends Fields = Fields> = {
	table: TableDef<F>
	/** Route prefix, e.g. `/api/projects` */
	base?: string
	/** `info.title` (default: table name) */
	title?: string
	/** `info.version` (default: `0.0.0`) */
	version?: string
	/** Extra `info` fields (overrides `title` and `version`) */
	info?: Rec
	/** JSON Schema overrides by field name */
	fields?: { [K in keyof F & string]?: Rec }
	/** Fields required on insert (no DB default) */
	required?: (keyof F & string)[]
	/** Extra top-level OpenAPI document properties */
	document?: Rec & { components?: Rec & { schemas?: Rec } }
}

export type MetaAction = 'list' | 'get' | 'insert' | 'upsert' | 'update' | 'delete'

export type FieldMeta = FieldInfo & {
	/** Required when inserting a new item */
	required?: true
	[key: string]: unknown
}

/** Plain-JSON table descriptor for generic UIs and multi-table catalogs */
export type TableMeta = {
	name: string
	base?: string
	title?: string
	pk: string
	/** Display field for chips, links and relation pickers */
	label?: string
	/** Allowed operations (can be narrowed per user/role) */
	actions: MetaAction[]
	limits: Limits
	fields: Rec<FieldMeta>
	[key: string]: unknown
}

export type MetaOpts<F extends Fields = Fields> = {
	table: TableDef<F>
	/** Route prefix, e.g. `/api/projects` */
	base?: string
	/** Display title */
	title?: string
	/** Scalar field used as the display label for rows and relation pickers */
	label?: keyof F & string
	/** Allowed actions (defaults to all supported by the table) */
	actions?: MetaAction[]
	/** Fields required on insert (no DB default) */
	required?: (keyof F & string)[]
	/** Extra UI/field metadata by field name (e.g. `title`, `description`, `widget`, `options`) */
	fields?: { [K in keyof F & string]?: Rec }
	/** Extra top-level metadata properties */
	extra?: Rec
}

/** Validation issue from a {@link StandardSchema} */
export type Issue = {
	message: string
	/** Path segments from root to offending value */
	path?: readonly (PropertyKey | { readonly key: PropertyKey })[]
}

/** Standard Schema v1 subset (https://standardschema.dev) */
export type StandardSchema<T = unknown> = {
	readonly '~standard': {
		readonly version: 1
		readonly vendor: string
		readonly validate: (value: unknown) => { value: T } | { issues: readonly Issue[] }
		readonly types?: { readonly input: unknown; readonly output: T }
	}
}

/** Validator function; returns parsed value or throws `Bad` */
export type Check<T> = (x: unknown) => T

type Checks = Record<string, Check<unknown>>
type Out<P extends Checks> = { [K in keyof P]: ReturnType<P[K]> }
type OptionalKeys<O> = { [K in keyof O]: undefined extends O[K] ? K : never }[keyof O]

/** Inferred object type for `object(props)` (checks allowing `undefined` become optional) */
export type ObjectOf<P extends Checks> = {
	[K in Exclude<keyof P, OptionalKeys<Out<P>>>]: Out<P>[K]
} & {
	[K in OptionalKeys<Out<P>>]?: Exclude<Out<P>[K], undefined>
} extends infer O
	? { [K in keyof O]: O[K] }
	: never

export type Values = (string | number)[]

export type ListSlot = {
	field: string
	list: string[]
	make: (v: Values) => Condition
}
