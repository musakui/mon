import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { createDriver } from '#/node/index.js'
import { createOps } from '#/store/index.js'
import type { Driver } from '#/store/types.d.ts'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { createHandler } from '../handler.js'
import { open } from '../fields.js'
import { createDb } from '../fixtures.js'

let db: DatabaseSync
let handle: ReturnType<typeof createHandler>
let unexpected: unknown[]

type Res = Omit<Response, 'json'> & { json(): Promise<any> }

const json = (method: string, path: string, body?: unknown) =>
	handle(
		new Request(`http://x${path}`, {
			method,
			headers: { 'content-type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	) as Promise<Res>

const get = (path: string) => handle(new Request(`http://x${path}`)) as Promise<Res>

/** Response of a handler that returned JSON (or nothing) */
const read = async (res: Response) => (res.status === 204 ? null : ((await res.json()) as any))

beforeEach(() => {
	unexpected = []
	db = createDb('INSERT INTO tags VALUES (1), (2), (3);')
	handle = createHandler({
		sql: createDriver(db),
		table: createTableDef({
			dialect: sqlite,
			name: 'projects',
			fields: {
				id: open('int'),
				name: open('text'),
				status: open({ type: 'text', nullable: true }),
				tags: open({ type: 'int', assoc: ['project_tags', 'project_id', 'tag_id'] }),
			},
		}),
		onError: (e) => unexpected.push(e),
	})
})

const seed = () =>
	json('PUT', '/list', [
		{ id: 1, name: 'alpha', status: 'open', tags: [1, 2] },
		{ id: 2, name: 'beta', status: 'closed', tags: [2] },
		{ id: 3, name: 'gamma', status: 'open' },
	])

describe('routing', () => {
	it('answers unknown paths with 404 and wrong methods with 405 and Allow', async () => {
		expect((await get('/nope')).status).toBe(404)
		expect((await get('/item/1/x')).status).toBe(404)
		const res = await json('DELETE', '/list')
		expect(res.status).toBe(405)
		expect(res.headers.get('allow')).toBe('GET, QUERY, POST, PUT')
		expect((await json('POST', '/item/1', {})).status).toBe(405)
	})

	it('can be mounted under a base path', async () => {
		const h = createHandler({
			sql: createDriver(db),
			table: createTableDef({ dialect: sqlite, name: 'tags', fields: { id: 'int' } }),
			base: '/api/tags/',
		})
		const res = await h(new Request('http://x/api/tags/item/1'))
		expect(await res.json()).toEqual({ id: 1 })
		expect((await h(new Request('http://x/item/1'))).status).toBe(404)
		expect((await h(new Request('http://x/api/tagsx/item/1'))).status).toBe(404)
	})
})

describe('insert and retrieve', () => {
	it('inserts one item as an array of one (201) and retrieves it', async () => {
		const res = await json('POST', '/list', [{ id: 1, name: 'alpha', tags: [2, 1] }])
		expect(res.status).toBe(201)
		const [item] = (await res.json()).items
		expect(item).toMatchObject({ id: 1, name: 'alpha', status: null })
		expect(item.tags.toSorted()).toEqual([1, 2])
		expect(await (await get('/item/1')).json()).toEqual(item)
	})

	it('inserts an array in one transaction', async () => {
		const res = await json('POST', '/list', [
			{ id: 1, name: 'a' },
			{ id: 2, name: 'b' },
		])
		expect(res.status).toBe(201)
		expect((await res.json()).items.map((i: any) => i.id)).toEqual([1, 2])
	})

	it('reports the failing item and rolls everything back', async () => {
		const res = await json('POST', '/list', [
			{ id: 1, name: 'a' },
			{ id: 2, name: 'a' },
		])
		expect(res.status).toBe(409)
		expect(await res.json()).toEqual({ error: 'conflict', index: 1 })
		expect((await get('/item/1')).status).toBe(404)
	})

	it('reports invalid input of an item with its index', async () => {
		const res = await json('POST', '/list', [
			{ id: 1, name: 'a' },
			{ id: 2, bogus: 1 },
		])
		expect(res.status).toBe(400)
		expect(await res.json()).toMatchObject({ index: 1 })
	})

	it('limits the size of bulk requests', async () => {
		const h = createHandler({
			sql: createDriver(db),
			table: createTableDef({
				dialect: sqlite,
				name: 'tags',
				fields: { id: 'int' },
				limits: { maxBulk: 2 },
			}),
		})
		const req = (body: unknown) =>
			new Request('http://x/list', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
			})
		expect((await h(req([{ id: 10 }, { id: 11 }]))).status).toBe(200)
		expect((await h(req([{ id: 12 }, { id: 13 }, { id: 14 }]))).status).toBe(400)
	})
})

describe('upsert', () => {
	it('returns outcomes and keeps provided-only semantics for partial items', async () => {
		const first = await json('PUT', '/list', [{ id: 1, name: 'alpha', status: 'open' }])
		expect(await first.json()).toEqual({ items: [{ id: 1, outcome: 'inserted' }] })

		const res = await json('PUT', '/list', [
			{ id: 1, name: 'alpha' },
			{ id: 1, status: 'closed' },
			{ id: 2, name: 'beta' },
		])
		expect(await res.json()).toEqual({
			items: [
				{ id: 1, outcome: 'unchanged' },
				{ id: 1, outcome: 'updated' },
				{ id: 2, outcome: 'inserted' },
			],
		})
		expect(await (await get('/item/1')).json()).toMatchObject({ name: 'alpha', status: 'closed' })
	})

	it('answers an item that cannot be inserted with 422 and its index', async () => {
		const res = await json('PUT', '/list', [{ id: 1, name: 'a' }, { id: 2 }])
		expect(res.status).toBe(422)
		expect(await res.json()).toEqual({ error: 'constraint failed', index: 1 })
		expect((await get('/item/1')).status).toBe(404)
	})

	it('answers an unknown related id with 422 without database details', async () => {
		const item = [{ id: 1, name: 'a', tags: [99] }]
		const res = await json('PUT', '/list', item)
		expect(res.status).toBe(422)
		expect(await res.json()).toEqual({ error: 'constraint failed', index: 0 })
		// with partial=true it settles as the result of the item
		const settled = await json('PUT', '/list?partial=true', item)
		expect(settled.status).toBe(200)
		expect(await settled.json()).toEqual({
			items: [{ ok: false, status: 422, error: 'constraint failed' }],
		})
	})
})

describe('patch and delete', () => {
	beforeEach(async () => {
		await seed()
	})

	it('patches provided fields only', async () => {
		const res = await json('PATCH', '/item/3', { status: null, tags: [3] })
		expect(await res.json()).toEqual({ id: 3, name: 'gamma', status: null, tags: [3] })
		expect((await json('PATCH', '/item/99', { name: 'x' })).status).toBe(404)
		expect((await json('PATCH', '/item/3', { id: 4 })).status).toBe(400)
	})

	it('deletes with 204, then 404', async () => {
		expect((await json('DELETE', '/item/1')).status).toBe(204)
		expect((await get('/item/1')).status).toBe(404)
		expect((await json('DELETE', '/item/1')).status).toBe(404)
	})

	it('rejects ids that are not of the key type', async () => {
		for (const id of ['abc', '1.5', '%E0%A4%A', '']) {
			const res = await get(`/item/${id}`)
			expect([400, 404]).toContain(res.status)
		}
		expect((await get('/item/abc')).status).toBe(400)
		expect((await get('/item/%E0%A4%A')).status).toBe(400)
	})

	it('skips transactions for empty writes and single-item writes on tables without associations', async () => {
		const raw = createDriver(db)
		let txCalls = 0
		const spy: Driver = {
			get: (f) => raw.get(f),
			all: (f) => raw.all(f),
			run: (f) => raw.run(f),
			savepoint: (fn, opts) => raw.savepoint(fn, opts),
			get isTransaction() {
				return raw.isTransaction
			},
			transaction(fn, opts) {
				txCalls++
				return raw.transaction(fn, opts)
			},
		}
		const ops = createOps({
			sql: spy,
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: {
					id: open('int'),
					name: open('text'),
					status: open({ type: 'text', nullable: true }),
				},
			}),
		})
		expect(await ops.insert([])).toEqual({ items: [] })
		expect(await ops.upsert([])).toEqual({ items: [] })
		expect(await ops.insert([{ id: 10, name: 'solo' }])).toEqual({
			items: [{ id: 10, name: 'solo', status: null }],
		})
		expect(await ops.update('3', { name: 'renamed' })).toMatchObject({ id: 3, name: 'renamed' })
		expect(await ops.delete('3')).toBe(true)
		expect(txCalls).toBe(0)
	})
})

describe('bodies', () => {
	it('requires JSON', async () => {
		const bad = await handle(
			new Request('http://x/list', {
				method: 'POST',
				headers: { 'content-type': 'application/json; charset=utf-8' },
				body: '{nope',
			}),
		)
		expect(bad.status).toBe(400)
		// the shape is checked by the schemas, before anything is written
		for (const body of [null, 5, 'x', [null], [5], [[]]]) {
			for (const query of ['', '?partial=true']) {
				const res = await json('POST', `/list${query}`, body)
				expect([JSON.stringify(body), query, res.status]).toEqual([
					JSON.stringify(body),
					query,
					400,
				])
			}
		}
		expect(unexpected).toEqual([])
	})

	it('reports unexpected errors as a generic 500 and calls onError', async () => {
		db.exec('DROP TABLE projects')
		const res = await get('/item/1')
		expect(res.status).toBe(500)
		expect(await read(res)).toEqual({ error: 'internal error' })
		expect(unexpected).toHaveLength(1)
	})
})

describe('json fields', () => {
	let handleDocs: ReturnType<typeof createHandler>

	beforeEach(() => {
		const docs = new DatabaseSync(':memory:')
		docs.exec(`
			CREATE TABLE docs (
				id INTEGER PRIMARY KEY,
				name TEXT NOT NULL,
				meta TEXT,
				info TEXT NOT NULL DEFAULT '{}',
				prefs TEXT
			);
		`)
		handleDocs = createHandler({
			sql: createDriver(docs),
			table: createTableDef({
				dialect: sqlite,
				name: 'docs',
				fields: {
					id: 'int',
					name: { type: 'text', filter: true },
					meta: { type: 'json', nullable: true, filter: true },
					info: { type: 'json', merge: true },
					prefs: { type: 'json', nullable: true, merge: true },
				},
			}),
		})
	})

	const call = async (method: string, path: string, body?: unknown) => {
		const res = await handleDocs(
			new Request(`http://x${path}`, {
				method,
				headers: { 'content-type': 'application/json' },
				body: body === undefined ? undefined : JSON.stringify(body),
			}),
		)
		return { status: res.status, body: await read(res) }
	}

	it('round-trips values, merges on PATCH, and answers 400 for bad ones', async () => {
		const created = await call('POST', '/list', [{ id: 1, name: 'a', info: { a: 1 }, meta: [1] }])
		expect(created.status).toBe(201)
		expect(created.body.items[0]).toMatchObject({ info: { a: 1 }, meta: [1], prefs: null })

		const patched = await call('PATCH', '/item/1', { info: { b: 2 }, meta: { replaced: true } })
		expect(patched.body).toMatchObject({ info: { a: 1, b: 2 }, meta: { replaced: true } })

		expect((await call('PATCH', '/item/1', { info: null })).status).toBe(400)
		// a number that is too large for JSON text comes from outside, e.g. Infinity cannot be sent
		expect((await call('GET', '/list?meta=is:null')).body.items).toEqual([])
		expect((await call('GET', '/list?info=x')).status).toBe(400)
		expect((await call('GET', '/list?order=info')).status).toBe(400)
	})

	it('merges items of a bulk upsert and keeps partial results per item', async () => {
		await call('POST', '/list', [
			{ id: 1, name: 'a', info: { a: 1 } },
			{ id: 2, name: 'b', info: { a: 2 } },
		])
		const res = await call('PUT', '/list?partial=true', [
			{ id: 1, info: { b: 1 } },
			{ id: 2, info: null },
		])
		expect(res.body.items[0]).toEqual({ ok: true, value: { id: 1, outcome: 'updated' } })
		expect(res.body.items[1]).toEqual({ ok: false, status: 400, error: 'info must not be null' })
		expect((await call('GET', '/item/1')).body).toMatchObject({ info: { a: 1, b: 1 } })
	})
})
