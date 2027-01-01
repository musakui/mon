import { describe, it, expect } from 'vitest'

import { COMPARISON, InputError, fieldCondition, groupConditions } from '#/table/index.js'
import type { FieldType, FilterOp } from '#/table/types.d.ts'

/** What `fieldCondition` reads of a field: its type and the operators that it allows */
type Info = { type: FieldType; filter: FilterOp[] }

const scalar: FilterOp[] = [...COMPARISON, 'in']
const related: FilterOp[] = ['has', 'hasAny', 'hasAll']

const fields = {
	id: { type: 'int', filter: [...scalar] },
	name: { type: 'text', filter: [...scalar, 'like', 'null'] },
	score: { type: 'real', filter: [...scalar] },
	tags: { type: 'int', filter: [...related] },
	labels: { type: 'text', filter: [...related] },
	meta: { type: 'json', filter: ['null'] },
} satisfies Record<string, Info>

const make = (field: keyof typeof fields, op: any, text?: any, opts?: any) =>
	fieldCondition(field, fields[field] as Info, op, text, opts)

describe('fieldCondition', () => {
	it('reads the text for the type of the field', () => {
		expect(make('id', '=', '5')).toEqual({ op: '=', s: 'id', v: 5 })
		expect(make('score', '>=', '1.5')).toEqual({ op: '>=', s: 'score', v: 1.5 })
		expect(make('name', '!=', '5')).toEqual({ op: '!=', s: 'name', v: '5' })
	})

	it('rejects a text that is not of the type', () => {
		expect(() => make('id', '=', '1.5')).toThrow(new InputError('id must be an integer'))
		expect(() => make('id', '=', '')).toThrow(InputError)
		expect(() => make('score', '=', 'x')).toThrow(new InputError('score must be a number'))
	})

	it('wraps a `contains` as a pattern, and takes `like` as it is', () => {
		expect(make('name', 'contains', 'ab')).toEqual({ op: 'like', s: 'name', v: '%ab%' })
		expect(make('name', 'like', 'ab%')).toEqual({ op: 'like', s: 'name', v: 'ab%' })
	})

	it('takes no text for null, and `not` for "has a value"', () => {
		expect(make('name', 'null')).toEqual({ op: 'null', s: 'name' })
		expect(make('name', 'null', undefined, { not: true })).toEqual({
			op: 'null',
			s: 'name',
			not: true,
		})
	})

	it('takes lists for the list operators, and for associations', () => {
		expect(make('id', 'in', ['1', '2'])).toEqual({ op: 'in', s: 'id', v: [1, 2] })
		expect(make('id', 'in', '3')).toEqual({ op: 'in', s: 'id', v: [3] })
		expect(make('tags', 'hasAny', ['1', '2'])).toEqual({ op: 'hasAny', s: 'tags', v: [1, 2] })
		expect(make('tags', 'has', '4')).toEqual({ op: 'has', s: 'tags', v: 4 })
		expect(make('labels', 'hasAll', ['a', 'b'])).toEqual({
			op: 'hasAll',
			s: 'labels',
			v: ['a', 'b'],
		})
		expect(() => make('id', '=', ['1', '2'])).toThrow(InputError)
		expect(() => make('name', 'like', ['a'])).toThrow(InputError)
	})

	it('rejects an operator that the field does not allow', () => {
		expect(() => make('id', 'like', '1')).toThrow(new InputError('id cannot be filtered with like'))
		expect(() => make('id', 'contains', '1')).toThrow(InputError)
		expect(() => make('tags', '=', '1')).toThrow(InputError)
		expect(() => make('meta', '=', '1')).toThrow(InputError)
	})
})

describe('groupConditions', () => {
	const a = make('id', '=', '1')
	const b = make('id', '=', '2')

	it('leaves out the group for none or one', () => {
		expect(groupConditions([])).toBeUndefined()
		expect(groupConditions([a])).toBe(a)
	})

	it('groups with and (default) or or', () => {
		expect(groupConditions([a, b])).toEqual({ op: 'and', v: [a, b] })
		expect(groupConditions([a, b], 'or')).toEqual({ op: 'or', v: [a, b] })
	})
})
