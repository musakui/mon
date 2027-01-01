import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { tag as sql } from '#/core/index.js'
import { createTagStore } from '#/node/index.js'

let db: DatabaseSync

beforeEach(() => {
	db = new DatabaseSync(':memory:')
	db.exec(`
		PRAGMA foreign_keys = ON;
		CREATE TABLE t (i INTEGER);
		INSERT INTO t VALUES (1), (2), (3);
		CREATE TABLE p (id INTEGER PRIMARY KEY);
		CREATE TABLE c (pid INTEGER REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED);
	`)
})

describe('createTagStore', () => {
	it('runs tagged templates', () => {
		const s = createTagStore(db)
		expect(s.get`SELECT ${5} AS v`).toEqual({ v: 5 })
		expect(s.all`SELECT i FROM t ORDER BY i`.map((r) => r.i)).toEqual([1, 2, 3])
		expect(s.run`INSERT INTO t VALUES (${4})`.changes).toBe(1)
	})

	it('executes an already built fragment', () => {
		const s = createTagStore(db)
		const f = sql`SELECT i FROM t WHERE i > ${1} ORDER BY i`
		expect(s.all(f).map((r) => r.i)).toEqual([2, 3])
		expect(s.get(sql`SELECT ${1}+${2} AS v`)).toEqual({ v: 3 })
		expect([...s.iterate(f)].map((r) => r.i)).toEqual([2, 3])
		const [st, ...params] = s.statement(f)
		expect(st.all(...params).map((r) => r.i)).toEqual([2, 3])
		expect(s.run`DELETE FROM t WHERE i = ${3}`.changes).toBe(1)
	})

	it('keeps the native database accessible', () => {
		const s = createTagStore(db)
		expect(s.db).toBe(db)
	})

	it('reuses cached statements and evicts the least recently used', () => {
		const s = createTagStore(db, 2)
		const a = s.prepare('SELECT 1 AS a')
		expect(s.prepare('SELECT 1 AS a')).toBe(a)
		s.prepare('SELECT 2')
		s.prepare('SELECT 1 AS a') // bump
		s.prepare('SELECT 3') // evicts `SELECT 2`
		expect(s.size).toBe(2)
		expect(s.prepare('SELECT 1 AS a')).toBe(a)
		s.clear()
		expect(s.size).toBe(0)
	})

	it('validates capacity', () => {
		expect(() => createTagStore(db, 0)).toThrow(RangeError)
	})

	it('allows the same SQL to be iterated concurrently', () => {
		const s = createTagStore(db)
		const a = s.iterate`SELECT i FROM t ORDER BY i`
		expect(a.next().value).toEqual({ i: 1 })
		const b = s.iterate`SELECT i FROM t ORDER BY i`
		expect(b.next().value).toEqual({ i: 1 })
		expect([...a].map((r) => r.i)).toEqual([2, 3])
		expect([...b].map((r) => r.i)).toEqual([2, 3])
	})

	it('allows running the same SQL while iterating it', () => {
		const s = createTagStore(db)
		const seen: unknown[] = []
		for (const r of s.iterate`SELECT i FROM t ORDER BY i`) {
			seen.push(r.i, s.get`SELECT i FROM t ORDER BY i`?.i)
		}
		expect(seen).toEqual([1, 1, 2, 1, 3, 1])
	})

	it('releases the statement when iteration ends early', () => {
		const s = createTagStore(db)
		for (const _ of s.iterate`SELECT i FROM t`) break
		const cached = s.prepare('SELECT i FROM t')
		expect(s.prepare('SELECT i FROM t')).toBe(cached)
	})

	it('keeps caching after an iterator is abandoned', () => {
		const s = createTagStore(db)
		s.iterate`SELECT i FROM t`.next()
		const cached = s.prepare('SELECT i FROM t')
		expect(s.prepare('SELECT i FROM t')).toBe(cached)
	})

	it('survives eviction during iteration', () => {
		const s = createTagStore(db, 1)
		const it = s.iterate`SELECT i FROM t ORDER BY i`
		it.next()
		s.get`SELECT 1 AS a`
		s.get`SELECT 2 AS b`
		expect([...it].map((r) => r.i)).toEqual([2, 3])
	})
})
