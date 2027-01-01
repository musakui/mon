import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { createDriver } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { createRepo } from '#/store/index.js'
import type { Driver } from '#/store/types.d.ts'
import { InputError } from '#/table/index.js'

let db: DatabaseSync
let driver: Driver
let repo: ReturnType<typeof makeRepo>

const makeRepo = (sql: Driver) =>
	createRepo({
		sql,
		table: createTableDef({
			dialect: sqlite,
			name: 'files',
			fields: {
				id: 'int',
				name: 'text',
				data: { type: 'blob', nullable: true, filter: true },
				thumb: { type: 'blob', nullable: true },
			},
		}),
	})

beforeEach(() => {
	db = new DatabaseSync(':memory:')
	db.exec(`CREATE TABLE files (id INTEGER PRIMARY KEY, name TEXT NOT NULL, data BLOB, thumb BLOB)`)
	driver = createDriver(db)
	repo = makeRepo(driver)
})

const bytes = (id: number, col = 'data') =>
	(db.prepare(`SELECT ${col} AS v FROM files WHERE id = ?`).get(id) as { v: Uint8Array | null }).v

describe('blob fields in a repository', () => {
	it('are hex text in items, and binary in the database', async () => {
		expect((await repo.insert({ id: 1, name: 'a', data: '00ff10' })).data).toBe('00ff10')
		expect([...bytes(1)!]).toEqual([0, 255, 16])
		expect(bytes(1)).toBeInstanceOf(Uint8Array)

		// upper case is accepted and read back in lower case
		expect((await repo.update(1, { data: 'ABCD' }))?.data).toBe('abcd')
		expect((await repo.get(1))?.data).toBe('abcd')
		expect((await repo.get(1))?.thumb).toBeNull()
	})

	it('can be empty, and null clears a nullable field', async () => {
		await repo.insert({ id: 1, name: 'a', data: '' })
		expect((await repo.get(1))?.data).toBe('')
		expect(bytes(1)?.length).toBe(0)
		expect((await repo.update(1, { data: null }))?.data).toBeNull()
		expect(bytes(1)).toBeNull()
	})

	it('rejects what is not hex, instead of storing NULL', async () => {
		for (const data of ['abc', 'zz', '0x00', 'ab cd', 12, [1], {}, true]) {
			await expect(repo.insert({ id: 1, name: 'a', data } as never)).rejects.toThrow(InputError)
		}
		expect(await repo.count()).toBe(0)
	})

	it('filter by null', async () => {
		await repo.insert({ id: 1, name: 'a', data: 'aa' })
		await repo.insert({ id: 2, name: 'b', data: null })
		expect((await repo.list({ filter: { op: 'null', s: 'data' } })).map((r) => r.id)).toEqual([2])
		expect(
			(await repo.list({ filter: { op: 'null', s: 'data', not: true } })).map((r) => r.id),
		).toEqual([1])
		await expect(repo.list({ filter: { op: '=', s: 'data', v: 'aa' } })).rejects.toThrow(InputError)
		await expect(repo.list({ order: [{ field: 'data' }] })).rejects.toThrow(InputError)
	})

	it('upsert reports whether the bytes changed', async () => {
		const up = (item: object) => driver.transaction((tx) => repo.with(tx).upsert(item as never))
		expect(await up({ id: 1, name: 'a', data: 'AA' })).toEqual({ id: 1, outcome: 'inserted' })
		expect(await up({ id: 1, data: 'aa' })).toEqual({ id: 1, outcome: 'unchanged' })
		expect(await up({ id: 1, data: 'bb' })).toEqual({ id: 1, outcome: 'updated' })
		expect((await repo.get(1))?.data).toBe('bb')
	})
})
