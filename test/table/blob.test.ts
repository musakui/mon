import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { raw } from '#/core/index.js'
import { createTagStore } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { InputError } from '#/table/index.js'

let db: DatabaseSync
let sql: ReturnType<typeof createTagStore>

beforeEach(() => {
	db = new DatabaseSync(':memory:')
	sql = createTagStore(db)
	db.exec(`CREATE TABLE files (id INTEGER PRIMARY KEY, name TEXT NOT NULL, data BLOB, thumb BLOB)`)
})

const make = (limits?: { maxBlob?: number }) =>
	createTableDef({
		dialect: sqlite,
		name: 'files',
		limits,
		fields: {
			id: 'int',
			name: 'text',
			data: { type: 'blob', nullable: true, filter: true },
			thumb: { type: 'blob', nullable: true },
		},
	})

describe('blob fields', () => {
	it('are read as hex, and null stays null', () => {
		const t = make()
		db.exec(`INSERT INTO files VALUES (1, 'a', x'00FF10', NULL), (2, 'b', x'', NULL)`)
		expect(t.read(sql.get(t.get(1))!)).toEqual({ id: 1, name: 'a', data: '00ff10', thumb: null })
		expect(t.read(sql.get(t.get(2))!).data).toBe('')
	})

	it('are written as hex text, which is validated before it is bound', () => {
		const t = make()
		expect(() => t.write({ data: '00ff' })).not.toThrow()
		expect(() => t.write({ data: null })).not.toThrow()
		expect(() => t.write({ data: '' })).not.toThrow()
		for (const data of ['abc', 'zz', '0x00', 'ab cd', 12, [1], {}, true]) {
			expect(() => t.write({ data }), String(data)).toThrow(InputError)
		}
		expect(() => t.write({ name: 'a', data: undefined })).not.toThrow()
	})

	it('are limited in size by maxBlob, in bytes', () => {
		const t = make({ maxBlob: 3 })
		expect(t.limits.maxBlob).toBe(3)
		expect(make().limits.maxBlob).toBe(1_000_000)
		expect(() => t.write({ data: 'aabbcc' })).not.toThrow()
		expect(() => t.write({ data: 'aabbccdd' })).toThrow(InputError)
	})

	it('filter only with null, and are never sorted', () => {
		const t = make()
		expect(t.fields.data.filter).toEqual(['null'])
		expect(t.fields.data.sortable).toBe(false)
		expect(() => t.filter({ op: 'null', s: 'data' })).not.toThrow()
		expect(() => t.filter({ op: '=', s: 'data', v: 'aa' })).toThrow(InputError)
		expect(() => t.order([{ field: 'data' }])).toThrow(InputError)
	})

	it('cannot be sorted, keys or associations by definition', () => {
		const bad = (fields: any, pk?: string) => () =>
			createTableDef({ dialect: sqlite, name: 't', pk, fields })
		expect(bad({ id: 'int', b: { type: 'blob', sortable: true } })).toThrow(TypeError)
		expect(bad({ id: 'blob' }, 'id')).toThrow(TypeError)
		expect(bad({ id: 'int', b: { type: 'blob', assoc: ['x', 'a', 'b'] } })).toThrow(TypeError)
		expect(bad({ id: 'int', b: { type: 'blob', merge: true } })).toThrow(TypeError)
	})

	it('are read as hex when selected by a computed field', () => {
		const t = createTableDef({
			dialect: sqlite,
			name: 'files',
			fields: {
				id: 'int',
				name: 'text',
				data: { type: 'blob', nullable: true },
				copy: { type: 'blob', expr: raw('"files"."data"') },
			},
		})
		db.exec(`INSERT INTO files VALUES (1, 'a', x'0AFF', NULL)`)
		expect(t.read(sql.get(t.get(1))!)).toEqual({ id: 1, name: 'a', data: '0aff', copy: '0aff' })
	})
})
