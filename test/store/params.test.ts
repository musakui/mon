import { describe, it, expect } from 'vitest'

import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { InputError } from '#/table/index.js'
import { queryFromParams, queryToParams } from '#/store/index.js'
import type { Condition } from '#/table/types.d.ts'
import type { SearchQuery } from '#/store/types.d.ts'
import { open } from '../fields.js'

const table = createTableDef({
	dialect: sqlite,
	name: 'items',
	fields: {
		id: open('int'),
		name: open('text'),
		status: open({ type: 'text', nullable: true }),
		score: open({ type: 'real', nullable: true }),
		tags: open({ type: 'int', assoc: ['item_tags', 'item_id', 'tag_id'] }),
		labels: open({ type: 'text', assoc: ['item_labels', 'item_id', 'label'] }),
	},
})

const parse = (q: string) => queryFromParams(table, q)

describe('queryFromParams', () => {
	it('reads paging, order, total and cursors', () => {
		expect(parse('limit=10&offset=20&order=name,-id&total=true&after=%7B%22id%22%3A5%7D')).toEqual({
			limit: 10,
			offset: 20,
			order: [{ field: 'name' }, { field: 'id', desc: true }],
			total: true,
			after: { id: 5 },
		})
		expect(parse('before={"id":1,"name":"x"}&total=false')).toEqual({
			before: { id: 1, name: 'x' },
			total: false,
		})
		expect(parse('')).toEqual({})
	})

	it('reads plain values as equality, converted to the field type', () => {
		expect(parse('id=5')).toEqual({ filter: { op: '=', s: 'id', v: 5 } })
		expect(parse('name=5').filter).toEqual({ op: '=', s: 'name', v: '5' })
		expect(parse('score=1.5').filter).toEqual({ op: '=', s: 'score', v: 1.5 })
		expect(parse('tags=2').filter).toEqual({ op: 'has', s: 'tags', v: 2 })
		expect(parse('labels=a b').filter).toEqual({ op: 'has', s: 'labels', v: 'a b' })
	})

	it('reads a repeated plain value as a list', () => {
		expect(parse('id=1&id=2&id=3').filter).toEqual({ op: 'in', s: 'id', v: [1, 2, 3] })
		expect(parse('tags=1&tags=2').filter).toEqual({ op: 'hasAny', s: 'tags', v: [1, 2] })
		expect(parse('name=a&name=b').filter).toEqual({ op: 'in', s: 'name', v: ['a', 'b'] })
	})

	it('reads operators, and negation with a leading !', () => {
		const f = (q: string) => parse(q).filter
		expect(f('id=ne:1')).toEqual({ op: '!=', s: 'id', v: 1 })
		expect(f('id=gt:1')).toEqual({ op: '>', s: 'id', v: 1 })
		expect(f('id=lt:1')).toEqual({ op: '<', s: 'id', v: 1 })
		expect(f('id=ge:1')).toEqual({ op: '>=', s: 'id', v: 1 })
		expect(f('id=le:1')).toEqual({ op: '<=', s: 'id', v: 1 })
		expect(f('name=li:a%25')).toEqual({ op: 'like', s: 'name', v: 'a%' })
		expect(f('name=!li:a%25')).toEqual({ op: 'like', s: 'name', v: 'a%', not: true })
		expect(f('status=is:null')).toEqual({ op: 'null', s: 'status' })
		expect(f('status=!is:null')).toEqual({ op: 'null', s: 'status', not: true })
		expect(f('name=!eq:x')).toEqual({ op: '=', s: 'name', v: 'x', not: true })
		expect(f('id=in:1&id=in:2')).toEqual({ op: 'in', s: 'id', v: [1, 2] })
		expect(f('id=!in:1&id=!in:2')).toEqual({ op: 'in', s: 'id', v: [1, 2], not: true })
		expect(f('tags=any:1&tags=any:2')).toEqual({ op: 'hasAny', s: 'tags', v: [1, 2] })
		expect(f('tags=all:1&tags=all:2')).toEqual({ op: 'hasAll', s: 'tags', v: [1, 2] })
		expect(f('tags=!any:1')).toEqual({ op: 'hasAny', s: 'tags', v: [1], not: true })
	})

	it('combines everything with and, in parameter order', () => {
		expect(parse('id=gt:1&name=a&id=lt:9').filter).toEqual({
			op: 'and',
			v: [
				{ op: '>', s: 'id', v: 1 },
				{ op: '=', s: 'name', v: 'a' },
				{ op: '<', s: 'id', v: 9 },
			],
		})
	})

	it('adds a filter JSON parameter to the other conditions', () => {
		const or = {
			op: 'or',
			v: [
				{ op: '=', s: 'id', v: 1 },
				{ op: 'null', s: 'status' },
			],
		}
		expect(parse(`name=a&filter=${encodeURIComponent(JSON.stringify(or))}`).filter).toEqual({
			op: 'and',
			v: [{ op: '=', s: 'name', v: 'a' }, or],
		})
		expect(parse(`filter=${encodeURIComponent(JSON.stringify(or))}`).filter).toEqual(or)
	})

	it('keeps values that look like an operator when prefixed with eq:', () => {
		expect(parse('name=eq:gt:5').filter).toEqual({ op: '=', s: 'name', v: 'gt:5' })
		// not an operator, so plain
		expect(parse('name=xx:5').filter).toEqual({ op: '=', s: 'name', v: 'xx:5' })
		expect(parse('name=!hello').filter).toEqual({ op: '=', s: 'name', v: '!hello' })
		expect(parse('name=12:30').filter).toEqual({ op: '=', s: 'name', v: '12:30' })
	})

	it('rejects bad parameters with InputError', () => {
		for (const q of [
			'limit=-1',
			'limit=x',
			'offset=1.5',
			'total=maybe',
			'nope=1',
			'id=abc',
			'id=gt:abc',
			'id=in:1&id=in:x',
			'status=is:5',
			'after=nope',
			'after=0',
			'before=0',
			'after=%22x%22',
			'before=[1]',
			'filter=nope',
		]) {
			expect([q, () => parse(q)]).toSatisfy(([, f]: any) => {
				try {
					f()
				} catch (e) {
					return e instanceof InputError
				}
				return false
			})
		}
	})

	it('leaves operators the field does not support to the filter compiler', () => {
		expect(() => table.filter(parse('id=like:1').filter!)).toThrow(InputError)
		expect(() => table.filter(parse('tags=gt:1').filter!)).toThrow(InputError)
		expect(() => table.filter(parse('name=li:a').filter!)).not.toThrow()

		expect(parse('id=any:1').filter).toEqual({ op: 'hasAny', s: 'id', v: [1] })
		expect(() => table.filter(parse('id=any:1').filter!)).toThrow(InputError)

		expect(parse('tags=in:1').filter).toEqual({ op: 'in', s: 'tags', v: [1] })
		expect(() => table.filter(parse('tags=in:1').filter!)).toThrow(InputError)

		expect(parse('id=li:abc').filter).toEqual({ op: 'like', s: 'id', v: 'abc' })
		expect(() => table.filter(parse('id=li:abc').filter!)).toThrow(/like is not allowed/)
	})
})

