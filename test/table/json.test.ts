import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { createTagStore } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { InputError } from '#/table/index.js'

let db: DatabaseSync
let sql: ReturnType<typeof createTagStore>

beforeEach(() => {
	db = new DatabaseSync(':memory:')
	sql = createTagStore(db)
	db.exec(`
		CREATE TABLE docs (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			meta TEXT,
			info TEXT NOT NULL DEFAULT '{}',
			prefs TEXT
		);
	`)
})

const make = (limits?: { maxJson?: number }) =>
	createTableDef({
		dialect: sqlite,
		name: 'docs',
		limits,
		fields: {
			id: 'int',
			name: { type: 'text', filter: true },
			meta: { type: 'json', nullable: true, filter: true },
			info: { type: 'json', merge: true },
			prefs: { type: 'json', nullable: true, merge: true },
		},
	})

describe('definition', () => {
	it('describes json fields, and what they allow', () => {
		const t = make()
		expect(t.fields.info).toEqual({
			kind: 'column',
			type: 'json',
			nullable: false,
			readonly: false,
			sortable: false,
			filter: [],
			merge: true,
		})
		// only `null` filters a nullable json field; nothing else is comparable
		expect(t.fields.meta.filter).toEqual(['null'])
		expect(t.fields.meta).not.toHaveProperty('merge')
		expect(t.limits.maxJson).toBe(1_000_000)
	})

	it('rejects what cannot work', () => {
		const bad = (fields: any) => () =>
			createTableDef({ dialect: sqlite, name: 'docs', fields: { id: 'int', ...fields } })
		expect(bad({ j: { type: 'json', sortable: true } })).toThrow('cannot be sorted')
		expect(bad({ j: { type: 'json', filter: ['='] } })).toThrow('invalid filter')
		expect(bad({ j: { type: 'text', merge: true } })).toThrow('merge needs a json column')
		expect(bad({ j: { type: 'json', merge: true, expr: sql.raw`'{}'` } })).toThrow('merge needs')
		expect(bad({ j: { type: 'json', assoc: ['a', 'b', 'c'] } })).toThrow('invalid association')
		expect(() =>
			createTableDef({ dialect: sqlite, name: 'docs', pk: 'j', fields: { j: 'json' } }),
		).toThrow('primary key')
	})
})

describe('write and read', () => {
	it('rejects what JSON would change or drop', () => {
		const t = make()
		const cyclic: any = {}
		cyclic.self = cyclic
		for (const v of [
			{ a: undefined },
			{ a: NaN },
			Infinity,
			1n,
			() => 1,
			Symbol('s'),
			new Date(),
			{ d: new Date() },
			{ toJSON: () => 1 },
			new (class {
				toJSON() {
					return 1
				}
			})(),
			new Map(),
			new (class X {})(),
			cyclic,
		]) {
			expect(() => t.write({ info: v }), String(v)).toThrow('info must be JSON')
		}
		expect(() => t.write({ info: { a: [new Set()] } })).toThrow(InputError)
	})

	it('limits the size', () => {
		const t = make({ maxJson: 20 })
		expect(t.write({ info: { a: 'x'.repeat(10) } }).values.info).toBe('{"a":"xxxxxxxxxx"}')
		expect(() => t.write({ info: { a: 'x'.repeat(30) } })).toThrow('info is too large')
		expect(() => t.write({ info: 'x'.repeat(19) })).toThrow('too large')
	})

	it('parses a computed field of json type, and leaves text alone', () => {
		const t = createTableDef({
			dialect: sqlite,
			name: 'docs',
			fields: {
				id: 'int',
				name: 'text',
				tagged: { type: 'json', expr: sql.raw`json_array(name, 1)` },
			},
		})
		db.exec(`INSERT INTO docs (id, name) VALUES (1, '[not json]')`)
		expect(t.read(sql.get(t.get(1))!)).toEqual({
			id: 1,
			name: '[not json]',
			tagged: ['[not json]', 1],
		})
	})

	it('cannot be compared, sorted or parsed from a string', () => {
		const t = make()
		expect(() => t.parse('info', '{}')).toThrow('info cannot be compared')
		expect(() => t.filter({ op: '=', s: 'info', v: 'x' })).toThrow('not allowed')
		expect(() => t.order([{ field: 'info' }])).toThrow('cannot be sorted')
	})
})
