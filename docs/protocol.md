# HTTP Protocol, OpenAPI & UI Metadata

`mon` defines a fixed HTTP protocol per table, ships framework-agnostic helpers to wire it up, and generates both OpenAPI documents (`createOpenApi`) and lightweight UI descriptors (`createMeta`) from the same `TableDef`.

## Routes

Every table is mounted under an optional `base` prefix (e.g. `/api/projects`):

| Method   | Path               | Operation                    | Notes                                                                 |
| -------- | ------------------ | ---------------------------- | --------------------------------------------------------------------- |
| `GET`    | `{base}/list`      | Query via URL parameters     | Returns `{ items, total?, next?, prev? }`                             |
| `QUERY`  | `{base}/list`      | Query via JSON body          | Same response; supports arbitrary nested `Condition` trees            |
| `POST`   | `{base}/list`      | Bulk insert (`ItemInsert[]`) | `201` with `{ items }`; `200` with settled items when `?partial=true` |
| `PUT`    | `{base}/list`      | Bulk upsert (`ItemUpsert[]`) | Omitted when PK is `readonly`. `200` with `{ items }`                 |
| `GET`    | `{base}/item/{id}` | Get one item                 | `200` item, or `404`                                                  |
| `PATCH`  | `{base}/item/{id}` | Partial update (`ItemInput`) | `200` updated item, or `404`                                          |
| `DELETE` | `{base}/item/{id}` | Delete item & its assocs     | `204`, or `404` (or `422` on FK constraint)                           |

### Bulk writes & `?partial=true`

`POST /list` and `PUT /list` accept JSON arrays only—a single insert or upsert is a 1-element array `[item]`.

- **Default (atomic):** runs in one transaction. On failure, rolls back and returns `400` / `409` / `422` with `{ error, index }`.
- **`?partial=true`:** settles each item in its own savepoint and returns `200` with:
  ```json
  {
  	"items": [
  		{ "ok": true, "value": { "id": 1, "name": "alpha" } },
  		{ "ok": false, "status": 409, "error": "conflict" }
  	]
  }
  ```
  Unexpected `500` errors still abort the entire request.

## URL query parameters (`GET /list`)

`queryFromParams(table, searchParams)` and `queryToParams(query)` convert between URL query strings and `SearchQuery` objects.

### Paging & metadata parameters

| Param              | Format                                                          | Example                        |
| ------------------ | --------------------------------------------------------------- | ------------------------------ |
| `limit`            | Non-negative integer                                            | `limit=25`                     |
| `offset`           | Non-negative integer                                            | `offset=50`                    |
| `order`            | Comma-separated fields; leading `-` is descending               | `order=-created_at,id`         |
| `total`            | `true` \| `false`                                               | `total=true`                   |
| `cursors`          | `true` \| `false`                                               | `cursors=true`                 |
| `after` / `before` | JSON-encoded `Cursor` object (or `null`)                        | `after={"id":10}`              |
| `filter`           | JSON-encoded `Condition` (combined via `and` with field params) | `filter={"op":"or","v":[...]}` |

### Field filter parameters

Any other parameter name is treated as a table field. A leading `!` negates prefixed terms (`!eq:x`, `!gt:5`, `!is:null`):

| Syntax                                 | Condition                 | Notes                                                     |
| -------------------------------------- | ------------------------- | --------------------------------------------------------- |
| `field=val`                            | `=` (or `has` for assocs) | Repeated bare params merge into `in` / `hasAny`           |
| `field=eq:val`                         | `=` (or `has`)            | Escape values that look like `op:val`; supports `!eq:val` |
| `field=ne:val`                         | `!=`                      | Null-safe                                                 |
| `field=gt:val` / `lt:` / `ge:` / `le:` | `>` / `<` / `>=` / `<=`   |                                                           |
| `field=li:pattern`                     | `like`                    | SQL `LIKE` pattern                                        |
| `field=is:null`                        | `null`                    | Use `!is:null` for `IS NOT NULL`                          |
| `field=in:v1&field=in:v2`              | `in`                      | One param per value                                       |
| `field=any:1&field=any:2`              | `hasAny`                  | Association contains any of the IDs                       |
| `field=all:1&field=all:2`              | `hasAll`                  | Association contains all of the IDs                       |