describe('queryToParams', () => {
	const str = (q: SearchQuery) => queryToParams(q).toString()

	it('writes the readable form', () => {
		expect(
			str({
				filter: {
					op: 'and',
					v: [
						{ op: '=', s: 'name', v: 'a b' },
						{ op: '>=', s: 'id', v: 3 },
						{ op: 'in', s: 'id', v: [7, 8] },
					],
				},
				order: [{ field: 'name' }, { field: 'id', desc: true }],
				limit: 5,
				total: true,
			}),
		).toBe('name=a+b&id=ge%3A3&id=in%3A7&id=in%3A8&order=name%2C-id&total=true&limit=5')
	})

	it('falls back to a filter JSON parameter when parameters cannot say it', () => {
		const cases: Condition[] = [
			{ op: 'or', v: [{ op: '=', s: 'id', v: 1 }] },
			{ op: 'and', v: [{ op: '=', s: 'id', v: 1 }] },
			{ op: 'and', v: [] },
			{
				op: 'and',
				v: [
					{ op: 'or', v: [] },
					{ op: '=', s: 'id', v: 1 },
				],
				not: true,
			},
			{ op: 'in', s: 'id', v: [] },
			// would merge into one list when read
			{
				op: 'and',
				v: [
					{ op: 'in', s: 'id', v: [1] },
					{ op: 'in', s: 'id', v: [2] },
				],
			},
			{
				op: 'and',
				v: [
					{ op: '=', s: 'id', v: 1 },
					{ op: '=', s: 'id', v: 2 },
				],
			},
		]
		for (const filter of cases) {
			const p = queryToParams({ filter })
			expect([...p.keys()]).toEqual(['filter'])
			expect(queryFromParams(table, p).filter).toEqual(filter)
		}
	})

	it('rejects a filter JSON parameter that is not a condition', () => {
		const filter = (c: unknown) => () => queryFromParams(table, { filter: JSON.stringify(c) })
		expect(filter({ op: 'and' })).toThrow(new InputError('filter.v must be an array'))
		expect(filter({ op: 'and', v: [null] })).toThrow(
			new InputError('filter.v[0] must be an object'),
		)
		expect(filter({ op: 'like', s: 'id' })).toThrow(new InputError('filter.v must be a string'))
		expect(filter({ op: '=', s: 'id', v: null })).toThrow(
			new InputError('filter.v must be a string or number'),
		)
		expect(filter({ op: 'nope' })).toThrow(new InputError('filter.op must be a known operator'))
		expect(filter(null)).toThrow(new InputError('filter must be an object'))
		expect(filter({ op: '=', s: 'id', v: 1 })).not.toThrow()
	})

	it('rejects a filter that is nested too deeply, without overflowing the stack', () => {
		let c: unknown = { op: '=', s: 'id', v: 1 }
		for (let i = 0; i < 20_000; i++) c = { op: 'and', v: [c] }
		const text = JSON.stringify(c)
		expect(() => queryFromParams(table, { filter: text })).toThrow(
			new InputError('filter is nested too deeply'),
		)
	})

	it('writes a field that is named like a parameter as JSON too', () => {
		const filter: Condition = { op: '=', s: 'limit', v: 1 }
		expect([...queryToParams({ filter }).keys()]).toEqual(['filter'])
	})

	it('refuses order fields that the order parameter cannot carry', () => {
		expect(() => queryToParams({ order: [{ field: 'a,b' }] })).toThrow(InputError)
		expect(() => queryToParams({ order: [{ field: '-a' }] })).toThrow(InputError)
	})
})

