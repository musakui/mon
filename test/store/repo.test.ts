import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { createDriver, createTagStore } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { InputError } from '#/table/index.js'
import type { Condition, QueryOpts } from '#/table/types.d.ts'
import { createOps, createRepo } from '#/store/index.js'
import { ItemError } from '#/store/error.js'
import type { Driver } from '#/store/types.d.ts'
import { open } from '../fields.js'
import { createDb } from '../fixtures.js'

let db: DatabaseSync
let sql: ReturnType<typeof createTagStore>
let driver: Driver
let projects: ReturnType<typeof createRepo<any>>
let audit: ReturnType<typeof createRepo>

const EXTRA = `
	CREATE TABLE audit (id INTEGER PRIMARY KEY, msg TEXT NOT NULL);
	INSERT INTO tags VALUES (1), (2), (3), (4);
	INSERT INTO users VALUES (1), (2);
`

beforeEach(() => {
	db = createDb(EXTRA)
	sql = createTagStore(db)
	driver = createDriver(sql)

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
	audit = createRepo({
		sql: driver,
		table: createTableDef({ dialect: sqlite, name: 'audit', fields: { id: 'int', msg: 'text' } }),
	})
})

const sorted = (a: number[]) => [...a].sort()

describe('insert / get', () => {
	it('inserts and returns the stored item with association ids ([] when empty)', async () => {
		const p = await projects.insert({ name: 'alpha' })
		expect(p).toEqual({ id: 1, name: 'alpha', status: null, tags: [], members: [] })
		expect(await projects.get(1)).toEqual(p)
	})

	it('writes associations (needs a transaction), ignoring duplicates', async () => {
		const p = await driver.transaction((tx) =>
			projects.with(tx).insert({ name: 'a', tags: [1, 2, 2], members: [1] }),
		)
		expect(sorted(p.tags)).toEqual([1, 2])
		expect(p.members).toEqual([1])
	})

	it('get returns null when missing, and preserves id 0 and string ids', async () => {
		expect(await projects.get(99)).toBeNull()
		await projects.insert({ id: 0, name: 'zero' })
		expect((await projects.get(0))?.name).toBe('zero')
		await expect(projects.get(null as any)).rejects.toThrow(InputError)
		await expect(projects.get(1.5)).rejects.toThrow(InputError)
		await expect(projects.get('' as any)).rejects.toThrow(InputError)
	})

	it('a conflict throws', async () => {
		await projects.insert({ id: 1, name: 'alpha', status: 'open' })
		await expect(projects.insert({ id: 1, name: 'other' })).rejects.toThrow(/UNIQUE/)
		await expect(projects.insert({ name: 'alpha' })).rejects.toThrow(/UNIQUE/)
	})

	it('validates values against the field types', async () => {
		const bad = (item: object) => expect(projects.insert(item as any)).rejects.toThrow(InputError)
		await bad({ name: 5 })
		await bad({ id: '1', name: 'x' })
		await bad({ id: 1.5, name: 'x' })
		await bad({ name: 'x', status: true })
		await bad({ name: 'x', status: {} })
		await bad({ name: 'x', tags: ['1'] })
		await bad({ name: 'x', tags: [1.5] })
		expect(await projects.count()).toBe(0)
	})

	it('rejects unknown and read-only fields, and bad association values', async () => {
		await expect(projects.insert({ nope: 1 } as any)).rejects.toThrow(InputError)
		await expect(projects.insert({ name: 'x', tags: null as any })).rejects.toThrow(InputError)
		await expect(projects.insert({ name: 'x', tags: [1, null] as any })).rejects.toThrow(InputError)
	})

	it('association writes outside a transaction are refused before anything is written', async () => {
		await expect(projects.insert({ name: 'a', tags: [1] })).rejects.toThrow(/transaction/)
		expect(await projects.count()).toBe(0)
	})
})

