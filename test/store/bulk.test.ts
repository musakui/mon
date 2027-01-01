import { describe, it, expect, beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'

import { createDriver } from '#/node/index.js'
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

describe('partial writes', () => {
	beforeEach(async () => {
		await seed()
	})

	const names = async () =>
		(await (await get('/list?order=id')).json()).items.map((i: any) => `${i.id}:${i.name}`)

	it('settles each inserted item on its own and keeps the ones that succeed', async () => {
		const res = await json('POST', '/list?partial=true', [
			{ id: 10, name: 'ok', tags: [1] },
			{ id: 11, name: 'alpha' },
			{ id: 12, name: 'bad-tag', tags: [99] },
			{ id: 13, name: 5 },
			{ id: 14, name: 'fine' },
		])
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			items: [
				{ ok: true, value: { id: 10, name: 'ok', status: null, tags: [1] } },
				{ ok: false, status: 409, error: 'conflict' },
				{ ok: false, status: 422, error: 'constraint failed' },
				{ ok: false, status: 400, error: 'name must be text' },
				{ ok: true, value: { id: 14, name: 'fine', status: null, tags: [] } },
			],
		})
		// the item that failed on its tag left no row behind
		expect(await names()).toEqual(['1:alpha', '2:beta', '3:gamma', '10:ok', '14:fine'])
		expect(unexpected).toEqual([])
	})

	it('settles upserts the same way', async () => {
		const up = await json('PUT', '/list?partial=true', [
			{ id: 1, status: 'new' },
			{ id: 20, name: 'beta' },
			{ id: 21, name: 'upserted' },
			{ name: 'no key' },
		])
		expect(up.status).toBe(200)
		expect(await up.json()).toEqual({
			items: [
				{ ok: true, value: { id: 1, outcome: 'updated' } },
				{ ok: false, status: 409, error: 'conflict' },
				{ ok: true, value: { id: 21, outcome: 'inserted' } },
				{ ok: false, status: 400, error: expect.any(String) },
			],
		})
		expect((await (await get('/item/1')).json()).status).toBe('new')
		expect((await (await get('/item/2')).json()).name).toBe('beta')
	})

	it('can fail every item, and keeps the order of an empty array', async () => {
		const res = await json('POST', '/list?partial=true', [
			{ id: 1, name: 'x' },
			{ id: 2, name: 'y' },
		])
		expect(res.status).toBe(200)
		expect((await res.json()).items.map((i: any) => i.status)).toEqual([409, 409])
		expect(await (await json('POST', '/list?partial=true', [])).json()).toEqual({ items: [] })
		expect(await names()).toEqual(['1:alpha', '2:beta', '3:gamma'])
	})

	it('takes arrays only: one item is an array of one, atomic by default and settled with partial=true', async () => {
		const alone = await json('POST', '/list', { id: 10, name: 'solo' })
		expect(alone.status).toBe(400)
		expect(await alone.json()).toEqual({ error: 'must be an array' })

		const one = await json('POST', '/list', [{ id: 10, name: 'solo' }])
		expect(one.status).toBe(201)
		expect(await one.json()).toMatchObject({
			items: [{ id: 10, name: 'solo' }],
		})
		// by default a failing item fails the request; with partial=true it settles as a result
		expect((await json('POST', '/list', [{ id: 10, name: 'again' }])).status).toBe(409)
		const again = await json('POST', '/list?partial=true', [{ id: 10, name: 'again' }])
		expect(again.status).toBe(200)
		expect((await again.json()).items).toEqual([{ ok: false, status: 409, error: 'conflict' }])

		const all = await json('POST', '/list', [
			{ id: 11, name: 'a' },
			{ id: 12, name: 'alpha' },
		])
		expect(all.status).toBe(409)
		expect(await names()).not.toContain('11:a')
	})

	it('still limits the size of the request', async () => {
		const small = createHandler({
			sql: createDriver(db),
			table: createTableDef({
				dialect: sqlite,
				name: 'tags',
				fields: { id: 'int' },
				limits: { maxBulk: 2 },
			}),
		})
		const res = await small(
			new Request('http://x/list?partial=true', {
				method: 'POST',
				body: JSON.stringify([{ id: 7 }, { id: 8 }, { id: 9 }]),
			}),
		)
		expect(res.status).toBe(400)
	})

	it('aborts the whole request on an unexpected error', async () => {
		db.exec(`
			CREATE TRIGGER boom BEFORE INSERT ON projects WHEN NEW.name = 'boom'
			BEGIN SELECT abs(-9223372036854775807 - 1); END; -- integer overflow, not a constraint
		`)
		const res = await json('POST', '/list?partial=true', [
			{ id: 10, name: 'ok' },
			{ id: 11, name: 'boom' },
		])
		expect(res.status).toBe(500)
		expect(await res.json()).toEqual({ error: 'internal error', index: 1 })
		expect(unexpected).toHaveLength(1)
		expect(await names()).toEqual(['1:alpha', '2:beta', '3:gamma'])
	})
})
