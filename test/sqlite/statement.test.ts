import { describe, it, expect, beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'

import { raw } from '#/core/index.js'
import { createTagStore } from '#/node/index.js'
import { deleteFrom, excluded, insertInto, onConflict, updateSet } from '#/sqlite/index.js'
import { SEED, createDb } from '../fixtures.js'

let db: DatabaseSync
let sql: ReturnType<typeof createTagStore>

beforeEach(() => {
	db = createDb(SEED)
	sql = createTagStore(db)
})

describe('statements', () => {
	it('insertInto quotes columns, skips undefined, and composes with RETURNING', () => {
		const f = sql.raw`${insertInto('projects', { id: 10, name: 'x', status: undefined })} RETURNING *`
		expect(f.sql).toBe('INSERT INTO "projects" ("id","name") VALUES (?,?) RETURNING *')
		expect(sql.get(f)).toEqual({ id: 10, name: 'x', status: null })
	})

	it('insertInto with no values uses DEFAULT VALUES', () => {
		expect(insertInto('tags', {}).sql).toBe('INSERT INTO "tags" DEFAULT VALUES')
	})

	it('qualified table names are quoted per part', () => {
		expect(insertInto(['main', 'tags'], { id: 1 }).sql).toBe(
			'INSERT INTO "main"."tags" ("id") VALUES (?)',
		)
	})

	it('onConflict DO NOTHING', () => {
		const c = onConflict(['id'], null)
		expect(c.sql).toBe('ON CONFLICT ("id") DO NOTHING')
		expect(sql.run`${insertInto('projects', { id: 1, name: 'zzz' })} ${c}`.changes).toBe(0)
	})

	it('DO NOTHING only ignores the given target; other constraints still fail', () => {
		const c = onConflict(['id'], null)
		expect(() => sql.run`${insertInto('projects', { id: 9, name: 'alpha' })} ${c}`).toThrow(
			/UNIQUE/,
		)
	})

	it('onConflict update from excluded vs explicit values vs null', () => {
		const c = onConflict(['id'], ['name'])
		expect(c.sql).toBe('ON CONFLICT ("id") DO UPDATE SET "name"=excluded."name"')
		sql.run`${insertInto('projects', { id: 1, name: 'renamed', status: 'x' })} ${c}`
		expect(sql.get`SELECT name, status FROM projects WHERE id = 1`).toEqual({
			name: 'renamed',
			status: 'open',
		})

		// null is SQL NULL, not "excluded"
		const n = onConflict(['id'], { status: null, name: excluded('name') })
		sql.run`${insertInto('projects', { id: 1, name: 'again' })} ${n}`
		expect(sql.get`SELECT name, status FROM projects WHERE id = 1`).toEqual({
			name: 'again',
			status: null,
		})
	})

	it('onConflict DO UPDATE needs a target and columns', () => {
		expect(() => onConflict([], ['a'])).toThrow(TypeError)
		expect(() => onConflict(['id'], [])).toThrow(TypeError)
	})

	it('updateSet leaves undefined unchanged, assigns null, and omits empty WHERE', () => {
		const f = updateSet('projects', { name: 'n', status: null, id: undefined }, sql.raw`id = ${2}`)!
		expect(f.sql).toBe('UPDATE "projects" SET "name"=?,"status"=? WHERE id = ?')
		sql.run(f)
		expect(sql.get`SELECT name, status FROM projects WHERE id = 2`).toEqual({
			name: 'n',
			status: null,
		})
		expect(updateSet('projects', { name: undefined }, sql.raw`id = 1`)).toBeNull()
		expect(updateSet('projects', { name: 'x' })!.sql).toBe('UPDATE "projects" SET "name"=?')
		expect(updateSet('projects', { name: 'x' }, raw(''))!.sql).toBe(
			'UPDATE "projects" SET "name"=?',
		)
	})

	it('deleteFrom omits empty WHERE', () => {
		expect(deleteFrom('tags').sql).toBe('DELETE FROM "tags"')
		expect(deleteFrom('tags', raw('')).sql).toBe('DELETE FROM "tags"')
		expect(sql.run(deleteFrom('tags', sql.raw`id = ${4}`)).changes).toBe(1)
	})
})