> If a table has a field whose name collides with a paging parameter (e.g. `limit` or `order`), filter it via `filter` JSON or `QUERY /list`.

## Wiring a handler

`@musakui/mon/store` exports Standard Schema v1 validators (`QuerySchema`, `FilterSchema`, `RecSchema`, `ManySchema`) plus `describeIssues` so you can validate JSON request bodies directly.

```js
import {
	createOps,
	describeError,
	describeIssues,
	ManySchema,
	QuerySchema,
	queryFromParams,
	RecSchema,
} from '@musakui/mon/store'
import { InputError } from '@musakui/mon/table'

async function readBody(req, schema) {
	let body
	try {
		body = await req.json()
	} catch {
		throw new InputError('invalid JSON body')
	}
	const res = schema['~standard'].validate(body)
	if ('issues' in res) throw new InputError(describeIssues(res.issues))
	return res.value
}

export function createHandler({ sql, table, base = '' }) {
	const prefix = base.replace(/\/+$/, '')
	const ops = createOps({ sql, table })
	const upsertable = !table.fields[table.pk].readonly

	return async (req) => {
		try {
			const url = new URL(req.url)
			const rest = url.pathname.slice(prefix.length)
			const partial = url.searchParams.get('partial') === 'true'

			if (rest === '/list') {
				if (req.method === 'GET') {
					return Response.json(await ops.list(queryFromParams(table, url.searchParams)))
				}
				if (req.method === 'QUERY') {
					return Response.json(await ops.list(await readBody(req, QuerySchema)))
				}
				if (req.method === 'POST') {
					const body = await readBody(req, ManySchema)
					return Response.json(await ops.insert(body, { partial }), {
						status: partial ? 200 : 201,
					})
				}
				if (req.method === 'PUT' && upsertable) {
					return Response.json(await ops.upsert(await readBody(req, ManySchema), { partial }))
				}
				return Response.json({ error: 'method not allowed' }, { status: 405 })
			}

			const match = /^\/item\/([^/]+)$/.exec(rest)
			if (match) {
				const id = decodeURIComponent(match[1])
				if (req.method === 'GET') {
					const found = await ops.get(id)
					return found
						? Response.json(found)
						: Response.json({ error: 'not found' }, { status: 404 })
				}
				if (req.method === 'PATCH') {
					const updated = await ops.update(id, await readBody(req, RecSchema))
					return updated
						? Response.json(updated)
						: Response.json({ error: 'not found' }, { status: 404 })
				}
				if (req.method === 'DELETE') {
					return (await ops.delete(id))
						? new Response(null, { status: 204 })
						: Response.json({ error: 'not found' }, { status: 404 })
				}
				return Response.json({ error: 'method not allowed' }, { status: 405 })
			}

			return Response.json({ error: 'not found' }, { status: 404 })
		} catch (err) {
			const { status, body } = describeError(err, { dialect: table.dialect })
			return Response.json(body, { status })
		}
	}
}
```

## Introspection: OpenAPI & UI Metadata

`mon` gives you two ways to advertise table capabilities to clients, both derived from the same `TableDef`:

- **`createOpenApi`** — full OpenAPI 3.2.0 document for API docs, contract testing, and external HTTP clients.
- **`createMeta`** — compact plain-JSON table descriptor designed for generic UIs and multi-table catalogs (no `$ref` resolution or schema parsing needed).

### `createOpenApi`

```js
import { createOpenApi } from '@musakui/mon/store'

const doc = createOpenApi({
	table: projects,
	base: '/api/projects',
	title: 'Projects',
	version: '1.0.0',
	required: ['name'],
	fields: {
		name: { title: 'Name' },
		status: { enum: ['open', 'closed'] },
	},
})
```

