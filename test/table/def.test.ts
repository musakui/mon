import { describe, it, expect, expectTypeOf, beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'

import { raw } from '#/core/index.js'
import { createTagStore } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import type { Dialect } from '#/sql/types.d.ts'
import { createTableDef } from '#/table/index.js'
import { InputError } from '#/table/index.js'
import type { Condition } from '#/table/types.d.ts'
import { open } from '../fields.js'
import { TAGS, MEMBERS, SEED, createDb } from '../fixtures.js'

let db: DatabaseSync
let sql: ReturnType<typeof createTagStore>

beforeEach(() => {
	db = createDb(SEED)
	sql = createTagStore(db)
})

describe('createTableDef', () => {
	const def = createTableDef({
		dialect: sqlite,
		name: 'projects',
		fields: {
			id: open('int'),
			name: open('text'),
			label: open({ type: 'text', column: 'name' }),
			status: open({ type: 'text', nullable: true }),
			shout: open({ type: 'text', expr: raw(`upper("projects"."name")`) }),
			tags: open({ type: 'int', assoc: TAGS }),
			members: open({ type: 'int', assoc: MEMBERS }),
		},
	})

	const ids = (f: ReturnType<typeof def.filter>, order = def.order()) =>
		sql.all`SELECT "projects"."id" FROM "projects" WHERE ${f} ${order}`.map((r) => r.id)

	it('validates its configuration', () => {
		expect(() => createTableDef({ dialect: sqlite, name: 't', fields: { name: 'text' } })).toThrow(
			TypeError,
		)
		expect(() =>
			createTableDef({ dialect: sqlite, name: 't', fields: { id: { type: 'int', assoc: TAGS } } }),
		).toThrow(TypeError)
	})

	describe('field types', () => {
		it('validates configuration', () => {
			const bad = (fields: object, pk?: string) =>
				expect(() =>
					createTableDef({ dialect: sqlite, name: 't', pk, fields: fields as any }),
				).toThrow(TypeError)
			bad({ id: 'int', x: { type: 'real', assoc: TAGS } }) // related ids are integer or text
			bad({ id: 'real' }) // key must be integer or text
			bad({ id: { type: 'int', nullable: true } }) // key must not be nullable
			bad({ id: { type: 'int', assoc: TAGS } })
			bad({ k: 'int' }, 'id') // missing key
			bad({ id: 'int', x: { type: 'int', assoc: TAGS, expr: raw('1') } })
			bad({ id: 'int', x: { type: 'text', column: 'a', expr: raw('1') } })
			bad({ id: 'int', x: { type: 'int', assoc: TAGS, column: 'a' } })
			bad({ id: 'int', x: { type: 'text', column: '' } })
			bad({ id: 'int', x: { type: 'int', assoc: ['a', 'b'] } })
			bad({ id: 'int', x: { type: 'int', assoc: ['a', '', 'c'] } })
			bad({ id: 'int', x: { type: 'int', assoc: null } })
		})

		it('filter values must match the field type, with no coercion', () => {
			const bad = (c: unknown) => expect(() => def.filter(c as any)).toThrow(InputError)
			bad({ op: '=', s: 'id', v: '1' })
			bad({ op: '=', s: 'id', v: 1.5 })
			bad({ op: '=', s: 'name', v: 1 }) // number against a text column would silently miss
			bad({ op: '<', s: 'name', v: 5 })
			bad({ op: 'in', s: 'id', v: ['1'] })
			bad({ op: 'in', s: 'name', v: [1] })
			bad({ op: 'has', s: 'tags', v: '1' })
			bad({ op: 'hasAny', s: 'tags', v: ['1'] })
			bad({ op: 'like', s: 'id', v: '1%' }) // like is for text fields
			expect(ids(def.filter({ op: 'in', s: 'id', v: [1, 3] }))).toEqual([1, 3])
			expect(ids(def.filter({ op: '=', s: 'shout', v: 'BETA' }))).toEqual([2])
		})

		it('text ids and filters compare as text', () => {
			db.exec(`
				CREATE TABLE skus (code TEXT PRIMARY KEY, label TEXT, qty INTEGER);
				CREATE TABLE sku_links (item_id INTEGER NOT NULL, sku TEXT NOT NULL, PRIMARY KEY (item_id, sku));
				INSERT INTO skus VALUES ('1', 'one', 5), ('01', 'zero-one', 6), ('abc', 'abc', NULL);
				INSERT INTO sku_links VALUES (1, '1'), (1, 'abc');
			`)
			const skus = createTableDef({
				dialect: sqlite,
				name: 'skus',
				pk: 'code',
				fields: { code: open('text'), label: open('text'), qty: open('int') },
			})
			const codes = (f: ReturnType<typeof skus.filter>) =>
				sql.all`SELECT code FROM skus WHERE ${f} ORDER BY code`.map((r) => r.code)
			expect(codes(skus.filter({ op: '=', s: 'code', v: '1' }))).toEqual(['1'])
			expect(codes(skus.filter({ op: 'in', s: 'code', v: ['01', 'abc'] }))).toEqual(['01', 'abc'])
			expect(() => skus.filter({ op: '=', s: 'code', v: 1 })).toThrow(InputError)
			expect(() => skus.get(1 as any)).toThrow(InputError)

			// an association to a text key: ids must be text, so "1" and 1 cannot be confused
			const links = createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: {
					id: open('int'),
					skus: open({ type: 'text', assoc: ['sku_links', 'item_id', 'sku'] }),
				},
			})
			expect(ids(links.filter({ op: 'hasAll', s: 'skus', v: ['1', 'abc'] }))).toEqual([1])
			expect(() => links.filter({ op: 'has', s: 'skus', v: 1 })).toThrow(InputError)
			expect(() => links.write({ skus: [1] })).toThrow(InputError)
			expect(links.write({ skus: ['1', '1'] }).assocs).toEqual({ skus: ['1'] })
		})

		it('write validates column values; only nullable fields accept null', () => {
			expect(def.write({ status: null, id: 5 }).values).toEqual({ status: null, id: 5 })
			expect(() => def.write({ name: null })).toThrow(/must not be null/)
			for (const item of [
				{ id: '5' },
				{ name: 5 },
				{ name: {} },
				{ name: [] },
				{ status: false },
			]) {
				expect(() => def.write(item)).toThrow(InputError)
			}
		})

		it('parse converts strings from a URL to the field type', () => {
			expect(def.parse('id', '42')).toBe(42)
			expect(def.parse('id', '-3')).toBe(-3)
			expect(def.parse('name', '42')).toBe('42')
			for (const text of ['', ' ', '1.5', '1e3', 'x', '0x10', '9007199254740993']) {
				expect(() => def.parse('id', text), text).toThrow(InputError)
			}
			expect(() => def.parse('nope' as any, '1')).toThrow(InputError)
		})

		it('id validates against the key type', () => {
			expect(def.id(0)).toBe(0)
			expect(() => def.id('1')).toThrow(InputError)
			expect(() => def.id(null)).toThrow(InputError)
		})
	})

	describe('write', () => {
		it('splits columns and association ids, skipping undefined', () => {
			expect(
				def.write({ id: 5, label: 'x', status: null, tags: [1, 1, 2], members: undefined }),
			).toEqual({
				values: { id: 5, name: 'x', status: null },
				assocs: { tags: [1, 2] },
			})
		})

		it('rejects unknown and read-only fields, and non-array associations', () => {
			expect(() => def.write({ nope: 1 })).toThrow(InputError)
			expect(() => def.write({ shout: 'x' })).toThrow(InputError)
			expect(() => def.write({ tags: null })).toThrow(InputError)
			expect(() => def.write({ tags: 1 })).toThrow(InputError)
			expect(() => def.write({ tags: [null] })).toThrow(InputError)
		})
	})
})

