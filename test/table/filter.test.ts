import { describe, it, expect, beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'

import { raw } from '#/core/index.js'
import { createTagStore } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { InputError, fieldCondition } from '#/table/index.js'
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

	describe('filter', () => {
		it('empty filter matches everything', () => {
			expect(ids(def.filter())).toEqual([1, 2, 3])
			expect(ids(def.filter(null))).toEqual([1, 2, 3])
		})

		it('comparisons, like, in, null, expression fields and renamed columns', () => {
			expect(ids(def.filter({ op: '=', s: 'status', v: 'open' }))).toEqual([1])
			expect(ids(def.filter({ op: '>', s: 'id', v: 1 }))).toEqual([2, 3])
			expect(ids(def.filter({ op: 'like', s: 'name', v: '%a' }))).toEqual([1, 2, 3])
			expect(ids(def.filter({ op: 'like', s: 'label', v: 'al%' }))).toEqual([1])
			expect(ids(def.filter({ op: 'in', s: 'id', v: [1, 3, 9] }))).toEqual([1, 3])
			expect(ids(def.filter({ op: 'null', s: 'status' }))).toEqual([2])
			expect(ids(def.filter({ op: '=', s: 'shout', v: 'BETA' }))).toEqual([2])
		})

		it('empty lists and groups', () => {
			expect(ids(def.filter({ op: 'in', s: 'id', v: [] }))).toEqual([])
			expect(ids(def.filter({ op: 'hasAny', s: 'tags', v: [] }))).toEqual([])
			expect(ids(def.filter({ op: 'hasAll', s: 'tags', v: [] }))).toEqual([1, 2, 3])
			expect(ids(def.filter({ op: 'and', v: [] }))).toEqual([1, 2, 3])
			expect(ids(def.filter({ op: 'or', v: [] }))).toEqual([])
		})

		it('associations: has, hasAny, hasAll ignore duplicate ids', () => {
			expect(ids(def.filter({ op: 'has', s: 'tags', v: 1 }))).toEqual([1, 3])
			expect(ids(def.filter({ op: 'hasAny', s: 'tags', v: [2, 2, 4] }))).toEqual([1])
			expect(ids(def.filter({ op: 'hasAll', s: 'tags', v: [1, 2, 2] }))).toEqual([1])
			expect(ids(def.filter({ op: 'has', s: 'members', v: 2 }))).toEqual([1])
		})

		it('groups, nested and combined', () => {
			const f = def.filter({
				op: 'and',
				v: [
					{ op: 'has', s: 'tags', v: 1 },
					{
						op: 'or',
						v: [
							{ op: '=', s: 'status', v: 'done' },
							{ op: 'has', s: 'members', v: 1 },
						],
					},
				],
			})
			expect(ids(f)).toEqual([1, 3])
		})

		it('negation is the complement of a match: NULL is not a match, so `not` includes it', () => {
			// beta has NULL status
			expect(ids(def.filter({ op: '=', s: 'status', v: 'open' }))).toEqual([1])
			expect(ids(def.filter({ op: '=', s: 'status', v: 'open', not: true }))).toEqual([2, 3])
			expect(ids(def.filter({ op: '!=', s: 'status', v: 'open' }))).toEqual([2, 3])
			expect(ids(def.filter({ op: '!=', s: 'status', v: 'open', not: true }))).toEqual([1])
			expect(ids(def.filter({ op: 'null', s: 'status', not: true }))).toEqual([1, 3])
			expect(ids(def.filter({ op: 'in', s: 'status', v: ['open'], not: true }))).toEqual([2, 3])
			// group negation follows De Morgan with two-valued leaves
			const g: Condition = {
				op: 'or',
				v: [
					{ op: '=', s: 'status', v: 'open' },
					{ op: '=', s: 'status', v: 'done' },
				],
			}
			expect(ids(def.filter({ ...g, not: true }))).toEqual([2])
			expect(ids(def.filter({ op: 'has', s: 'tags', v: 1, not: true }))).toEqual([2])
			expect(ids(def.filter({ op: 'hasAll', s: 'tags', v: [], not: true }))).toEqual([])
		})

		it('negating a group is the complement even when the group itself is NULL', () => {
			// an empty AND is true and an empty OR is false
			expect(ids(def.filter({ op: 'and', v: [], not: true }))).toEqual([])
			expect(ids(def.filter({ op: 'or', v: [], not: true }))).toEqual([1, 2, 3])
			// for beta (NULL status), `status = 'open' AND id IN (2)` is NULL, not false
			const g: Condition = {
				op: 'and',
				v: [
					{ op: '=', s: 'status', v: 'open' },
					{ op: 'in', s: 'id', v: [2] },
				],
			}
			expect(ids(def.filter(g))).toEqual([])
			expect(ids(def.filter({ ...g, not: true }))).toEqual([1, 2, 3])
		})

		it('rejects what it cannot understand instead of dropping it', () => {
			const bad = (c: unknown) => expect(() => def.filter(c as any)).toThrow(InputError)
			bad({ op: '=', s: 'nope', v: 1 }) // unknown field
			bad({ op: '=', s: 'status', v: null }) // null comparison: use `null`
			bad({ op: '=', s: 'status' }) // missing value
			bad({ op: '=', s: 'status', v: {} })
			bad({ op: 'like', s: 'name', v: 123 })
			bad({ op: 'like', s: 'name' })
			bad({ op: 'in', s: 'id', v: 'abc' })
			bad({ op: 'in', s: 'id', v: [1, null] })
			bad({ op: '=', s: 'tags', v: 1 }) // scalar op on association
			bad({ op: 'has', s: 'name', v: 1 }) // association op on scalar
			bad({ op: 'has', s: 'tags', v: null })
			bad({ op: 'hasAny', s: 'tags', v: 1 })
			bad({ op: 'hasAny', s: 'tags', v: ['a', 1.5] })
		})

		it('does not treat field names as SQL', () => {
			expect(() => def.filter({ op: '=', s: '1=1 OR name', v: 'zzz' })).toThrow(InputError)
			expect(() => def.filter({ op: '=', s: '__proto__', v: 1 })).toThrow(InputError)
			expect(() => def.filter({ op: '=', s: 'constructor', v: 1 })).toThrow(InputError)
		})

		it('binds values rather than inlining them', () => {
			const f = def.filter({ op: '=', s: 'name', v: "x' OR '1'='1" })
			expect(f.sql).not.toContain("'1'='1")
			expect(ids(f)).toEqual([])
		})
	})
})

