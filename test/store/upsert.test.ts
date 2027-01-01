import { describe, it, expect, beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'

import { createDriver } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { InputError } from '#/table/index.js'
import { createRepo } from '#/store/index.js'
import type { Driver } from '#/store/types.d.ts'
import { open } from '../fields.js'
import { createDb } from '../fixtures.js'

let db: DatabaseSync
let driver: Driver
let projects: ReturnType<typeof createRepo<any>>

const EXTRA = `
	INSERT INTO tags VALUES (1), (2), (3), (4);
	INSERT INTO users VALUES (1), (2);
`

beforeEach(() => {
	db = createDb(EXTRA)
	driver = createDriver(db)

	projects = createRepo({
		sql: driver,
		table: createTableDef({
			dialect: sqlite,
			name: 'projects',
			fields: {
				id: open('int'),
				name: open('text'),
				status: open({ type: 'text', nullable: true }),
				tags: open({ type: 'int', assoc: ['project_tags', 'project_id', 'tag_id'] }),
				members: open({ type: 'int', assoc: ['project_members', 'project_id', 'user_id'] }),
			},
		}),
	})
})

const sorted = (a: number[]) => [...a].sort()

describe('upsert', () => {
	const upsertAll = (items: object[]) =>
		driver.transaction(async (tx) => {
			const r = projects.with(tx)
			const out = []
			for (const i of items) out.push(await r.upsert(i as any))
			return out
		})
	const outcomes = async (items: object[]) => (await upsertAll(items)).map((r) => r.outcome)

	it('inserts, updates and reports unchanged', async () => {
		expect(await outcomes([{ id: 1, name: 'alpha' }])).toEqual(['inserted'])
		expect(await outcomes([{ id: 1, name: 'alpha' }])).toEqual(['unchanged'])
		expect(await outcomes([{ id: 1, name: 'renamed' }])).toEqual(['updated'])
		expect(await projects.get(1)).toMatchObject({ name: 'renamed' })
		expect(await upsertAll([{ id: 7, name: 'seven' }])).toEqual([{ id: 7, outcome: 'inserted' }])
	})

	it('a partial item only touches the provided fields, even for required columns', async () => {
		await upsertAll([{ id: 1, name: 'alpha', status: 'open', tags: [1, 2], members: [1] }])
		// no name (NOT NULL, no default), no associations
		expect(await outcomes([{ id: 1, status: 'done' }])).toEqual(['updated'])
		expect(await projects.get(1)).toMatchObject({ name: 'alpha', status: 'done', tags: [1, 2] })
		expect(await outcomes([{ id: 1, status: 'done' }])).toEqual(['unchanged'])
		// null is a value
		expect(await outcomes([{ id: 1, status: null }])).toEqual(['updated'])
		expect((await projects.get(1))?.status).toBeNull()
	})

	it('a new item must be insertable as given, and the whole batch rolls back otherwise', async () => {
		await expect(
			upsertAll([
				{ id: 1, name: 'alpha' },
				{ id: 2, status: 'x' }, // new, no name
			]),
		).rejects.toThrow(/NOT NULL/)
		expect(await projects.count()).toBe(0)
	})

	it('omitted associations are unchanged; provided ones are replaced; [] clears', async () => {
		await upsertAll([{ id: 1, name: 'a', tags: [1, 2] }])
		expect(await outcomes([{ id: 1, name: 'a' }])).toEqual(['unchanged'])
		expect(sorted((await projects.get(1))!.tags)).toEqual([1, 2])
		expect(await outcomes([{ id: 1, tags: [2, 1, 1] }])).toEqual(['unchanged']) // same set
		expect(await outcomes([{ id: 1, tags: [2, 3] }])).toEqual(['updated'])
		expect(sorted((await projects.get(1))!.tags)).toEqual([2, 3])
		expect(await outcomes([{ id: 1, tags: [] }])).toEqual(['updated'])
		expect((await projects.get(1))!.tags).toEqual([])
	})

	it('items with different columns can be mixed in one batch', async () => {
		const r = await outcomes([
			{ id: 1, name: 'a' },
			{ id: 2, name: 'b', status: 'open' },
			{ id: 1, status: 'done' }, // same id again: later values win
			{ id: 3, name: 'c', tags: [1] },
		])
		expect(r).toEqual(['inserted', 'inserted', 'updated', 'inserted'])
		expect(await projects.get(1)).toMatchObject({ name: 'a', status: 'done' })
	})

	it('does not hide other constraint failures, and rolls back', async () => {
		await upsertAll([{ id: 1, name: 'alpha' }])
		await expect(
			upsertAll([
				{ id: 2, name: 'beta' },
				{ id: 3, name: 'alpha' }, // unique name
			]),
		).rejects.toThrow(/UNIQUE/)
		expect(await projects.count()).toBe(1)
		// an update that collides
		await expect(
			upsertAll([
				{ id: 1, name: 'beta' },
				{ id: 2, name: 'beta' },
			]),
		).rejects.toThrow(/UNIQUE/)
		expect((await projects.get(1))?.name).toBe('alpha')
	})

	it('a foreign key failure in an association rolls back the batch', async () => {
		await expect(
			upsertAll([
				{ id: 1, name: 'a' },
				{ id: 2, name: 'b', tags: [99] },
			]),
		).rejects.toThrow(/FOREIGN KEY/)
		expect(await projects.count()).toBe(0)
	})

	it('requires the key, a valid key type and a transaction', async () => {
		await expect(upsertAll([{ name: 'x' }])).rejects.toThrow(InputError)
		await expect(upsertAll([{ id: null, name: 'x' }])).rejects.toThrow(InputError)
		await expect(upsertAll([{ id: '1', name: 'x' }])).rejects.toThrow(InputError)
		await expect(projects.upsert({ id: 1, name: 'x' })).rejects.toThrow(/transaction/)

		const ro = createRepo({
			sql: driver,
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: { id: { type: 'int', readonly: true }, name: 'text' },
			}),
		})
		await expect(
			driver.transaction((tx) => ro.with(tx).upsert({ id: 1, name: 'x' })),
		).rejects.toThrow(InputError)
	})

	it('works with text keys', async () => {
		db.exec('CREATE TABLE skus (code TEXT PRIMARY KEY, title TEXT, stock INTEGER)')
		const skus = createRepo({
			sql: driver,
			table: createTableDef({
				dialect: sqlite,
				name: 'skus',
				pk: 'code',
				fields: { code: 'text', title: 'text', stock: 'int' },
			}),
		})
		const r = await driver.transaction(async (tx) => {
			const s = skus.with(tx)
			return [
				await s.upsert({ code: '01', title: 'a' }),
				await s.upsert({ code: '1', stock: 3 }),
				await s.upsert({ code: '01', stock: 5 }),
			]
		})
		expect(r.map((x) => x.outcome)).toEqual(['inserted', 'inserted', 'updated'])
		expect(await skus.get('01')).toEqual({ code: '01', title: 'a', stock: 5 })
		await expect(
			driver.transaction((tx) => skus.with(tx).upsert({ code: 1 as any })),
		).rejects.toThrow(InputError)
	})

	it('scraper: a list page then a detail page for the same items', async () => {
		db.exec(`CREATE TABLE listings (
			id INTEGER PRIMARY KEY, title TEXT NOT NULL, price REAL,
			description TEXT, seen INTEGER NOT NULL DEFAULT 0
		)`)
		const listings = createRepo({
			sql: driver,
			table: createTableDef({
				dialect: sqlite,
				name: 'listings',
				fields: {
					id: open('int'),
					title: open('text'),
					price: open('real'),
					description: open({ type: 'text', nullable: true }),
					seen: open('int'),
				},
			}),
		})
		const page = (items: object[]) =>
			driver.transaction(async (tx) => {
				const l = listings.with(tx)
				const out = []
				for (const i of items) out.push(await l.upsert(i))
				return out
			})

		// page 1: list pages only carry id, title and price
		const first = await page([
			{ id: 1, title: 'one', price: 9.5 },
			{ id: 2, title: 'two', price: 20 },
		])
		expect(first.map((r) => r.outcome)).toEqual(['inserted', 'inserted'])

		// detail page for item 1 adds a description, without a title or price
		expect((await page([{ id: 1, description: 'long text' }])).map((r) => r.outcome)).toEqual([
			'updated',
		])

		// the list page is scraped again: price changed for 2, 1 is as before; 3 is new
		const again = await page([
			{ id: 1, title: 'one', price: 9.5 },
			{ id: 2, title: 'two', price: 18 },
			{ id: 3, title: 'three', price: 5 },
		])
		expect(again.map((r) => `${r.id}:${r.outcome}`)).toEqual([
			'1:unchanged',
			'2:updated',
			'3:inserted',
		])

		// detail data survives re-scraping the list, and new items still lack it
		expect(await listings.get(1)).toEqual({
			id: 1,
			title: 'one',
			price: 9.5,
			description: 'long text',
			seen: 0,
		})
		expect(
			(await listings.list({ filter: { op: 'null', s: 'description' } })).map((l) => l.id),
		).toEqual([2, 3])
	})
})
