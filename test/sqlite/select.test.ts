import { describe, it, expect, beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'

import { raw } from '#/core/index.js'
import { createTagStore } from '#/node/index.js'
import { classifyError, like, limitOffset, sortsAfter } from '#/sqlite/index.js'
import { SEED, createDb } from '../fixtures.js'

let db: DatabaseSync
let sql: ReturnType<typeof createTagStore>

beforeEach(() => {
	db = createDb(SEED)
	sql = createTagStore(db)
})

describe('select helpers', () => {
	it('limitOffset needs a LIMIT for an OFFSET', () => {
		expect(limitOffset().sql).toBe('LIMIT ? OFFSET ?')
		expect(limitOffset(10).values).toEqual([10, 0])
		expect(limitOffset(10, 5).sql).toBe('LIMIT ? OFFSET ?')
		expect(limitOffset(undefined, 5).sql).toBe('LIMIT ? OFFSET ?')
		expect(sql.all`SELECT id FROM tags ORDER BY id ${limitOffset(undefined, 3)}`).toEqual([
			{ id: 4 },
		])
	})

	it('like matches with the wildcards of the pattern', () => {
		const names = (p: string) =>
			sql.all`SELECT name FROM projects WHERE ${like(raw('name'), p)} ORDER BY id`.map(
				(r) => r.name,
			)
		expect(names('%a')).toEqual(['alpha', 'beta', 'gamma'])
		expect(names('al%')).toEqual(['alpha'])
		expect(names('_eta')).toEqual(['beta'])
	})

	it('sortsAfter treats NULL as the smallest value', () => {
		const ids = (v: string | number | null, desc: boolean) =>
			sql.all`SELECT id FROM projects WHERE ${sortsAfter(raw('status'), v, desc)} ORDER BY id`.map(
				(r) => r.id,
			)
		// statuses: alpha=open, beta=NULL, gamma=done
		expect(ids(null, false)).toEqual([1, 3])
		expect(ids(null, true)).toEqual([])
		expect(ids('done', false)).toEqual([1])
		expect(ids('done', true)).toEqual([2])
		expect(sortsAfter(raw('status'), null, true).sql).toBe('FALSE')
		expect(sortsAfter(raw('status'), 'done', true, true).sql).toBe('(status < ? OR status IS NULL)')
		expect(sortsAfter(raw('status'), 'done', true, false).sql).toBe('status < ?')
	})
})

describe('classifyError', () => {
	it('classifies node:sqlite, better-sqlite3, and sqlite-wasm constraint errors', () => {
		// node:sqlite
		expect(classifyError({ code: 'ERR_SQLITE_ERROR', errcode: 1555 })).toBe('conflict')
		expect(classifyError({ code: 'ERR_SQLITE_ERROR', errcode: 2067 })).toBe('conflict')
		expect(classifyError({ code: 'ERR_SQLITE_ERROR', errcode: 787 })).toBe('constraint')
		expect(classifyError({ code: 'ERR_SQLITE_ERROR', errcode: 1 })).toBeNull()

		// better-sqlite3
		expect(classifyError({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' })).toBe('conflict')
		expect(classifyError({ code: 'SQLITE_CONSTRAINT_UNIQUE' })).toBe('conflict')
		expect(classifyError({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' })).toBe('constraint')
		expect(classifyError({ code: 'SQLITE_CONSTRAINT_NOTNULL' })).toBe('constraint')
		expect(classifyError({ code: 'SQLITE_CONSTRAINT_CHECK' })).toBe('constraint')
		expect(classifyError({ code: 'SQLITE_CONSTRAINT' })).toBe('constraint')
		expect(classifyError({ code: 'SQLITE_ERROR' })).toBeNull()

		// SQLite WASM
		expect(classifyError({ resultCode: 1555 })).toBe('conflict')
		expect(classifyError({ resultCode: 2067 })).toBe('conflict')
		expect(classifyError({ resultCode: 787 })).toBe('constraint')
		expect(classifyError({ resultCode: 1299 })).toBe('constraint')
		expect(classifyError({ resultCode: 1 })).toBeNull()

		expect(classifyError(null)).toBeNull()
		expect(classifyError(new Error('boom'))).toBeNull()
	})
})
