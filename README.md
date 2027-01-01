# mon

> Layered SQL query, table, CRUD, and API metadata utilities for SQLite.

[![npm](https://img.shields.io/npm/v/@musakui/mon.svg)](https://www.npmjs.com/package/@musakui/mon)

> **Experimental:** APIs are still evolving.

`mon` is organized as independent layers—use only the tagged SQL fragments, or stack table definitions, repositories, route operations, OpenAPI, and UI metadata on top.

## Install

```sh
npm install @musakui/mon
```

## Entrypoints

| Import                | Purpose                                                                                                | Docs                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `@musakui/mon`        | Parameterized `SqlFragment` tagged templates and SQL combinators                                       | [SQL & Drivers](docs/sql.md)                                         |
| `@musakui/mon/sqlite` | SQLite dialect & DML helpers (`insertInto`, `updateSet`, `deleteFrom`, `onConflict`, `jsonMerge`)      | [SQL & Drivers](docs/sql.md)                                         |
| `@musakui/mon/node`   | `node:sqlite` statement cache (`createTagStore`), sync tx helpers, and async `Driver` (`createDriver`) | [SQL & Drivers](docs/sql.md)                                         |
| `@musakui/mon/table`  | Safe table definitions (`createTableDef`), filter AST, sorting, keyset paging, limits                  | [Tables & Queries](docs/table.md)                                    |
| `@musakui/mon/store`  | `createRepo`, `createOps`, URL query params, Standard Schemas, `createOpenApi`, `createMeta`           | [Store](docs/store.md), [HTTP Protocol & Metadata](docs/protocol.md) |

## Quick example

```js
import { Database } from 'node:sqlite' // `DatabaseSync` before v26
import { createDriver } from '@musakui/mon/node'
import * as sqlite from '@musakui/mon/sqlite'
import { createTableDef } from '@musakui/mon/table'
import { createMeta, createOpenApi, createOps } from '@musakui/mon/store'

const db = new Database(':memory:')
db.exec(`
	CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
	CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, status TEXT);
	CREATE TABLE project_tags (project_id INTEGER, tag_id INTEGER, PRIMARY KEY (project_id, tag_id));
`)

const projects = createTableDef({
	dialect: sqlite,
	name: 'projects',
	fields: {
		id: { type: 'int', sortable: true, filter: true },
		name: { type: 'text', sortable: true, filter: ['=', 'like'] },
		status: { type: 'text', nullable: true, filter: ['=', 'null'] },
		tags: {
			type: 'int',
			assoc: ['project_tags', 'project_id', 'tag_id'],
			filter: true,
			resource: 'tags',
		},
	},
})

const ops = createOps({ sql: createDriver(db), table: projects })

await ops.insert([{ id: 1, name: 'alpha', status: 'open' }])
await ops.upsert([
	{ id: 1, status: 'done' },
	{ id: 2, name: 'beta' },
])
const page = await ops.list({
	filter: { op: '=', s: 'status', v: 'done' },
	order: [{ field: 'name' }],
	total: true,
	cursors: true,
})

// Machine-readable contracts derived from the same table definition
const openapi = createOpenApi({ table: projects, base: '/api/projects', required: ['name'] })
const meta = createMeta({
	table: projects,
	base: '/api/projects',
	label: 'name',
	required: ['name'],
})
```

## Documentation

- [SQL Fragments, Dialects & Drivers](docs/sql.md)
- [Tables, Filters & Keyset Paging](docs/table.md)
- [Repositories & Route Operations](docs/store.md)
- [HTTP Protocol, OpenAPI & UI Metadata](docs/protocol.md)
