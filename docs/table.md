# Tables, Filters & Keyset Paging

`@musakui/mon/table` defines the public schema and query capabilities of one database table. Client-facing capabilities (`sortable`, `filter`) are **deny-by-default** so untrusted queries can only touch fields and operators you explicitly opt into.

## `createTableDef`

```js
import { raw } from '@musakui/mon'
import * as sqlite from '@musakui/mon/sqlite'
import { createTableDef } from '@musakui/mon/table'

const projects = createTableDef({
	dialect: sqlite,
	name: 'projects',
	pk: 'id', // default: 'id' (must be a non-null int or text column)
	fields: {
		id: { type: 'int', sortable: true, filter: true },
		name: { type: 'text', sortable: true, filter: ['=', 'like'] },
		status: { type: 'text', column: 'project_status', nullable: true, filter: ['=', 'null'] },
		info: { type: 'json', merge: true },
		avatar: { type: 'blob', nullable: true, filter: ['null'] },
		shout: { type: 'text', expr: raw('upper(name)'), filter: ['like'] },
		owner_id: { type: 'int', nullable: true, filter: ['=', 'null'], resource: 'users' },
		tags: {
			type: 'int',
			assoc: ['project_tags', 'project_id', 'tag_id'],
			filter: true,
			resource: 'tags',
		},
	},
	limits: {
		defaultLimit: 50,
		maxLimit: 500,
		maxBulk: 200,
	},
})
```

### Field definitions

A field can be a shorthand type string (`'int' | 'real' | 'text' | 'json' | 'blob'`) or an object:

| Kind        | Definition                                                                                           | Notes                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Column      | `{ type, column?, nullable?, merge?, resource?, sortable?, readonly?, filter? }`                     | `column` maps a public field name to a different SQL column name.                                     |
| Computed    | `{ type, expr, nullable?, resource?, sortable?, filter? }`                                           | Trusted `SqlFragment` expression. Always `readonly: true`.                                            |
| Association | `{ type: 'int' \| 'text', assoc: [joinTable, ownerCol, relatedCol], resource?, readonly?, filter? }` | Many-to-many join table. Returned as a deduplicated array of related IDs. Never nullable or sortable. |

### Value types

| Type    | JS representation                                | Filter operators (`filter: true`)                                    | Sortable |
| ------- | ------------------------------------------------ | -------------------------------------------------------------------- | -------- |
| `int`   | Safe integer (`number`)                          | `=`, `!=`, `<`, `>`, `<=`, `>=`, `in` (+ `null` if nullable)         | Yes      |
| `real`  | Finite `number`                                  | `=`, `!=`, `<`, `>`, `<=`, `>=`, `in` (+ `null` if nullable)         | Yes      |
| `text`  | `string`                                         | `=`, `!=`, `<`, `>`, `<=`, `>=`, `in`, `like` (+ `null` if nullable) | Yes      |
| `json`  | Any JSON value (`null` only if `nullable: true`) | `null` if nullable, else none                                        | No       |
| `blob`  | Hex-encoded `string`                             | `null` if nullable, else none                                        | No       |
| `assoc` | `(number \| string)[]`                           | `has`, `hasAny`, `hasAll`                                            | No       |

### JSON merge & blobs

- `{ type: 'json', merge: true }` applies RFC 7396 merge patches on `update` and `upsert` (using SQLite `json_patch`; setting `null` on a nullable merge field clears the column instead of merging).
- `blob` columns are read as hex strings and written from validated hex strings (bounded by `limits.maxBlob` bytes).

### `resource`

Attach `resource: '<name>'` to an association or an `int`/`text` foreign-key column to advertise which collection its IDs belong to. It appears as `resource` in `table.fields` / `createMeta` and as `x-resource` in `createOpenApi`.

## Filter conditions (`Condition`)

Serializable AST compiled by `table.filter(cond)`:

```ts
type Condition = (
	| { op: 'and' | 'or'; v: Condition[] }
	| { op: '=' | '!=' | '<' | '>' | '<=' | '>='; s: string; v: string | number }
	| { op: 'null'; s: string }
	| { op: 'like'; s: string; v: string }
	| { op: 'in'; s: string; v: (string | number)[] }
	| { op: 'has'; s: string; v: string | number }
	| { op: 'hasAny' | 'hasAll'; s: string; v: (string | number)[] }
) & { not?: boolean }
```

Semantics worth knowing:

- Empty `and` compiles to `TRUE`; empty `or` compiles to `FALSE`.
- Empty `in` / `hasAny` is `FALSE`; empty `hasAll` is `TRUE`.
- `!=` is null-safe (matches `NULL` rows); other comparisons follow SQL null semantics.
- `not: true` negates any condition node.
- Invalid fields, disallowed operators, or limit violations throw `InputError`.

## Sorting & keyset pagination

`table.query(opts, extra?)` returns `{ list, count, reverse }`:

- `order`: array of `{ field, desc? }`. The primary key is always appended as a deterministic tie-breaker. Duplicate fields and non-sortable fields throw `InputError`.
- `after` / `before`: keyset cursor objects containing the primary key and every field in `order`. Cannot be combined with `offset` or with each other.
  - `before` queries in reversed order and sets `reverse: true` (callers like `createRepo` reverse the returned rows back to query order).
  - Use `table.cursorOf(item, order)` to extract the cursor for any row.
- `ids: true`: selects only the primary key column (used internally for neighbor checks).
- `extra?: QueryExtra`: trusted server-side SQL additions (`where`, `from`, `columns`). When `from` is provided (e.g. a join), `count` automatically uses `COUNT(DISTINCT pk)`.

## Limits

All request and value bounds live in `limits` on `createTableDef` and flow automatically into `createOps`, `createOpenApi`, and `createMeta`:

| Limit           | Default     | Applies to                                                 |
| --------------- | ----------- | ---------------------------------------------------------- |
| `maxDepth`      | `5`         | `and` / `or` nesting depth in `Condition`                  |
| `maxConditions` | `50`        | Total condition nodes (leaves + groups)                    |
| `maxList`       | `1000`      | Items in `in` / `hasAny` / `hasAll` and association writes |
| `maxBulk`       | `1000`      | Items per bulk `insert` / `upsert` request                 |
| `maxLimit`      | `1000`      | Upper bound on page `limit` (larger values are clamped)    |
| `defaultLimit`  | `100`       | Default page size (clamped to `maxLimit`)                  |
| `maxJson`       | `1_000_000` | Max serialized JSON text length                            |
| `maxBlob`       | `1_000_000` | Max blob size in bytes                                     |
