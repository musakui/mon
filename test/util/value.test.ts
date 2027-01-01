import { describe, it, expect } from 'vitest'

import { InputError } from '#/table/error.js'
import { parseText, toId, toIds, toJsonText } from '#/table/value.js'

describe('ids', () => {
	it('must be safe integers or non-empty strings (zero is valid)', () => {
		expect(toId(0)).toBe(0)
		expect(toId('x')).toBe('x')
		expect(() => toId(1.5)).toThrow(InputError)
		expect(() => toId('')).toThrow(InputError)
		expect(() => toId(true)).toThrow(InputError)
	})

	it('must have the type that is required', () => {
		expect(() => toId('1', 'int')).toThrow(InputError)
		expect(() => toId(1, 'text')).toThrow(InputError)
	})
})

describe('lists from a client', () => {
	it('toIds deduplicates and validates every id', () => {
		expect(toIds([1, 1, 'a', 'a'])).toEqual([1, 'a'])
		expect(toIds([0, 'x'])).toEqual([0, 'x'])
		expect(() => toIds([1.5])).toThrow(InputError)
		expect(() => toIds([''])).toThrow(InputError)
		expect(() => toIds([true])).toThrow(InputError)
	})

	it('are arrays: no strings, sets or other iterables', () => {
		expect(() => toIds('1,2')).toThrow(InputError)
		expect(() => toIds(new Set([1]))).toThrow(InputError)
		expect(() => toIds(null)).toThrow(InputError)
	})

	it('are not too long', () => {
		expect(toIds([1, 2], { max: 2 })).toEqual([1, 2])
		expect(() => toIds([1, 2, 3], { max: 2 })).toThrow(/too long/)
		// the length is checked before duplicates are dropped
		expect(() => toIds([1, 1, 1], { max: 2 })).toThrow(/too long/)
	})
})

describe('parseText', () => {
	it('parses valid integers and decimal reals', () => {
		expect(parseText('int', '0', 'x')).toBe(0)
		expect(parseText('int', '-42', 'x')).toBe(-42)
		expect(parseText('real', '1.5', 'x')).toBe(1.5)
		expect(parseText('real', '.5', 'x')).toBe(0.5)
		expect(parseText('real', '5.', 'x')).toBe(5)
		expect(parseText('real', '-1e-3', 'x')).toBe(-0.001)
		expect(parseText('real', '2E+4', 'x')).toBe(20000)
		expect(parseText('text', ' 1 ', 'x')).toBe(' 1 ')
	})

	it('rejects whitespace, non-decimal literals, empty, NaN, and Infinity', () => {
		for (const bad of ['', ' 1 ', ' 1.5 ', '0x10', '0b10', '0o10', 'NaN', 'Infinity', '1e999']) {
			expect(() => parseText('real', bad, 'x'), bad).toThrow(InputError)
		}
		for (const bad of ['', ' 1 ', '1.5', '0x10', '1e2']) {
			expect(() => parseText('int', bad, 'x'), bad).toThrow(InputError)
		}
	})
})

describe('toJsonText', () => {
	it('rejects Date and objects with toJSON()', () => {
		class Custom {
			toJSON() {
				return 'ok'
			}
		}
		for (const bad of [new Date(), { d: new Date() }, new Custom(), { toJSON: () => 1 }]) {
			expect(() => toJsonText('meta', bad)).toThrow('meta must be JSON')
		}
		expect(toJsonText('meta', { a: [1, null, true, 'x'] })).toBe('{"a":[1,null,true,"x"]}')
		expect(toJsonText('meta', Object.assign(Object.create(null), { a: 1 }))).toBe('{"a":1}')
	})
})
