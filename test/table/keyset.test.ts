import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { createTagStore } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { InputError } from '#/table/index.js'
import type { OrderTerm, QueryOpts } from '#/table/types.d.ts'
import { open } from '../fields.js'

const table = createTableDef({
	dialect: sqlite,
	name: 'items',
	fields: {
		id: open('int'),
		name: open({ type: 'text', nullable: true }),
		score: open({ type: 'real', nullable: true }),
		grp: open('text'),
	},
})

let sql: ReturnType<typeof createTagStore>

/** The read side of a repository, on the table alone */
const repo = {
	list(query: QueryOpts) {
		const out = table.query(query)
		const items = sql.all(out.list).map(table.read)
		return out.reverse ? items.toReversed() : items
	},
	count: (query: Pick<QueryOpts, 'filter'>) =>
		Number(sql.get(table.query({ filter: query.filter }).count)?.count),
}

type Row = { id: number; name: string | null; score: number | null; grp: string }

beforeEach(() => {
	const db = new DatabaseSync(':memory:')
	db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, score REAL, grp TEXT NOT NULL)')
	// many ties and NULLs on purpose
	const names = ['b', null, 'a', 'c', 'a', null, 'b', 'c', 'a']
	for (let i = 1; i <= 36; i++) {
		const name = names[i % names.length]
		const score = i % 5 === 0 ? null : (i * 7) % 4
		db.prepare('INSERT INTO items VALUES (?, ?, ?, ?)').run(i, name, score, i % 3 ? 'x' : 'y')
	}
	sql = createTagStore(db)
})

const all = (order?: OrderTerm[], extra: QueryOpts = {}) =>
	repo.list({ order, ...extra }) as unknown as Row[]

const cursorOf = (item: Row, order?: OrderTerm[]) => table.cursorOf(item, order)

const orders: [string, OrderTerm[] | undefined][] = [
	['no order (primary key)', undefined],
	['primary key descending', [{ field: 'id', desc: true }]],
	['nullable ascending', [{ field: 'name' }]],
	['nullable descending', [{ field: 'name', desc: true }]],
	['mixed directions', [{ field: 'name' }, { field: 'score', desc: true }]],
	['mixed, nullable second', [{ field: 'grp', desc: true }, { field: 'score' }]],
	['primary key in the middle', [{ field: 'grp' }, { field: 'id', desc: true }, { field: 'name' }]],
]

describe('cursorOf', () => {
	const item = { id: 3, name: 'a', score: null, grp: 'x' }

	it('keeps the primary key and the ordered fields only', () => {
		expect(table.cursorOf(item)).toEqual({ id: 3 })
		expect(table.cursorOf(item, [{ field: 'name' }, { field: 'score', desc: true }])).toEqual({
			id: 3,
			name: 'a',
			score: null,
		})
	})

	it('does not repeat the primary key when it is ordered', () => {
		expect(table.cursorOf(item, [{ field: 'grp' }, { field: 'id' }])).toEqual({ grp: 'x', id: 3 })
	})

	it('rejects a missing field and an unknown order field', () => {
		expect(() => table.cursorOf({ id: 3 }, [{ field: 'name' }])).toThrow(InputError)
		expect(() => table.cursorOf(item, [{ field: 'nope' }])).toThrow(InputError)
	})
})

describe('keyset pagination', () => {
	for (const [label, order] of orders) {
		describe(label, () => {
			it('walks forward with after and visits every item once, in order', () => {
				const expected = all(order)
				const seen: Row[] = []
				let cursor: Record<string, unknown> | undefined
				for (let guard = 0; guard < 100; guard++) {
					const page = all(order, { limit: 5, after: cursor }) as Row[]
					if (!page.length) break
					seen.push(...page)
					cursor = cursorOf(page.at(-1)!, order)
				}
				expect(seen.map((r) => r.id)).toEqual(expected.map((r) => r.id))
			})

			it('walks backward with before and returns each page in normal order', () => {
				const expected = all(order)
				const seen: Row[] = []
				let cursor: Record<string, unknown> | undefined = {
					...cursorOf(expected.at(-1)!, order),
				}
				// the last item first, then everything before it
				seen.unshift(expected.at(-1)!)
				for (let guard = 0; guard < 100; guard++) {
					const page = all(order, { limit: 5, before: cursor }) as Row[]
					if (!page.length) break
					seen.unshift(...page)
					cursor = cursorOf(page[0], order)
				}
				expect(seen.map((r) => r.id)).toEqual(expected.map((r) => r.id))
			})

			it('after and before around an item are the two sides of it', () => {
				const expected = all(order)
				const mid = expected[17]
				const c = cursorOf(mid, order)
				const after = all(order, { after: c })
				const before = all(order, { before: c })
				expect([...before, mid, ...after].map((r) => r.id)).toEqual(expected.map((r) => r.id))
			})
		})
	}

	it('combines with a filter and keeps the count independent of the cursor', () => {
		const order = [{ field: 'score' as const }]
		const filter = { op: '=' as const, s: 'grp', v: 'x' }
		const expected = all(order, { filter })
		const mid = expected[6]
		const page = all(order, { filter, after: cursorOf(mid, order), limit: 3 })
		expect(page.map((r) => r.id)).toEqual(expected.slice(7, 10).map((r) => r.id))
		expect(page.every((r) => r.grp === 'x')).toBe(true)
		expect(repo.count({ filter })).toBe(expected.length)
	})

	it('accepts a whole item as the cursor only when it has no extra keys', () => {
		const first = all()[0]
		expect(() => repo.list({ after: first as any })).toThrow(InputError)
		expect(repo.list({ after: { id: first.id }, limit: 1 })).toHaveLength(1)
	})

	it('rejects invalid cursors', () => {
		const order = [{ field: 'name' }]
		const bad: [string, QueryOpts][] = [
			['after and before', { after: { id: 1 }, before: { id: 2 } }],
			['offset', { after: { id: 1 }, offset: 3 }],
			['missing primary key', { order, after: { name: 'a' } }],
			['missing order field', { order, after: { id: 1 } }],
			['unknown key', { after: { id: 1, nope: 1 } }],
			['wrong type', { after: { id: '1' } }],
			['null primary key', { after: { id: null } }],
		]
		for (const [label, q] of bad) {
			expect([label, () => repo.list({ order, ...q })]).toSatisfy(([, f]: any) => {
				try {
					f()
				} catch (e) {
					return e instanceof InputError
				}
				return false
			})
		}
		// a cursor for a field that is not sorted on is an unknown key
		expect(() => repo.list({ after: { id: 1, name: 'a' } })).toThrow(/unknown cursor key/)
		// null is only for nullable fields
		expect(() => repo.list({ order: [{ field: 'grp' }], after: { id: 1, grp: null } })).toThrow(
			InputError,
		)
	})

	it('table.query reports a reversed list for before', () => {
		expect(table.query({ before: { id: 3 } }).reverse).toBe(true)
		expect(table.query({ after: { id: 3 } }).reverse).toBe(false)
		expect(table.query({}).reverse).toBe(false)
	})
})