- Derives `Item`, `ItemInput`, `ItemInsert`, `ItemUpsert` (omitted when PK is `readonly`), `PartialItems`, `PartialUpserts`, `UpsertResult`, `Condition`, `Cursor`, `Query`, `ListResult`, and `Error`.
- `Condition.oneOf` mirrors each field's exact allowed filter operators; `Query.order` lists only sortable fields; `maxItems` reflects `table.limits.maxBulk` and `table.limits.maxList`.
- Accepts `document` to attach `servers`, `security`, or extra `components` without overwriting generated paths or schemas.

> Note: `createOpenApi` emits OpenAPI `3.2.0` with the HTTP `QUERY` operation. Browser UIs can always query via `GET /list` (with field params or `?filter=<json>`) if proxies or tooling do not yet support `QUERY`.

### `createMeta` & multi-table catalogs

`createMeta` produces a small, flat JSON object describing everything a generic table/filter/form UI needs:

```js
import { createMeta } from '@musakui/mon/store'

const projectsMeta = createMeta({
	table: projects,
	base: '/api/projects',
	title: 'Projects',
	label: 'name',
	required: ['name'],
	fields: {
		name: { title: 'Name', placeholder: 'Project name' },
		status: { widget: 'select', options: ['open', 'closed'] },
	},
})
```

Output shape (`TableMeta`):

```json
{
	"name": "projects",
	"base": "/api/projects",
	"title": "Projects",
	"pk": "id",
	"label": "name",
	"actions": ["list", "get", "insert", "upsert", "update", "delete"],
	"limits": {
		"maxDepth": 5,
		"maxConditions": 50,
		"maxList": 1000,
		"maxBulk": 1000,
		"maxLimit": 1000,
		"defaultLimit": 100,
		"maxJson": 1000000,
		"maxBlob": 1000000
	},
	"fields": {
		"id": {
			"kind": "column",
			"type": "int",
			"nullable": false,
			"readonly": false,
			"sortable": true,
			"filter": ["=", "!=", "<", ">", "<=", ">=", "in"]
		},
		"name": {
			"kind": "column",
			"type": "text",
			"nullable": false,
			"readonly": false,
			"sortable": true,
			"filter": ["=", "like"],
			"required": true,
			"title": "Name",
			"placeholder": "Project name"
		},
		"tags": {
			"kind": "assoc",
			"type": "int",
			"nullable": false,
			"readonly": false,
			"sortable": false,
			"filter": ["has", "hasAny", "hasAll"],
			"resource": "tags"
		}
	}
}
```

#### Driving a generic UI

Serve a multi-table catalog from a single endpoint (e.g. `GET /api/meta`):

```js
const catalog = {
	projects: createMeta({
		table: projects,
		base: '/api/projects',
		label: 'name',
		required: ['name'],
	}),
	tags: createMeta({ table: tags, base: '/api/tags', label: 'name', required: ['name'] }),
	users: createMeta({ table: users, base: '/api/users', label: 'name', actions: ['list', 'get'] }),
}
```

From that single JSON response, a generic UI can determine:

- **Columns & sorting:** `fields` keys, types, nullability, and `field.sortable`.
- **Filter builder:** exact operators per column (`field.filter`) and query limits (`limits`).
- **Forms & permissions:** `actions` (can be narrowed per user/role), `!field.readonly`, `field.required` (plus `key === pk && field.type === 'text'` on insert), and `field.merge` for merge-patch JSON editors.
- **Multi-tag & FK pickers:** when `field.resource` is set, resolve `catalog[field.resource]` to get the target's `base` URL, `pk`, and `label` display field (`kind === 'assoc'` → multi-select array; `kind === 'column'` → single-select).

If you serve both OpenAPI and `createMeta`, you can share one config object (`{ table, base, title, required, fields }`) across both calls.
