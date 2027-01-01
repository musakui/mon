import { describe, it, expect } from 'vitest'

import { describeIssues, FilterSchema, ManySchema, QuerySchema, RecSchema } from '#/store/index.js'
import type { StandardSchema } from '#/store/types.d.ts'

const run = (schema: StandardSchema, value: unknown) => schema['~standard'].validate(value)
const ok = (schema: StandardSchema, value: unknown) => (run(schema, value) as any).value
const fails = (schema: StandardSchema, value: unknown) => {
	const r = run(schema, value) as any
	expect(r.issues, JSON.stringify(value)).toBeDefined()
	return describeIssues(r.issues)
}

describe('standard schema', () => {
	it('declares itself', () => {
		for (const s of [FilterSchema, RecSchema, ManySchema, QuerySchema]) {
			expect(s['~standard']).toMatchObject({ version: 1, vendor: 'mon' })
		}
	})

	it('RecSchema accepts objects only', () => {
		expect(ok(RecSchema, { a: 1 })).toEqual({ a: 1 })
		for (const x of [null, [], 'x', 1, undefined]) fails(RecSchema, x)
	})

	it('ManySchema accepts arrays of objects only, so one item is an array of one', () => {
		expect(ok(ManySchema, [{ a: 1 }])).toEqual([{ a: 1 }])
		expect(ok(ManySchema, [])).toEqual([])
		expect(fails(ManySchema, [{}, 1, []])).toBe('[1] must be an object')
		expect(fails(ManySchema, {})).toBe('must be an array')
		for (const x of [null, 'x', 1, undefined, [null]]) fails(ManySchema, x)
	})

	describe('QuerySchema', () => {
		it('accepts every field', () => {
			const q = {
				filter: {
					op: 'and',
					v: [
						{ op: '=', s: 'a', v: 1 },
						{ op: 'like', s: 'b', v: 'x%', not: true },
						{ op: 'in', s: 'c', v: [1, 'x'] },
						{ op: 'null', s: 'd' },
						{ op: 'hasAll', s: 'e', v: [1, 2] },
						{ op: 'or', v: [{ op: 'has', s: 'e', v: 3 }] },
					],
				},
				order: [{ field: 'a' }, { field: 'b', desc: true }],
				limit: 10,
				offset: 0,
				after: { id: 1 },
				total: true,
				cursors: false,
			}
			expect(ok(QuerySchema, q)).toEqual(q)
			expect(ok(QuerySchema, {})).toEqual({})
		})

		it('drops unknown keys', () => {
			expect(ok(QuerySchema, { limit: 1, nope: 1 })).toEqual({ limit: 1 })
			expect(ok(QuerySchema, { filter: { op: 'null', s: 'a', x: 1 } })).toEqual({
				filter: { op: 'null', s: 'a' },
			})
			const inherited = Object.assign(Object.create({ limit: 99, total: true }), { offset: 5 })
			expect(ok(QuerySchema, inherited)).toEqual({ offset: 5 })
		})

		it('names the path of the first problem', () => {
			expect(fails(QuerySchema, { limit: -1, offset: 1.5, total: 'yes' })).toBe(
				'total must be a boolean',
			)
			expect(fails(QuerySchema, { limit: -1, offset: 1.5 })).toBe('limit must be an integer >= 0')
			expect(fails(QuerySchema, { offset: 1.5 })).toBe('offset must be an integer >= 0')
			expect(fails(QuerySchema, { total: 'yes' })).toBe('total must be a boolean')
			expect(fails(QuerySchema, { order: [{ field: 'a' }, { field: 'a', desc: 1 }] })).toBe(
				'order[1].desc must be a boolean',
			)
			expect(fails(QuerySchema, { filter: { op: 'and', v: [{ op: 'nope' }] } })).toBe(
				'filter.v[0].op must be a known operator',
			)
			expect(fails(QuerySchema, { filter: { op: '=', s: 'a', v: null } })).toBe(
				'filter.v must be a string or number',
			)
			expect(fails(QuerySchema, { filter: { op: '=', s: 'a', v: NaN } })).toBe(
				'filter.v must be a string or number',
			)
			expect(fails(QuerySchema, { filter: { op: '=', s: 'a', v: Infinity } })).toBe(
				'filter.v must be a string or number',
			)
			expect(fails(QuerySchema, { filter: { op: 'in', s: 'a', v: 1 } })).toBe(
				'filter.v must be an array',
			)
			expect(fails(QuerySchema, { filter: { op: 'like', s: 'a', v: 2 } })).toBe(
				'filter.v must be a string',
			)
			expect(fails(QuerySchema, { after: [] })).toBe('after must be an object')
			// a deep tree is refused as a whole, not by the stack
			let deep: unknown = { op: 'null', s: 'a' }
			for (let i = 0; i < 20_000; i++) deep = { op: 'and', v: [deep] }
			expect(fails(QuerySchema, { filter: deep })).toBe('is nested too deeply')
			let fine: unknown = { op: 'null', s: 'a' }
			for (let i = 0; i < 50; i++) fine = { op: 'and', v: [fine] }
			expect(ok(QuerySchema, { filter: fine })).toEqual({ filter: fine })
			expect(fails(QuerySchema, [])).toBe('must be an object')
		})
	})
})