describe('filter values', () => {
	it('are checked against the type of the field for `in`', () => {
		const def = createTableDef({
			dialect: sqlite,
			name: 't',
			fields: { id: 'int', n: { type: 'int', filter: true }, s: { type: 'text', filter: true } },
		})
		const bad = (s: string, v: unknown) =>
			expect(() => def.filter({ op: 'in', s, v: v as any })).toThrow(InputError)
		bad('n', '1,2')
		bad('n', [1, null])
		bad('n', [1, [2]])
		bad('n', [NaN])
		bad('n', ['1'])
		bad('s', [1])
		expect(def.filter({ op: 'in', s: 'n', v: [1, 1, 2] }).values).toEqual(['[1,2]'])
	})

	it('accept the conditions that fieldCondition builds', () => {
		const tags: [string, string, string] = ['project_tags', 'project_id', 'tag_id']
		const t = createTableDef({
			dialect: sqlite,
			name: 'projects',
			fields: {
				id: open('int'),
				name: open({ type: 'text', nullable: true }),
				tags: open({ type: 'int', assoc: tags }),
			},
		})
		for (const c of [
			fieldCondition('id', t.fields.id, '<', '9'),
			fieldCondition('name', t.fields.name, 'contains', 'x'),
			fieldCondition('tags', t.fields.tags, 'hasAll', ['1']),
			fieldCondition('name', t.fields.name, 'null', '', { not: true }),
		]) {
			expect(() => t.filter(c)).not.toThrow()
		}
	})
})