describe('update', () => {
	beforeEach(async () => {
		await driver.transaction((tx) =>
			projects.with(tx).insert({ name: 'alpha', status: 'open', tags: [1, 2], members: [1] }),
		)
	})

	it('updates provided columns; undefined is unchanged and null is NULL', async () => {
		expect(await projects.update(1, { name: 'beta', status: undefined })).toMatchObject({
			name: 'beta',
			status: 'open',
		})
		expect(await projects.update(1, { status: null })).toMatchObject({ name: 'beta', status: null })
	})

	it('returns null when the item does not exist, even for association-only patches', async () => {
		expect(await projects.update(99, { name: 'x' })).toBeNull()
		expect(await driver.transaction((tx) => projects.with(tx).update(99, { tags: [1] }))).toBeNull()
		expect(sql.get`SELECT COUNT(*) AS n FROM project_tags WHERE project_id = 99`!.n).toBe(0)
	})

	it('an empty patch returns the item unchanged', async () => {
		expect((await projects.update(1, {}))?.name).toBe('alpha')
		expect(await projects.update(99, {})).toBeNull()
	})

	it('replaces association sets; [] clears; omitted is unchanged', async () => {
		const a = (await driver.transaction((tx) => projects.with(tx).update(1, { tags: [2, 3, 4] })))!
		expect(sorted(a.tags)).toEqual([2, 3, 4])
		expect(a.members).toEqual([1])
		expect(
			(await driver.transaction((tx) => projects.with(tx).update(1, { tags: [] })))!.tags,
		).toEqual([])
		// tags themselves are not deleted
		expect(sql.get`SELECT COUNT(*) AS n FROM tags`!.n).toBe(4)
	})

	it('the primary key cannot change', async () => {
		expect((await projects.update(1, { id: 1, name: 'same' }))?.name).toBe('same')
		await expect(projects.update(1, { id: 2 })).rejects.toThrow(InputError)
		await expect(projects.update(1, { id: '1' as any })).rejects.toThrow(InputError)
	})

	it('allows matching readonly primary key in update and rejects changed one', async () => {
		const roProjects = createRepo({
			sql: driver,
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: {
					id: { type: 'int', readonly: true },
					name: open('text'),
					status: open({ type: 'text', nullable: true }),
				},
			}),
		})
		expect((await roProjects.update(1, { id: 1, name: 'readonly-ok' }))?.name).toBe('readonly-ok')
		await expect(roProjects.update(1, { id: 2, name: 'nope' })).rejects.toThrow(InputError)
		await expect(roProjects.update(1, { id: '1' as any })).rejects.toThrow(InputError)
	})

	it('requires a transaction for association changes', async () => {
		await expect(projects.update(1, { tags: [1] })).rejects.toThrow(/transaction/)
	})

	it('constraint failures propagate', async () => {
		await projects.insert({ name: 'other' })
		await expect(projects.update(1, { name: 'other' })).rejects.toThrow(/UNIQUE/)
	})
})

describe('delete', () => {
	it('deletes an item and its associations, leaving related items', async () => {
		await driver.transaction((tx) =>
			projects.with(tx).insert({ name: 'a', tags: [1, 2], members: [1, 2] }),
		)
		expect(await driver.transaction((tx) => projects.with(tx).delete(1))).toBe(true)
		expect(await projects.get(1)).toBeNull()
		expect(sql.get`SELECT COUNT(*) AS n FROM project_tags`!.n).toBe(0)
		expect(sql.get`SELECT COUNT(*) AS n FROM tags`!.n).toBe(4)
		expect(sql.get`SELECT COUNT(*) AS n FROM users`!.n).toBe(2)
	})

	it('returns false when nothing was deleted', async () => {
		expect(await driver.transaction((tx) => projects.with(tx).delete(42))).toBe(false)
	})

	it('requires a transaction when the table has associations, but not otherwise', async () => {
		await driver.transaction((tx) => projects.with(tx).insert({ name: 'a', tags: [1] }))
		await expect(projects.delete(1)).rejects.toThrow(/transaction/)
		expect(await projects.get(1)).not.toBeNull()

		await audit.insert({ msg: 'x' })
		expect(await audit.delete(1)).toBe(true)
	})
})

