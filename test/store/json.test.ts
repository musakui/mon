import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { createDriver, createTagStore } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { createRepo } from '#/store/index.js'
import type { Driver } from '#/store/types.d.ts'

let db: DatabaseSync
let sql: ReturnType<typeof createTagStore>
let driver: Driver

beforeEach(() => {
	db = new DatabaseSync(':memory:')
	sql = createTagStore(db)
	driver = createDriver(sql)
	db.exec(`
		CREATE TABLE docs (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			meta TEXT,
			info TEXT NOT NULL DEFAULT '{}',
			prefs TEXT
		);
	`)
})

const make = () =>
	createTableDef({
		dialect: sqlite,
		name: 'docs',
		fields: {
			id: 'int',
			name: { type: 'text', filter: true },
			meta: { type: 'json', nullable: true, filter: true },
			info: { type: 'json', merge: true },
			prefs: { type: 'json', nullable: true, merge: true },
		},
	})

const makeRepo = () => createRepo({ sql: driver, table: make() })

const stored = (id: number, col = 'info') =>
	(db.prepare(`SELECT ${col} AS v FROM docs WHERE id = ?`).get(id) as { v: string | null }).v

describe('json write and read', () => {
	it('stores the minified text, and reads it back as a value', async () => {
		const repo = makeRepo()
		const item = await repo.insert({
			id: 1,
			name: 'a',
			meta: { list: [1, 'x', null, true], deep: { n: 1.5 } },
			info: { color: 'red' },
		})
		expect(item).toEqual({
			id: 1,
			name: 'a',
			meta: { list: [1, 'x', null, true], deep: { n: 1.5 } },
			info: { color: 'red' },
			prefs: null,
		})
		expect(stored(1, 'meta')).toBe('{"list":[1,"x",null,true],"deep":{"n":1.5}}')
		expect(stored(1, 'prefs')).toBeNull()
	})

	it('takes any JSON value, strings and arrays too', async () => {
		const repo = makeRepo()
		for (const v of ['text', 5, true, [1, 2], {}, 0, '']) {
			expect((await repo.insert({ id: 1, name: 'a', info: v as never })).info).toEqual(v)
			await repo.delete(1)
		}
	})

	it('treats null as SQL NULL for a nullable field, and refuses it otherwise', async () => {
		const repo = makeRepo()
		await repo.insert({ id: 1, name: 'a', meta: null })
		expect(stored(1, 'meta')).toBeNull()
		await expect(repo.insert({ id: 2, name: 'b', info: null as never })).rejects.toThrow(
			'must not be null',
		)
		expect((await repo.get(1))?.meta).toBeNull()
	})

	it('parses a computed field of json type, and leaves text alone', async () => {
		const t = createTableDef({
			dialect: sqlite,
			name: 'docs',
			fields: {
				id: 'int',
				name: 'text',
				tagged: { type: 'json', expr: sql.raw`json_array(name, 1)` },
			},
		})
		db.exec(`INSERT INTO docs (id, name) VALUES (1, '[not json]')`)
		const repo = createRepo({ sql: driver, table: t })
		expect(await repo.get(1)).toEqual({ id: 1, name: '[not json]', tagged: ['[not json]', 1] })
	})
})

describe('json filter', () => {
	it('filters a nullable field by null', async () => {
		const repo = makeRepo()
		await repo.insert({ id: 1, name: 'a', meta: { x: 1 } })
		await repo.insert({ id: 2, name: 'b' })
		const ids = async (not: boolean) =>
			(await repo.list({ filter: { op: 'null', s: 'meta', not }, order: [] })).map((i) => i.id)
		expect(await ids(false)).toEqual([2])
		expect(await ids(true)).toEqual([1])
	})

	it('filters and sorts by a path with a computed field', async () => {
		const t = createTableDef({
			dialect: sqlite,
			name: 'docs',
			fields: {
				id: 'int',
				name: 'text',
				info: { type: 'json', merge: true },
				color: {
					type: 'text',
					expr: sql.raw`json_extract(info, '$.color')`,
					filter: true,
					sortable: true,
				},
			},
		})
		const repo = createRepo({ sql: driver, table: t })
		await repo.insert({ id: 1, name: 'x', info: { color: 'red' } } as never)
		await repo.insert({ id: 2, name: 'y', info: { color: 'blue' } } as never)
		await repo.insert({ id: 3, name: 'z', info: {} } as never)
		expect(
			(await repo.list({ filter: { op: '=', s: 'color', v: 'red' } })).map((i) => i.id),
		).toEqual([1])
		expect((await repo.list({ order: [{ field: 'color' }] })).map((i) => i.id)).toEqual([3, 2, 1])
	})
})

