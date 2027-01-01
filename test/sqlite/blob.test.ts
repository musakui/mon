import { describe, it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { raw } from '#/core/index.js'
import { createTagStore } from '#/node/index.js'
import { fromHex, hexOf } from '#/sqlite/index.js'

const sql = createTagStore(new DatabaseSync(':memory:'))

describe('blob helpers', () => {
	it('hexOf is lowercase hex, and NULL stays NULL (unlike an empty blob)', () => {
		const hex = (x: string) => sql.get`SELECT ${hexOf(raw(x))} AS v`?.v
		expect(hex(`x'0AFF'`)).toBe('0aff')
		expect(hex(`x''`)).toBe('')
		expect(hex('NULL')).toBeNull()
	})

	it('fromHex binds bytes, and is NULL for invalid hex', () => {
		const bin = (text: string) => sql.get`SELECT ${fromHex(text)} AS v`?.v as Uint8Array | null
		expect([...bin('00ff')!]).toEqual([0, 255])
		expect(bin('')!.length).toBe(0)
		expect(bin('zz')).toBeNull()
	})
})
