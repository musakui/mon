# SQL Fragments, Dialects & Drivers

This layer has no table or API assumptions. You can use it standalone to compose parameterized SQL.

## `@musakui/mon` — `SqlFragment`

`tag` builds an `SqlFragment` where interpolated values are bound as parameters and nested fragments are spliced in place.

```js
import { tag as sql, ident, raw, concat, fromObject, mergeConditions } from '@musakui/mon'

const cond = mergeConditions([
	sql`${ident('posts', 'status')} = ${'open'}`,
	sql`${ident('posts', 'id')} > ${10}`,
])

const query = sql`SELECT * FROM ${ident('posts')} WHERE ${cond}`

query.sql // 'SELECT * FROM "posts" WHERE ("posts"."status" = ? AND "posts"."id" > ?)'
query.values // ['open', 10]

query.text // 'SELECT * FROM "posts" WHERE ("posts"."status" = $1 AND "posts"."id" > $2)'
query.toJSON() // { text: '...', values: ['open', 10] }
```

### Rendering placeholders

| Property / Method         | Placeholders                |
| ------------------------- | --------------------------- |
| `frag.sql`                | `?` (SQLite, MySQL)         |
| `frag.text`               | `$1, $2, ...` (PostgreSQL)  |
| `frag.render((n) => ...)` | Custom placeholder function |

### Combinators

- `tag`: template tag producing a `SqlFragment`.
- `raw(text)`: embeds raw SQL as-is. **Never pass untrusted input.**
- `ident(...parts)`: quotes SQL identifiers (`ident('a', 'b')` → `"a"."b"`).
- `concat(items, glue = '')`: joins values/fragments with `glue`.
- `joinFragments(items, sep = ' ')`: joins non-empty fragments, skipping falsy/empty entries.
- `mergeConditions(conditions, disjunct = false)`: combines non-empty fragments in parens.
- `fromObject(obj, glue = ',')` / `fromEntries(entries, glue = ',')`: builds `"col"=?` pairs. **Only pass trusted column names.**
- `toColsVals(entries)`: builds `[cols, vals]` fragments for `INSERT`.

## `@musakui/mon/sqlite` — Dialect & DML

`sqlite` gives the `Dialect` object expected by `createTableDef` plus shared DML builders:

```js
import { tag as sql } from '@musakui/mon'
import { insertInto, updateSet, deleteFrom, onConflict, excluded } from '@musakui/mon/sqlite'

const upsert = sql`${insertInto('projects', { id: 1, name: 'alpha' })} ${onConflict(['id'], ['name'])}`
const patch = updateSet('projects', { name: 'beta' }, sql`id = ${1}`) // null if values object is empty
const del = deleteFrom('projects', sql`id = ${1}`)
```

- `insertInto(table, values)`: uses `DEFAULT VALUES` if `values` has no writable entries. `table` may be `'name'` or `['schema', 'name']`.
- `onConflict(target, action)`:
  - `action === null` → `ON CONFLICT (...) DO NOTHING`
  - `string[]` → `ON CONFLICT (...) DO UPDATE SET "c" = excluded."c"`
  - `object` → `ON CONFLICT (...) DO UPDATE SET ...` (use `excluded('col')` for custom expressions)
- `updateSet(table, values, where?)`: returns `null` when `values` is empty.
- `deleteFrom(table, where?)`

## `@musakui/mon/node` — `node:sqlite` helpers & `Driver`

### `createTagStore(db, maxSize = 1000)`

LRU cache of prepared statements accepting template literals. Similar to `Database#createTagStore` except that we allow interpolating fragments as well:

```js
import { Database } from 'node:sqlite' // `DatabaseSync` before v26
import { createTagStore, transaction, savepoint } from '@musakui/mon/node'

const db = new Database(':memory:')
const sql = createTagStore(db)

sql.run`INSERT INTO projects (name) VALUES (${'alpha'})`
const row = sql.get`SELECT * FROM projects WHERE name = ${'alpha'}`
const rows = sql.all`SELECT * FROM projects`

// Synchronous transactions and savepoints
transaction(db, () => {
	sql.run`UPDATE projects SET name = ${'beta'} WHERE id = ${row.id}`
	savepoint(db, () => {
		sql.run`INSERT INTO audit (msg) VALUES (${'renamed'})`
	})
})
```

### `createDriver(dbOrTagStore)`

Wraps a `node:sqlite` `Database` or `TagStore` into the async `Driver` interface used by `@musakui/mon/store`.

### Implementing a custom `Driver`

`@musakui/mon/store` only depends on the 6-member `Driver` contract (`get`, `all`, `run`, `transaction`, `savepoint`, `isTransaction`), so you can wrap other SQLite clients (such as `better-sqlite3` or libSQL) directly with `@musakui/mon/sqlite`:

```js
import { ident } from '@musakui/mon'

let spSeq = 0

export function customDriver(db) {
	const d = {
		get isTransaction() {
			return db.inTransaction
		},
		get: (frag) => db.prepare(frag.sql).get(...frag.values),
		all: (frag) => db.prepare(frag.sql).all(...frag.values),
		run: (frag) => db.prepare(frag.sql).run(...frag.values),
		async transaction(fn, opts) {
			if (db.inTransaction) throw new Error('nested transactions are not supported')
			db.exec(opts?.readOnly ? 'BEGIN DEFERRED' : 'BEGIN IMMEDIATE')
			try {
				const out = await fn(d)
				db.exec('COMMIT')
				return out
			} catch (err) {
				db.exec('ROLLBACK')
				throw err
			}
		},
		async savepoint(fn, opts) {
			if (!db.inTransaction) throw new Error('savepoints require a transaction')
			const name = ident(opts?.name ?? `mon_sp_${++spSeq}`).sql
			db.exec(`SAVEPOINT ${name}`)
			try {
				const out = await fn(d)
				db.exec(`RELEASE SAVEPOINT ${name}`)
				return out
			} catch (err) {
				db.exec(`ROLLBACK TO SAVEPOINT ${name}; RELEASE SAVEPOINT ${name}`)
				throw err
			}
		},
	}
	return d
}
```

> Using `createTableDef` / `createRepo` with another SQL engine requires both a `Driver` and a matching `Dialect`.
