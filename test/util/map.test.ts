import { describe, it, expect, vi } from 'vitest'

import { getOrInsertComputed } from '#/util/index.js'

describe('getOrInsertComputed', () => {
	it('computes once and caches values on Map, including falsy and undefined', () => {
		const map = new Map<string, number | undefined>()
		const compute = vi.fn((k: string) => (k === 'zero' ? 0 : undefined))

		expect(getOrInsertComputed(map, 'zero', compute)).toBe(0)
		expect(getOrInsertComputed(map, 'zero', compute)).toBe(0)
		expect(getOrInsertComputed(map, 'undef', compute)).toBeUndefined()
		expect(getOrInsertComputed(map, 'undef', compute)).toBeUndefined()
		expect(compute).toHaveBeenCalledTimes(2)
	})

	it('works on WeakMap', () => {
		const wm = new WeakMap<object, { id: number } | undefined>()
		const key = {}
		const compute = vi.fn(() => undefined)

		expect(getOrInsertComputed(wm, key, compute)).toBeUndefined()
		expect(getOrInsertComputed(wm, key, compute)).toBeUndefined()
		expect(compute).toHaveBeenCalledTimes(1)
	})
})