describe('nullable and inferred item types', () => {
	it('rejects nullable associations', () => {
		const make = (fields: any) => () => createTableDef({ dialect: sqlite, name: 't', fields })
		expect(make({ id: 'int', a: { type: 'int', assoc: ['x', 'y', 'z'], nullable: true } })).toThrow(
			TypeError,
		)
	})

	it('infers item types from the field definitions', () => {
		const def = createTableDef({
			dialect: sqlite,
			name: 'items',
			fields: {
				id: 'int',
				score: 'real',
				note: { type: 'text', nullable: true },
				label: { type: 'text', column: 'name' },
				tags: { type: 'int', assoc: ['item_tags', 'item_id', 'tag_id'] },
			},
		})
		const item = def.read({ id: 1, score: 1.5, note: null, name: 'x' })
		expectTypeOf(item).toEqualTypeOf<{
			id: number
			score: number
			note: string | null
			label: string
			tags: number[]
		}>()
		// @ts-expect-error unknown field name
		expect(() => def.ref('nope')).toThrow(InputError)
	})
})

describe('capabilities', () => {
	const def = createTableDef({
		dialect: sqlite,
		name: 'items',
		fields: {
			id: { type: 'int', sortable: true },
			name: { type: 'text', sortable: true, filter: ['=', 'like'] },
			qty: { type: 'int', filter: true, nullable: true },
			note: 'text',
			owner: { type: 'text', readonly: true },
			tags: { type: 'int', assoc: ['item_tags', 'item_id', 'tag_id'], filter: ['has'] },
		},
	})

	it('allows no sorting or filtering unless a field says so', () => {
		expect(() => def.order([{ field: 'note' }])).toThrow(/cannot be sorted/)
		expect(() => def.filter({ op: '=', s: 'note', v: 'x' })).toThrow(/not allowed for field: note/)
		expect(() => def.filter({ op: 'like', s: 'qty', v: 'x' })).toThrow(InputError)
		expect(() => def.order([{ field: 'id' }, { field: 'name', desc: true }])).not.toThrow()
	})

	it('allows only the listed operators', () => {
		expect(() => def.filter({ op: 'like', s: 'name', v: 'a%' })).not.toThrow()
		expect(() => def.filter({ op: '>', s: 'name', v: 'a' })).toThrow(/> is not allowed/)
		expect(() => def.filter({ op: 'in', s: 'name', v: ['a'] })).toThrow(InputError)
		expect(() => def.filter({ op: 'has', s: 'tags', v: 1 })).not.toThrow()
		expect(() => def.filter({ op: 'hasAny', s: 'tags', v: [1] })).toThrow(InputError)
	})

	it('treats true as every operator that suits the field', () => {
		expect(def.fields.qty.filter).toEqual(['=', '!=', '<', '>', '<=', '>=', 'in', 'null'])
		const text = createTableDef({
			dialect: sqlite,
			name: 't',
			fields: { id: 'int', s: { type: 'text', filter: true } },
		})
		expect(text.fields.s.filter).toEqual(['=', '!=', '<', '>', '<=', '>=', 'in', 'like'])
	})

	it('negation and nesting do not get around it', () => {
		const c: Condition = { op: 'and', v: [{ op: '=', s: 'note', v: 'x', not: true }] }
		expect(() => def.filter(c)).toThrow(InputError)
	})

	it('keeps the key as the tie-breaker without it being sortable', () => {
		const noSort = createTableDef({
			dialect: sqlite,
			name: 't',
			fields: { id: 'int', a: { type: 'text', sortable: true } },
		})
		expect(() => noSort.order([{ field: 'id' }])).toThrow(InputError)
		expect(() => noSort.order([{ field: 'a' }])).not.toThrow()
		expect(noSort.query({ order: [{ field: 'a' }] }).list.sql).toContain('"t"."id" ASC')
	})

	it('rejects writes to read-only fields, and computed fields are always read-only', () => {
		expect(() => def.write({ owner: 'me' })).toThrow(/read-only/)
		expect(def.write({ name: 'a' }).values).toEqual({ name: 'a' })
		const computed = createTableDef({
			dialect: sqlite,
			name: 't',
			fields: { id: 'int', x: { type: 'text', expr: raw('1') } },
		})
		expect(computed.fields.x.readonly).toBe(true)
		expect(() => computed.write({ x: 'a' } as any)).toThrow(/read-only/)
	})

	it('describes each field for a client', () => {
		expect(def.fields.id).toEqual({
			kind: 'column',
			type: 'int',
			nullable: false,
			sortable: true,
			filter: [],
			readonly: false,
		})
		expect(def.fields.name).toMatchObject({
			sortable: true,
			filter: ['=', 'like'],
			readonly: false,
		})
		expect(def.fields.owner).toMatchObject({ sortable: false, filter: [], readonly: true })
		expect(def.fields.tags).toMatchObject({ kind: 'assoc', sortable: false, filter: ['has'] })
	})

	it('rejects bad definitions', () => {
		const make = (f: object) => () =>
			createTableDef({ dialect: sqlite, name: 't', fields: { id: 'int', f } as any })
		expect(make({ type: 'text', filter: ['nope'] })).toThrow(TypeError)
		expect(make({ type: 'int', filter: ['like'] })).toThrow(TypeError) // like is for text
		expect(make({ type: 'text', filter: ['null'] })).toThrow(TypeError) // not nullable
		expect(make({ type: 'int', assoc: ['a', 'b', 'c'], sortable: true })).toThrow(TypeError)
		expect(make({ type: 'int', assoc: ['a', 'b', 'c'], filter: ['='] })).toThrow(TypeError)
	})
})