describe('round trip', () => {
	const roundTrip = (q: SearchQuery) => queryFromParams(table, queryToParams(q))

	it('returns equal queries', () => {
		const queries: SearchQuery[] = [
			{},
			{ limit: 0, offset: 0, total: false },
			{ order: [{ field: 'status', desc: true }, { field: 'id' }], after: { id: 3, status: null } },
			{ before: { id: 3 }, limit: 10 },
			{ filter: { op: '=', s: 'name', v: 'x' } },
			{ filter: { op: '=', s: 'name', v: 'gt:5' } },
			{ filter: { op: '=', s: 'name', v: '' } },
			{ filter: { op: '=', s: 'name', v: 'a&b=c d+e%f,g\u00e9\u{1f600}' } },
			{ filter: { op: '=', s: 'score', v: 0.25 } },
			{ filter: { op: 'has', s: 'tags', v: 4 } },
			{ filter: { op: 'has', s: 'labels', v: 'eq:x' } },
			{ filter: { op: 'null', s: 'status', not: true } },
			{ filter: { op: 'like', s: 'name', v: '%a_', not: true } },
			{ filter: { op: 'in', s: 'name', v: ['a', 'b,c', 'in:d'] } },
			{ filter: { op: 'in', s: 'id', v: [5], not: true } },
			{ filter: { op: 'hasAny', s: 'tags', v: [1, 2] } },
			{ filter: { op: 'hasAll', s: 'labels', v: ['x', 'y'], not: true } },
			{
				filter: {
					op: 'and',
					v: [
						{ op: '!=', s: 'status', v: 'open' },
						{ op: '<', s: 'id', v: 10 },
						{ op: '>', s: 'id', v: 2 },
						{ op: '=', s: 'name', v: 'n', not: true },
						{ op: '=', s: 'name', v: 'm', not: true },
						{ op: 'in', s: 'id', v: [1, 2] },
						{ op: 'hasAll', s: 'tags', v: [1, 2] },
						{ op: 'hasAny', s: 'tags', v: [3] },
					],
				},
			},
			{
				filter: {
					op: 'or',
					v: [
						{ op: 'null', s: 'status' },
						{ op: '=', s: 'id', v: 1 },
					],
				},
			},
			{
				filter: {
					op: 'and',
					v: [
						{ op: 'or', v: [] },
						{ op: '=', s: 'id', v: 1 },
					],
				},
				limit: 3,
			},
		]
		for (const q of queries) expect(roundTrip(q)).toEqual(q)
	})

	it('holds for generated conditions', () => {
		// small deterministic generator
		let seed = 12345
		const rnd = (n: number) => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff
			return seed % n
		}
		const pick = <T>(xs: T[]) => xs[rnd(xs.length)]
		const texts = [
			'a',
			'b c',
			'x:y',
			'gt:1',
			'!no',
			'eq:',
			'',
			',',
			'&=',
			'%41',
			'\u00e9',
			'in:in:',
		]
		const leaf = (): Condition => {
			const not = rnd(3) === 0 ? { not: true as const } : {}
			switch (rnd(9)) {
				case 0:
					return { op: '=', s: 'id', v: rnd(100), ...not }
				case 1:
					return {
						op: pick(['!=', '<', '>', '<=', '>=']),
						s: 'score',
						v: rnd(5) / 2,
						...not,
					} as Condition
				case 2:
					return { op: 'like', s: 'name', v: pick(texts), ...not }
				case 3:
					return { op: 'null', s: pick(['status', 'score']), ...not }
				case 4:
					return { op: '=', s: 'name', v: pick(texts), ...not }
				case 5:
					return {
						op: 'in',
						s: 'name',
						v: Array.from({ length: 1 + rnd(3) }, () => pick(texts)),
						...not,
					}
				case 6:
					return { op: 'has', s: 'tags', v: rnd(9), ...not }
				case 7:
					return {
						op: pick(['hasAny', 'hasAll']),
						s: 'labels',
						v: Array.from({ length: 1 + rnd(3) }, () => pick(texts)),
						...not,
					} as Condition
				default:
					return {
						op: 'or',
						v: [
							{ op: '=', s: 'id', v: rnd(9) },
							{ op: 'null', s: 'status' },
						],
					}
			}
		}
		let json = 0
		for (let i = 0; i < 500; i++) {
			const n = 1 + rnd(5)
			const filter: Condition = n === 1 ? leaf() : { op: 'and', v: Array.from({ length: n }, leaf) }
			const q: SearchQuery = { filter, limit: rnd(50) }
			expect(roundTrip(q)).toEqual(q)
			if (queryToParams(q).has('filter')) json++
		}
		// the readable form is used most of the time, the fallback only when needed
		expect(json).toBeLessThan(250)
		expect(json).toBeGreaterThan(0)
	})

	it('rejects prototype keys and oversized counts in URL params', () => {
		for (const bad of [
			'__proto__=1',
			'toString=1',
			'constructor=1',
			'limit=9999999999999999',
			'offset=9999999999999999',
		]) {
			expect(() => queryFromParams(table, bad)).toThrow(InputError)
		}
		expect(queryFromParams(table, 'order=')).toEqual({ order: [{ field: '' }] })
	})
})
