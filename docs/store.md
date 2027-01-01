# Repositories & Route Operations

`@musakui/mon/store` provides two programmatic layers on top of a `Driver` and `TableDef`:

- **`createRepo`** — typed, single-item and query primitives for application code.
- **`createOps`** — route-level CRUD operations.

## `createRepo({ sql, table })`

```js
import { createRepo } from '@musakui/mon/store'

const repo = createRepo({ sql: driver, table: projects })

const created = await repo.insert({ name: 'alpha' })
const item = await repo.get(created.id)
const updated = await repo.update(created.id, { status: 'done' })
const removed = await repo.delete(created.id) // boolean
```

### Reads

- `repo.get(id)` → `Item | null`
- `repo.list(query?, extra?)` → `Item[]`
- `repo.count(query?, extra?)` → `number` (ignores `limit`, `offset`, cursors)
- `repo.page(query?, extra?)` → `{ items, total?, next?, prev? }`
  - When `total: true` or `cursors: true` is set, runs the list, count, and neighbor probes in a single `{ readOnly: true }` snapshot transaction (reusing the active transaction if already inside one).

### Writes & transaction requirements

Multi-statement writes **require an active transaction** and throw if called outside one:

- `repo.insert(item)` — returns the stored `Item`. Requires a transaction if `item` writes any associations. For a `text` primary key, the key must be provided; for an `int` primary key, omitting it lets the database assign one.
- `repo.update(id, patch)` — returns the updated `Item` or `null` if not found. Provided fields only (`undefined` is ignored, `null` sets `NULL`). Changing the primary key throws `InputError` (repeating the same key is allowed). Requires a transaction if `patch` writes associations.
- `repo.delete(id)` — clears association rows (without deleting related items) and deletes the row. Returns `boolean`. Requires a transaction if the table defines any associations.
- `repo.upsert(item)` — always requires a transaction and a writable primary key (`readonly: true` PKs throw `InputError`).

### `upsert` semantics

`repo.upsert(item)` returns `{ id, outcome }` where `outcome` is `'inserted' | 'updated' | 'unchanged'`:

1. Attempts a conditional `UPDATE` touching only the provided fields (skipping columns whose values are unchanged via `distinctFrom`, and applying `jsonMerge` on `merge: true` fields).
2. If no row changed, checks whether the row exists:
   - Exists → `'unchanged'` (promoted to `'updated'` if provided associations changed).
   - Missing → runs `INSERT` with the item as given (so a brand-new item must satisfy `NOT NULL` constraints on its own) → `'inserted'`.
3. Omitted associations are left alone; provided associations replace the set; `[]` clears it.

This makes `upsert` well-suited for partial ingestion without clobbering columns omitted from the current payload.

### Caller-owned transactions (`.with(tx)`)

Bind one or more repositories (or `ops`) to a transaction you control:

```js
await driver.transaction(async (tx) => {
	const p = projects.with(tx)
	const a = audit.with(tx)

	const created = await p.insert({ name: 'alpha', tags: [1, 2] })
	await a.insert({ msg: `created ${created.id}` })
})
```

## `createOps({ sql, table })`

`createOps` wraps a repository for HTTP/RPC handlers:

- Accepts string IDs (parsed via `table.parse(table.pk, id)`).
- Automatically wraps multi-statement writes in a transaction (or a savepoint when called via `ops.with(tx)` inside an outer transaction).

```js
import { tag as sql } from '@musakui/mon'
import { createOps } from '@musakui/mon/store'

const ops = createOps({ sql: driver, table: projects })

// Single-resource operations (string id from URL params)
await ops.get('1')
await ops.update('1', { status: 'done' })
await ops.delete('1')

// Bulk writes (a single item is an array of one)
await ops.insert([{ name: 'alpha' }]) // { items: Item[] }
await ops.insert([{ name: 'alpha' }], { partial: true }) // { items: Settled<Item>[] }
await ops.upsert([{ id: 1, status: 'open' }]) // { items: Upserted[] }
await ops.upsert([{ id: 1, status: 'open' }], { partial: true })

// Paged list with optional trusted server-side scope
await ops.list({ limit: 20, total: true }, { where: sql`owner_id = ${userId}` })
```

### Atomic vs partial bulk writes

- **Default (`partial: false`)**: all-or-nothing inside one transaction (or savepoint). On the first failure, the whole batch rolls back and throws `ItemError(index, cause)`.
- **Opt-in (`partial: true`)**: each item runs in its own savepoint. Client and constraint errors (`4xx`) settle as `{ ok: false, status, error }` while valid items commit. Unexpected `5xx` errors still rethrow and abort the entire request.

## Error mapping (`describeError`)

`describeError(err, { dialect, onError })` maps thrown errors to safe HTTP `{ status, body }` payloads without leaking database error messages:

| Error                                          | Status | Body                             |
| ---------------------------------------------- | ------ | -------------------------------- |
| `InputError`                                   | `400`  | `{ error: err.message }`         |
| Dialect `'conflict'` (unique / PK violation)   | `409`  | `{ error: 'conflict' }`          |
| Dialect `'constraint'` (FK / NOT NULL / CHECK) | `422`  | `{ error: 'constraint failed' }` |
| Unexpected error (calls `onError?.(err)`)      | `500`  | `{ error: 'internal error' }`    |

When `err` is an `ItemError`, `body` also includes `index` (the 0-based position of the failing item in the bulk request).