describe('list / count', () => {
	beforeEach(async () => {
		await driver.transaction(async (tx) => {
			const p = projects.with(tx)
			await p.insert({ name: 'alpha', status: 'open', tags: [1, 2] })
			await p.insert({ name: 'beta', tags: [1] })
			await p.insert({ name: 'gamma', status: 'done', tags: [3] })
		})
	})

	it('lists items in primary key order by default', async () => {
		expect((await projects.list()).map((p) => p.name)).toEqual(['alpha', 'beta', 'gamma'])
	})

	it('filters, sorts and paginates', async () => {
		const q: QueryOpts = { filter: { op: 'hasAny', s: 'tags', v: [1, 3] } }
		expect((await projects.list(q)).map((p) => p.id)).toEqual([1, 2, 3])
		expect(
			(await projects.list({ ...q, order: [{ field: 'name', desc: true }], limit: 2 })).map(
				(p) => p.name,
			),
		).toEqual(['gamma', 'beta'])
		expect((await projects.list({ ...q, limit: 1, offset: 2 })).map((p) => p.name)).toEqual([
			'gamma',
		])
		expect(await projects.list({ filter: { op: 'null', s: 'status' } })).toHaveLength(1)
	})

	it('count ignores paging, matches the filter, and is not multiplied by associations', async () => {
		const filter: Condition = { op: 'hasAny', s: 'tags', v: [1, 2, 3] }
		expect(await projects.count({ filter })).toBe(3)
		expect(await projects.count()).toBe(3)
		expect(await projects.list({ filter, limit: 1 })).toHaveLength(1)
		expect(await projects.count({ filter: { op: 'has', s: 'tags', v: 2 } })).toBe(1)
		expect(await projects.count({ filter: { op: 'in', s: 'id', v: [] } })).toBe(0)
	})

	it('page with total returns a page and the total of all matches, in or out of a transaction', async () => {
		const q: QueryOpts = { filter: { op: 'has', s: 'tags', v: 1 }, limit: 1 }
		const out = await projects.page({ ...q, total: true })
		expect(out.items.map((p) => p.name)).toEqual(['alpha'])
		expect(out.total).toBe(2)
		expect(await driver.transaction((tx) => projects.with(tx).page({ ...q, total: true }))).toEqual(
			out,
		)
		expect(db.isTransaction).toBe(false)
	})

	it('page gives the total and the cursors only when asked, in one snapshot', async () => {
		expect(Object.keys(await projects.page({ limit: 1 }))).toEqual(['items'])

		const q = { order: [{ field: 'id' }], limit: 1, total: true, cursors: true }
		const first = await projects.page(q)
		expect(first.total).toBe(3)
		expect(first.prev).toBeNull()
		expect(first.next).toEqual({ id: first.items[0].id })

		const mid = await projects.page({ ...q, after: first.next })
		expect(mid.prev).toEqual({ id: mid.items[0].id })
		expect(mid.next).not.toBeNull()

		expect(await driver.transaction((tx) => projects.with(tx).page(q))).toEqual(first)
		expect(db.isTransaction).toBe(false)
	})

	it('page looks for the next page inside the scope of the query', async () => {
		const q = { order: [{ field: 'id' }], limit: 1, cursors: true }
		const [one, two] = await projects.list({ order: q.order, limit: 2 })
		const scope = { where: sql.raw`projects.id <= ${two.id}` }
		const page = await projects.page({ ...q, after: { id: one.id } }, scope)
		expect(page.items.map((p) => p.id)).toEqual([two.id])
		// there are more projects, but not in the scope
		expect(page.next).toBeNull()
		expect((await projects.page({ ...q, after: { id: one.id } })).next).not.toBeNull()
	})

	it('page returns null prev/next at boundaries and ignores extra.columns for cursor checks', async () => {
		const order = [{ field: 'id' }]
		const afterZero = await projects.page({ order, limit: 2, after: { id: 0 }, cursors: true })
		expect(afterZero.items.map((p) => p.id)).toEqual([1, 2])
		expect(afterZero.prev).toBeNull()
		expect(afterZero.next).toEqual({ id: 2 })

		const beforeHigh = await projects.page({ order, limit: 2, before: { id: 99 }, cursors: true })
		expect(beforeHigh.items.map((p) => p.id)).toEqual([2, 3])
		expect(beforeHigh.prev).toEqual({ id: 2 })
		expect(beforeHigh.next).toBeNull()

		const withCols = await projects.page(
			{ order, limit: 1, cursors: true },
			{ columns: sql.raw`"projects"."id", "projects"."name"` },
		)
		expect(withCols.items.map((p) => p.id)).toEqual([1])
		expect(withCols.prev).toBeNull()
		expect(withCols.next).toEqual({ id: 1 })
	})

	it('rejects invalid queries', async () => {
		await expect(projects.count({ filter: { op: '=', s: 'nope', v: 1 } })).rejects.toThrow(
			InputError,
		)
	})

	it('accepts trusted extras alongside the generic query', async () => {
		const where = sql.raw`"projects"."name" <> ${'beta'}`
		expect((await projects.list({}, { where })).map((p) => p.name)).toEqual(['alpha', 'gamma'])
		expect(await projects.count({}, { where })).toBe(2)
	})
})