describe('resource', () => {
	const make = (field: any) => () =>
		createTableDef({ dialect: sqlite, name: 't', fields: { id: 'int', f: field } })
	const assoc: [string, string, string] = ['t_tags', 't_id', 'tag_id']

	it('is in the field info of an association or a column of related ids only', () => {
		const t = createTableDef({
			dialect: sqlite,
			name: 't',
			fields: {
				id: 'int',
				name: 'text',
				tags: open({ type: 'int', assoc, resource: 'tags' }),
				labels: open({ type: 'text', assoc }),
				owner_id: open({ type: 'int', nullable: true, resource: 'users' }),
				slug: open({ type: 'text', resource: 'pages' }),
			},
		})
		expect(t.fields.tags.resource).toBe('tags')
		expect(t.fields.owner_id.resource).toBe('users')
		expect(t.fields.slug.resource).toBe('pages')
		expect('resource' in t.fields.labels).toBe(false)
		expect('resource' in t.fields.name).toBe(false)
	})

	it('needs an association or an int or text field, and a name', () => {
		expect(make({ type: 'real', resource: 'x' })).toThrow(TypeError)
		expect(make({ type: 'json', resource: 'x' })).toThrow(TypeError)
		expect(make({ type: 'blob', resource: 'x' })).toThrow(TypeError)
		expect(make({ type: 'int', resource: '' })).toThrow(TypeError)
		expect(make({ type: 'int', resource: 5 })).toThrow(TypeError)
		expect(make({ type: 'int', assoc, resource: '' })).toThrow(TypeError)
		expect(make({ type: 'int', assoc, resource: 'x' })).not.toThrow()
		expect(make({ type: 'text', resource: 'x' })).not.toThrow()
	})
})