describe('json update', () => {
	let repo: ReturnType<typeof makeRepo>
	beforeEach(async () => {
		repo = makeRepo()
		await repo.insert({
			id: 1,
			name: 'a',
			meta: { a: 1, b: 2 },
			info: { a: 1, b: 2, list: [1, 2], deep: { x: 1, y: 2 } },
		})
	})

	it('replaces a field that does not merge', async () => {
		expect((await repo.update(1, { meta: { c: 3 } }))?.meta).toEqual({ c: 3 })
		expect((await repo.update(1, { meta: null }))?.meta).toBeNull()
	})

	it('merges a merge field: objects merge, null removes a key, arrays replace', async () => {
		const out = await repo.update(1, {
			info: { b: null, c: 3, list: [9], deep: { y: null, z: 1 } },
		} as never)
		expect(out?.info).toEqual({ a: 1, c: 3, list: [9], deep: { x: 1, z: 1 } })
		// SQLite keeps the existing keys in place and appends the new ones
		expect(stored(1)).toBe('{"a":1,"list":[9],"deep":{"x":1,"z":1},"c":3}')
		// a value that is not an object replaces
		expect((await repo.update(1, { info: 'plain' }))?.info).toBe('plain')
		expect((await repo.update(1, { info: { a: 1 } }))?.info).toEqual({ a: 1 })
	})

	it('merges into a NULL column as if it were empty, and null clears it', async () => {
		expect((await repo.update(1, { prefs: { theme: 'dark' } }))?.prefs).toEqual({ theme: 'dark' })
		expect((await repo.update(1, { prefs: { size: 1 } }))?.prefs).toEqual({
			theme: 'dark',
			size: 1,
		})
		expect((await repo.update(1, { prefs: null }))?.prefs).toBeNull()
		expect(stored(1, 'prefs')).toBeNull()
	})

	it('updates a json field together with the others', async () => {
		const out = await repo.update(1, { name: 'b', info: { c: 3 }, meta: [1] })
		expect(out).toMatchObject({ name: 'b', meta: [1], info: { a: 1, b: 2, c: 3 } })
	})

	it('validates before it writes', async () => {
		await expect(repo.update(1, { info: { a: NaN } } as never)).rejects.toThrow('info must be JSON')
		expect((await repo.get(1))?.info).toMatchObject({ a: 1 })
	})
})

describe('json upsert', () => {
	let repo: ReturnType<typeof makeRepo>
	beforeEach(() => {
		repo = makeRepo()
	})
	const up = (item: object) => driver.transaction((tx) => repo.with(tx).upsert(item as never))

	it('inserts with the value as is, and merges into an existing item', async () => {
		expect(await up({ id: 1, name: 'a', info: { a: 1, gone: null } })).toEqual({
			id: 1,
			outcome: 'inserted',
		})
		// nulls are stored as sent when there is nothing to merge into
		expect((await repo.get(1))?.info).toEqual({ a: 1, gone: null })

		expect(await up({ id: 1, info: { b: 2, gone: null } })).toEqual({ id: 1, outcome: 'updated' })
		expect((await repo.get(1))?.info).toEqual({ a: 1, b: 2 })
	})

	it('reports unchanged when the merge changes nothing', async () => {
		await up({ id: 1, name: 'a', info: { a: 1 }, meta: { m: 1 } })
		expect(await up({ id: 1, info: { a: 1 } })).toEqual({ id: 1, outcome: 'unchanged' })
		expect(await up({ id: 1, info: {} })).toEqual({ id: 1, outcome: 'unchanged' })
		expect(await up({ id: 1, meta: { m: 1 } })).toEqual({ id: 1, outcome: 'unchanged' })
		expect(await up({ id: 1, meta: { m: 2 } })).toEqual({ id: 1, outcome: 'updated' })
		expect(await up({ id: 1, info: { a: 2 } })).toEqual({ id: 1, outcome: 'updated' })
	})
})
