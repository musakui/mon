import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { createDriver } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { createRepo, describeError } from '#/store/index.js'
import type { Driver } from '#/store/types.d.ts'
import { InputError } from '#/table/index.js'

let db: DatabaseSync
let projects: ReturnType<typeof makeProjects>
let users: ReturnType<typeof makeUsers>

/** A foreign key column: `projects.owner_id` refers to `users.id` */
const makeProjects = (sql: Driver) =>
	createRepo({
		sql,
		table: createTableDef({
			dialect: sqlite,
			name: 'projects',
			fields: {
				id: 'int',
				name: 'text',
				owner_id: { type: 'int', nullable: true, filter: true, sortable: true, resource: 'users' },
			},
		}),
	})

/** The inverse: the ids of the projects that refer to a user, which are read only */
const makeUsers = (sql: Driver) =>
	createRepo({
		sql,
		table: createTableDef({
			dialect: sqlite,
			name: 'users',
			fields: {
				id: 'int',
				name: 'text',
				projects: {
					type: 'int',
					assoc: ['projects', 'owner_id', 'id'],
					readonly: true,
					filter: true,
					resource: 'projects',
				},
			},
		}),
	})

beforeEach(() => {
	db = new DatabaseSync(':memory:')
	db.exec(`
		PRAGMA foreign_keys = ON;
		CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
		CREATE TABLE projects (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			owner_id INTEGER REFERENCES users(id)
		);
		INSERT INTO users VALUES (1, 'ann'), (2, 'bob');
	`)
	const sql = createDriver(db)
	projects = makeProjects(sql)
	users = makeUsers(sql)
})

describe('a foreign key column', () => {
	it('is a column that takes a related id or null, and filters and sorts like one', async () => {
		await projects.insert({ id: 1, name: 'a', owner_id: 2 })
		await projects.insert({ id: 2, name: 'b', owner_id: null })
		await projects.insert({ id: 3, name: 'c', owner_id: 1 })
		expect((await projects.get(1))?.owner_id).toBe(2)
		expect((await projects.get(2))?.owner_id).toBeNull()
		expect(
			(await projects.list({ filter: { op: 'in', s: 'owner_id', v: [1, 2] } })).map((p) => p.id),
		).toEqual([1, 3])
		expect(
			(await projects.list({ filter: { op: 'null', s: 'owner_id' } })).map((p) => p.id),
		).toEqual([2])
		expect((await projects.list({ order: [{ field: 'owner_id' }] })).map((p) => p.id)).toEqual([
			2, 3, 1,
		])
		expect((await projects.update(1, { owner_id: null }))?.owner_id).toBeNull()
		await expect(projects.insert({ id: 4, name: 'd', owner_id: 'x' as never })).rejects.toThrow(
			InputError,
		)
	})

	it('is checked by the database, which a client sees as a failed constraint', async () => {
		let err: unknown
		try {
			await projects.insert({ id: 1, name: 'a', owner_id: 99 })
		} catch (e) {
			err = e
		}
		expect(err).toBeDefined()
		expect(describeError(err, { dialect: sqlite }).status).toBe(422)
		expect(await projects.count()).toBe(0)
	})

	it('cannot leave a reference dangling by deleting the related item', async () => {
		await projects.insert({ id: 1, name: 'a', owner_id: 1 })
		expect(() => db.exec('DELETE FROM users WHERE id = 1')).toThrow(/FOREIGN KEY/)
	})
})

describe('the inverse of a foreign key column', () => {
	it('lists the ids of the items that refer to it, and filters by them', async () => {
		await projects.insert({ id: 1, name: 'a', owner_id: 1 })
		await projects.insert({ id: 2, name: 'b', owner_id: 1 })
		await projects.insert({ id: 3, name: 'c', owner_id: 2 })
		expect((await users.list()).map((u) => [u.id, [...u.projects].sort()])).toEqual([
			[1, [1, 2]],
			[2, [3]],
		])
		expect(
			(await users.list({ filter: { op: 'has', s: 'projects', v: 3 } })).map((u) => u.id),
		).toEqual([2])
		expect(
			(await users.list({ filter: { op: 'hasAll', s: 'projects', v: [1, 2] } })).map((u) => u.id),
		).toEqual([1])
	})

	it('cannot be written through, the column belongs to the other table', async () => {
		await expect(users.update(1, { projects: [1] } as never)).rejects.toThrow(/read-only/)
		await expect(users.insert({ id: 3, name: 'cy', projects: [] } as never)).rejects.toThrow(
			/read-only/,
		)
	})
})