describe('page edge cases', () => {
	const t = createTableDef({
		dialect: sqlite,
		name: 't',
		fields: { id: 'int' },
		limits: { maxLimit: 50 },
	})

	it('clamps limit and rejects invalid offsets', () => {
		expect(t.page({ limit: 0 }).values).toEqual([0, 0])
		expect(t.page({ limit: 1.9 }).values).toEqual([1, 0])
		expect(t.page({ limit: -5 }).values).toEqual([50, 0])
		expect(t.page({ limit: NaN }).values).toEqual([50, 0])
		expect(t.page({ limit: Infinity }).values).toEqual([50, 0])
		expect(() => t.page({ offset: -1 })).toThrow(/offset/)
		expect(() => t.page({ offset: 1.5 })).toThrow(/offset/)
		expect(() => t.page({ offset: NaN })).toThrow(/offset/)
		expect(() => t.page({ offset: Infinity })).toThrow(/offset/)
	})
})

describe('dialect', () => {
	it('requires dialect explicitly and sqlite satisfies Dialect', () => {
		expect(() => createTableDef({ name: 't', fields: { id: 'int' } } as any)).toThrow(TypeError)
		const _sqlite: Dialect = sqlite
		expect(_sqlite.sortsAfter).toBeTypeOf('function')
	})
})
