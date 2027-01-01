import { describe, it, expect } from 'vitest'

import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { InputError } from '#/table/index.js'
import type { Condition, QueryOpts } from '#/table/types.d.ts'
import { open } from '../fields.js'

const table = createTableDef({
	dialect: sqlite,
	name: 'items',
	fields: {
		id: open('int'),
		name: open('text'),
		tags: open({ type: 'int', assoc: ['item_tags', 'item_id', 'tag_id'] }),
	},
})

describe('limits', () => {
	const leaf = { op: '=', s: 'id', v: 1 } as const

	it('keeps every limit within maxLimit, a negative one is not unlimited', () => {
		const values = (limit: unknown) => table.page({ limit } as QueryOpts).values
		expect(values(10)).toEqual([10, 0])
		expect(values(0)).toEqual([0, 0])
		for (const limit of [1001, 1e9, -1, -5, NaN, 'x']) expect(values(limit)).toEqual([1000, 0])
		expect(values(2.7)).toEqual([2, 0])
	})

	it('bounds the depth and the number of conditions', () => {
		let deep: Condition = leaf
		for (let i = 0; i < 5; i++) deep = { op: 'and', v: [deep] }
		table.filter(deep)
		expect(() => table.filter({ op: 'and', v: [deep] })).toThrow(/deeply/)

		table.filter({ op: 'or', v: Array(49).fill(leaf) })
		expect(() => table.filter({ op: 'or', v: Array(50).fill(leaf) })).toThrow(/too many/)
		// the count is for the whole tree, not for each group
		const group: Condition = { op: 'or', v: Array(20).fill(leaf) }
		expect(() => table.filter({ op: 'and', v: [group, group, group] })).toThrow(/too many/)
	})

	it('bounds the number of order terms by the number of sortable fields', () => {
		// `id` and `name` can be sorted, an association cannot
		table.query({ order: [{ field: 'id' }, { field: 'name' }] })
		expect(() =>
			table.query({ order: [{ field: 'id' }, { field: 'name' }, { field: 'id' }] }),
		).toThrow(InputError)
		// duplicate order fields are rejected
		expect(() => table.query({ order: [{ field: 'id' }, { field: 'id' }] })).toThrow(/duplicate/)
		// a field that cannot be sorted is reported as that, not as too many terms
		expect(() => table.query({ order: Array(3).fill({ field: 'tags' }) })).toThrow(/sorted/)
	})

	it('bounds the size of a list', () => {
		const v = Array.from({ length: 1001 }, (_, i) => i)
		expect(() => table.filter({ op: 'in', s: 'id', v })).toThrow(InputError)
		expect(() => table.filter({ op: 'hasAny', s: 'tags', v })).toThrow(InputError)
	})
})
