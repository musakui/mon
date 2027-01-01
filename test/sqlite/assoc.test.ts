import { describe, it, expect, beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'

import { ident } from '#/core/index.js'
import { createTagStore } from '#/node/index.js'
import { assoc, deleteFrom } from '#/sqlite/index.js'
import { TAGS, MEMBERS, SEED, createDb } from '../fixtures.js'

let db: DatabaseSync
let sql: ReturnType<typeof createTagStore>

beforeEach(() => {
	db = createDb(SEED)
	sql = createTagStore(db)
})

const sorted = (v: unknown) => (JSON.parse(v as string) as number[]).sort()

describe('associations', () => {
	const owner = ident('p', 'id')

	it('projects several associations without multiplying rows, empty as []', () => {
		const rows = sql.all`SELECT p.id, ${assoc.related(TAGS, owner)} AS tags, ${assoc.related(MEMBERS, owner)} AS members
				FROM projects p ORDER BY p.id`
		expect(sorted(rows[0].tags)).toEqual([1, 2, 3])
		expect(sorted(rows[0].members)).toEqual([1, 2])
		expect(rows[1].tags).toBe('[]')
		expect(rows[1].members).toBe('[]')
		expect(sorted(rows[2].tags)).toEqual([1])
	})

	it('has / hasAny / hasAll predicates', () => {
		const ids = (where: ReturnType<typeof sql.raw>) =>
			sql.all`SELECT p.id FROM projects p WHERE ${where} ORDER BY p.id`.map((r) => r.id)

		expect(ids(assoc.has(TAGS, owner, 1))).toEqual([1, 3])
		expect(ids(assoc.hasAny(TAGS, owner, [2, 4]))).toEqual([1])
		expect(ids(assoc.hasAny(TAGS, owner, []))).toEqual([])
		expect(ids(assoc.hasAll(TAGS, owner, [1, 2, 2]))).toEqual([1])
		expect(ids(assoc.hasAll(TAGS, owner, []))).toEqual([1, 2, 3])
		expect(ids(assoc.hasAll(TAGS, owner, [1, 4]))).toEqual([])
	})

	const replace = (id: number, ids: number[]) => {
		for (const f of assoc.replace(TAGS, id, ids)) sql.run(f)
		return sorted(
			sql.get`SELECT json_group_array(tag_id) AS t FROM project_tags WHERE project_id = ${id}`!.t,
		)
	}

	it('replaces the set: adds, removes, ignores duplicates, clears with []', () => {
		expect(replace(1, [2, 3, 4, 4])).toEqual([2, 3, 4])
		expect(replace(1, [2, 3, 4])).toEqual([2, 3, 4]) // idempotent
		expect(replace(1, [])).toEqual([])
		expect(sql.get`SELECT COUNT(*) AS n FROM project_tags WHERE project_id = 3`!.n).toBe(1)
	})

	it('only touches changed rows', () => {
		const [del, add] = assoc.replace(TAGS, 1, [2, 3, 4])
		expect(sql.run(del).changes).toBe(1) // tag 1
		expect(sql.run(add).changes).toBe(1) // tag 4
	})

	const inTx = (fn: () => void) => {
		db.exec('BEGIN')
		try {
			fn()
			db.exec('COMMIT')
		} catch (e) {
			db.exec('ROLLBACK')
			throw e
		}
	}

	it('a foreign key failure rolls back the whole unit of work', () => {
		expect(() =>
			inTx(() => {
				sql.run`UPDATE projects SET name = 'changed' WHERE id = 1`
				for (const f of assoc.replace(TAGS, 1, [2, 99])) sql.run(f)
			}),
		).toThrow(/FOREIGN KEY/)
		expect(sql.get`SELECT name FROM projects WHERE id = 1`!.name).toBe('alpha')
		expect(
			sorted(
				sql.get`SELECT json_group_array(tag_id) AS t FROM project_tags WHERE project_id = 1`!.t,
			),
		).toEqual([1, 2, 3])
	})

	it('clears associations without deleting related items, so the parent can be deleted', () => {
		expect(() => sql.run(deleteFrom('projects', sql.raw`id = 1`))).toThrow(/FOREIGN KEY/)
		inTx(() => {
			sql.run(assoc.clear(TAGS, 1))
			sql.run(assoc.clear(MEMBERS, 1))
			sql.run(deleteFrom('projects', sql.raw`id = 1`))
		})
		expect(sql.get`SELECT COUNT(*) AS n FROM tags`!.n).toBe(4)
		expect(sql.get`SELECT COUNT(*) AS n FROM users`!.n).toBe(3)
	})
})