describe('caller-owned transactions', () => {
	it('spans several repositories and plain SQL, and rolls everything back on failure', async () => {
		await expect(
			driver.transaction(async (tx) => {
				const p = projects.with(tx)
				const a = audit.with(tx)
				await p.insert({ name: 'a', tags: [1] })
				await a.insert({ msg: 'created a' })
				sql.run`UPDATE tags SET id = id WHERE id = 1` // native SQL in the same unit of work
				await p.update(1, { name: 'b', tags: [2, 99] }) // foreign key failure
			}),
		).rejects.toThrow(/FOREIGN KEY/)
		expect(await projects.count()).toBe(0)
		expect(await audit.count()).toBe(0)
		expect(sql.get`SELECT COUNT(*) AS n FROM project_tags`!.n).toBe(0)
		expect(db.isTransaction).toBe(false)
	})

	it('a failure after a parent update and association change rolls back both', async () => {
		await driver.transaction((tx) => projects.with(tx).insert({ name: 'a', tags: [1, 2] }))
		await expect(
			driver.transaction(async (tx) => {
				await projects.with(tx).update(1, { name: 'changed', tags: [3] })
				await audit.with(tx).insert({ msg: null as any })
			}),
		).rejects.toThrow(/must not be null/)
		expect(await projects.get(1)).toMatchObject({ name: 'a', tags: expect.any(Array) })
		expect(sorted((await projects.get(1))!.tags)).toEqual([1, 2])
	})

	it('the caller can choose a larger boundary than one repository call', async () => {
		await driver.transaction(async (tx) => {
			const p = projects.with(tx)
			await p.insert({ name: 'a' })
			await p.insert({ name: 'b' })
			await audit.with(tx).insert({ msg: 'two projects' })
		})
		expect([await projects.count(), await audit.count()]).toEqual([2, 1])
	})

	it('reuses one driver per TagStore, serializes concurrent txns, and rejects nesting', async () => {
		expect(createDriver(sql)).toBe(driver)
		await Promise.all([
			driver.transaction((tx) => audit.with(tx).insert({ msg: 'first' })),
			driver.transaction((tx) => audit.with(tx).insert({ msg: 'second' })),
		])
		expect(await audit.count()).toBe(2)

		await expect(
			driver.transaction(async (tx) => {
				await expect(tx.transaction(async () => 1)).rejects.toThrow(/nested/)
				await driver.transaction(async () => 1)
			}),
		).rejects.toThrow(/nested/)
	})

	it('driver savepoint requires a transaction, isolates rollback, and queue recovers after failure', async () => {
		await expect(driver.savepoint(async () => 1)).rejects.toThrow(/require a transaction/)

		const [first, second] = await Promise.allSettled([
			driver.transaction(async (tx) => {
				await audit.with(tx).insert({ msg: 'rolled back' })
				throw new Error('boom')
			}),
			driver.transaction(async (tx) => {
				await audit.with(tx).insert({ msg: 'kept' })
				await expect(
					tx.savepoint(async (sp) => {
						await audit.with(sp).insert({ msg: 'sp undone' })
						throw new Error('sp fail')
					}),
				).rejects.toThrow('sp fail')
				return audit.with(tx).count()
			}),
		])

		expect(first.status).toBe('rejected')
		expect(second).toEqual({ status: 'fulfilled', value: 1 })
		expect((await audit.list()).map((r) => r.msg)).toEqual(['kept'])
		expect(db.isTransaction).toBe(false)
	})
})

describe('insert with a text primary key', () => {
	it('sets ItemError.name', () => {
		const err = new ItemError(0, new Error('x'))
		expect(err.name).toBe('ItemError')
		expect(err.index).toBe(0)
	})

	it('rejects a bad key before writing the row', async () => {
		const db = new DatabaseSync(':memory:')
		db.exec('CREATE TABLE docs (id TEXT PRIMARY KEY, title TEXT)')
		const docs = createRepo({
			sql: createDriver(db),
			table: createTableDef({
				dialect: sqlite,
				name: 'docs',
				pk: 'id',
				fields: { id: 'text', title: 'text' },
			}),
		})
		await expect(docs.insert({ id: '', title: 'x' } as any)).rejects.toThrow(InputError)
		await expect(docs.insert({ title: 'x' } as any)).rejects.toThrow(InputError)
		expect(await docs.count()).toBe(0)
		expect(await docs.insert({ id: 'a', title: 'x' } as any)).toEqual({ id: 'a', title: 'x' })
	})

	it('ops.with(tx) works inside a caller-owned transaction', async () => {
		const ops = createOps({
			sql: driver,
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
		})

		await driver.transaction(async (tx) => {
			const o = ops.with(tx)
			await o.insert([{ id: 1, name: 'one', tags: [1] }], { partial: false })
			await o.update('1', { status: 'open' })
			await o.upsert([{ id: 2, name: 'two' }], { partial: false })
			// failed atomic bulk write rolls back its own savepoint without poisoning outer tx
			await expect(
				o.insert(
					[
						{ id: 3, name: 'three' },
						{ id: 4, name: 'one' },
					],
					{ partial: false },
				),
			).rejects.toThrow(ItemError)
			expect(await o.delete('2')).toBe(true)
		})

		expect((await projects.list()).map((p) => p.name)).toEqual(['one'])
		expect((await projects.get(1))?.status).toBe('open')
		expect((await ops.list()).items.map((p) => p.name)).toEqual(['one'])
		expect(
			(await ops.list(undefined, { where: sql.raw`"projects"."status" = ${'closed'}` })).items,
		).toEqual([])
	})
})
