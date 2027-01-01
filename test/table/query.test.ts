import { describe, it, expect, beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'

import { raw } from '#/core/index.js'
import { createTagStore } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { assoc } from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { InputError, fieldCondition } from '#/table/index.js'
import { open } from '../fields.js'
import { TAGS, MEMBERS, SEED, createDb } from '../fixtures.js'

let db: DatabaseSync
let sql: ReturnType<typeof createTagStore>

beforeEach(() => {
	db = createDb(SEED)
	sql = createTagStore(db)
})

describe('createTableDef', () => {
	const def = createTableDef({
		dialect: sqlite,
		name: 'projects',
		fields: {
			id: open('int'),
			name: open('text'),
			label: open({ type: 'text', column: 'name' }),
			status: open({ type: 'text', nullable: true }),
			shout: open({ type: 'text', expr: raw(`upper("projects"."name")`) }),
			tags: open({ type: 'int', assoc: TAGS }),
			members: open({ type: 'int', assoc: MEMBERS }),
		},
	})

	const ids = (f: ReturnType<typeof def.filter>, order = def.order()) =>
		sql.all`SELECT "projects"."id" FROM "projects" WHERE ${f} ${order}`.map((r) => r.id)

	describe('order and page', () => {
		it('always ends with the primary key as a tie-breaker', () => {
			expect(def.order().sql).toBe('ORDER BY "projects"."id" ASC')
			expect(def.order([{ field: 'status', desc: true }]).sql).toBe(
				'ORDER BY "projects"."status" DESC, "projects"."id" ASC',
			)
			expect(def.order([{ field: 'id', desc: true }]).sql).toBe('ORDER BY "projects"."id" DESC')
			expect(ids(def.filter(), def.order([{ field: 'id', desc: true }]))).toEqual([3, 2, 1])
		})

		it('rejects unknown and unsortable fields', () => {
			const bad = (o: unknown) => expect(() => def.order(o as any)).toThrow(InputError)
			bad([{ field: 'nope' }])
			bad([{ field: 'tags' }])
		})

		it('builds LIMIT and OFFSET', () => {
			expect(def.page({ limit: 0 })).toMatchObject({ sql: 'LIMIT ? OFFSET ?', values: [0, 0] })
			expect(def.page({ offset: 2 })).toMatchObject({ sql: 'LIMIT ? OFFSET ?', values: [-1, 2] })
			expect(def.page({ limit: 5, offset: 10 })).toMatchObject({
				sql: 'LIMIT ? OFFSET ?',
				values: [5, 10],
			})
		})

		it('rejects an offset that cannot be bound', () => {
			for (const offset of [1e30, 1.5, -1, NaN, '1']) {
				expect(() => def.page({ offset } as any)).toThrow(InputError)
			}
		})

		it('limit 0 returns nothing and offset-only works', () => {
			const q = (o: object) => sql.all(def.query(o).list).map((r) => r.id)
			expect(q({ limit: 0 })).toEqual([])
			expect(q({ offset: 1 })).toEqual([2, 3])
			expect(q({ limit: 1, offset: 1 })).toEqual([2])
		})
	})

	describe('query', () => {
		it('keeps a top-level OR of extra.where from overriding the filter', () => {
			const q = def.query(
				{ filter: { op: '=', s: 'name', v: 'alpha' } },
				{ where: raw(`"projects"."id" = 2 OR "projects"."id" = 3`) },
			)
			expect(sql.all(q.list)).toEqual([])
			expect(sql.get(q.count)?.count).toBe(0)
		})

		it('matches the text of contains literally', () => {
			db.exec(`INSERT INTO projects VALUES (4, 'a%b', NULL), (5, 'axb', NULL), (6, 'c\\d', NULL)`)
			const rows = (v: string) =>
				sql.all(def.query({ filter: { op: 'like', s: 'name', v } }).list).map((r) => r.id)
			// explicit `like` keeps its wildcards, which `\` escapes
			expect(rows('a_b')).toEqual([4, 5])
			expect(rows('a\\%b')).toEqual([4])
			const contains = (t: string) =>
				rows((fieldCondition('name', def.fields.name, 'contains', t) as { v: string }).v)
			expect(contains('a%b')).toEqual([4])
			expect(contains('a_b')).toEqual([])
			expect(contains('c\\d')).toEqual([6])
		})

		it('selects items with association ids, once per row, with public field names', () => {
			const rows = sql.all(def.query({ filter: { op: '=', s: 'id', v: 1 } }).list).map(def.read)
			expect(rows).toHaveLength(1)
			const r = rows[0] as any
			expect(r.id).toBe(1)
			expect(r.label).toBe('alpha')
			expect(r.shout).toBe('ALPHA')
			expect([...r.tags].sort()).toEqual([1, 2, 3])
			expect([...r.members].sort()).toEqual([1, 2])
		})

		it('list and count share filter semantics', () => {
			const q = def.query({ filter: { op: 'hasAny', s: 'tags', v: [1, 2, 3] }, limit: 1 })
			expect(sql.all(q.list)).toHaveLength(1)
			expect(sql.get(q.count)).toEqual({ count: 2 }) // not affected by limit, nor by multiple matching tags
		})

		it('count excludes the keyset cursor predicate', () => {
			const q = def.query({ after: { id: 1 }, limit: 1 })
			expect(sql.all(q.list).map((r) => r.id)).toEqual([2])
			expect(sql.get(q.count)).toEqual({ count: 3 })

			const qb = def.query({ before: { id: 3 }, limit: 1 })
			expect(sql.all(qb.list).map((r) => r.id)).toEqual([2])
			expect(sql.get(qb.count)).toEqual({ count: 3 })
		})

		it('ids only', () => {
			const rows = sql.all(def.query({ ids: true }).list)
			expect(rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
		})

		it('supports trusted extras: extra predicate, custom columns and joins', () => {
			const extra = {
				where: sql.raw`"projects"."status" IS NOT NULL`,
				columns: sql.raw`"projects"."id", COUNT(pt.tag_id) AS n`,
				from: sql.raw`"projects" LEFT JOIN project_tags pt ON pt.project_id = "projects"."id"`,
			}
			const q = def.query({ filter: { op: 'in', s: 'id', v: [1, 2, 3] } }, extra)
			// a join multiplies rows; count is of distinct items
			expect(sql.get(q.count)).toEqual({ count: 2 })
			const rows = sql.all(
				sql.raw`${def.query({}, { ...extra, columns: sql.raw`"projects"."id", pt.tag_id` }).list}`,
			)
			expect(rows.length).toBeGreaterThan(2)
		})

		it('rejects an invalid query', () => {
			expect(() => def.query({ order: [{ field: 'nope' }] })).toThrow(InputError)
		})

		it('get selects a single item', () => {
			const r = def.read(sql.get(def.get(3))!) as any
			expect(r).toMatchObject({ id: 3, label: 'gamma', status: 'done', members: [] })
			expect(sql.get(def.get(99))).toBeUndefined()
			for (const bad of ['x', '3', 1.5, null, '']) {
				expect(() => def.get(bad as any)).toThrow(InputError)
			}
		})
	})

	it('composes with a hand-written report without the repository', () => {
		// column fields always have an expression; only an association has none
		const owner = def.ref('id')!
		const q = sql.raw`
			SELECT ${def.ref('name')!} AS name, ${assoc.related(TAGS, owner)} AS tags,
				(SELECT COUNT(*) FROM project_members m WHERE m.project_id = ${owner}) AS member_count
			FROM projects
			WHERE ${def.filter({ op: 'hasAny', s: 'tags', v: [1] })} AND ${def.ref('status')!} IS NOT NULL
			ORDER BY member_count DESC`
		const rows = sql.all(q)
		expect(rows.map((r) => r.name)).toEqual(['alpha', 'gamma'])
		expect(rows.map((r) => r.member_count)).toEqual([2, 0])
	})
})
