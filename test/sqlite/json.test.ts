import { describe, it, expect, beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'

import { raw } from '#/core/index.js'
import { createTagStore } from '#/node/index.js'
import { inList, jsonEach, jsonMerge } from '#/sqlite/index.js'
import { SEED, createDb } from '../fixtures.js'

let db: DatabaseSync
let sql: ReturnType<typeof createTagStore>

beforeEach(() => {
	db = createDb(SEED)
	sql = createTagStore(db)
})

describe('inList', () => {
	it('binds the list as one JSON parameter with a stable statement shape', () => {
		const a = inList([1, 2, 3])
		const b = inList([4])
		expect(a.sql).toBe(b.sql)
		expect(a.values).toEqual(['[1,2,3]'])
	})

	it('passes the values as they are, in order, duplicates included', () => {
		expect(inList([2, 1, 1, 'a']).values).toEqual(['[2,1,1,"a"]'])
		expect(
			sql.all`SELECT key, value FROM ${jsonEach(['b', 'a', 'b'])} ORDER BY key`.map((r) => r.value),
		).toEqual(['b', 'a', 'b'])
	})

	it('takes any iterable', () => {
		expect(inList(new Set([1, 2, 2])).values).toEqual(['[1,2]'])
		expect(inList(new Map([[1, 'a']]).keys()).values).toEqual(['[1]'])
	})

	it('works in a query', () => {
		const rows = sql.all`SELECT id FROM tags WHERE id IN ${inList([2, 4, 99])} ORDER BY id`
		expect(rows.map((r) => r.id)).toEqual([2, 4])
		expect(sql.all`SELECT id FROM tags WHERE id IN ${inList([])}`).toEqual([])
	})
})

describe('jsonMerge', () => {
	it('jsonMerge patches the column, and a NULL column is null', () => {
		const rows = sql.all`SELECT ${jsonMerge(raw('x'), '{"a":1}')} AS merged FROM (SELECT NULL AS x UNION ALL SELECT '{"b":2}')`
		expect(rows.map((r) => r.merged)).toEqual(['{"a":1}', '{"b":2,"a":1}'])
	})
})
