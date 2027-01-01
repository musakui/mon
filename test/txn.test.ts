import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { tag } from '#/core/index.js'
import { createDriver, createTagStore, savepoint, transaction } from '#/node/index.js'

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

describe('savepoint', () => {
	const values = () =>
		db
			.prepare('SELECT i FROM t ORDER BY i')
			.all()
			.map((r) => r.i)

	it('keeps the work of a savepoint that returns', () => {
		const r = transaction(db, () => savepoint(db, () => db.exec('INSERT INTO t VALUES (4)')))
		expect(r).toBeUndefined()
		expect(values()).toEqual([1, 2, 3, 4])
	})

	it('undoes only its own work when it throws, and rethrows', () => {
		transaction(db, () => {
			db.exec('INSERT INTO t VALUES (4)')
			expect(() =>
				savepoint(db, () => {
					db.exec('INSERT INTO t VALUES (5)')
					throw new Error('nope')
				}),
			).toThrow('nope')
			db.exec('INSERT INTO t VALUES (6)')
		})
		expect(values()).toEqual([1, 2, 3, 4, 6])
	})

	it('nests, and the outer transaction can still roll everything back', () => {
		expect(() =>
			transaction(db, () => {
				savepoint(db, () => {
					db.exec('INSERT INTO t VALUES (4)')
					expect(() => savepoint(db, () => db.exec('INSERT INTO t VALUES (5) -- ok'))).not.toThrow()
					try {
						savepoint(db, () => {
							db.exec('INSERT INTO t VALUES (6)')
							throw new Error('inner')
						})
					} catch {}
				})
				expect(values()).toEqual([1, 2, 3, 4, 5])
				throw new Error('outer')
			}),
		).toThrow('outer')
		expect(values()).toEqual([1, 2, 3])
	})

	it('needs a transaction, and a synchronous function', () => {
		expect(() => savepoint(db, () => 1)).toThrow('require a transaction')
		transaction(db, () => {
			expect(() => savepoint(db, (async () => 1) as never)).toThrow('synchronous')
			// the failed savepoint was undone and released
			expect(db.isTransaction).toBe(true)
		})
	})

	it('quotes custom savepoint names and rejects invalid ones', () => {
		transaction(db, () => {
			savepoint(db, () => db.exec('INSERT INTO t VALUES (4)'), { name: 'a "b"; DROP TABLE t; --' })
			expect(() =>
				savepoint(
					db,
					() => {
						db.exec('INSERT INTO t VALUES (5)')
						throw new Error('rollback')
					},
					{ name: 'with space' },
				),
			).toThrow('rollback')
			expect(() => savepoint(db, () => 1, { name: '' })).toThrow(TypeError)
			expect(() => savepoint(db, () => 1, { name: 'a\0b' })).toThrow(TypeError)
		})
		expect(values()).toEqual([1, 2, 3, 4])
	})
})

describe('transaction', () => {
	const count = (table: string) =>
		(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n

	it('commits and returns the result', () => {
		const s = createTagStore(db)
		const r = transaction(db, () => {
			s.run`INSERT INTO p VALUES (1)`
			return 'ok'
		})
		expect(r).toBe('ok')
		expect(count('p')).toBe(1)
		expect(db.isTransaction).toBe(false)
	})

	it('rolls back and rethrows the original error', () => {
		const s = createTagStore(db)
		const err = new Error('boom')
		expect(() =>
			transaction(db, () => {
				s.run`INSERT INTO p VALUES (1)`
				throw err
			}),
		).toThrow(err)
		expect(count('p')).toBe(0)
		expect(db.isTransaction).toBe(false)
	})

	it('composes native and wrapped statements in one transaction', () => {
		const s = createTagStore(db)
		expect(() =>
			transaction(db, () => {
				db.prepare('INSERT INTO p VALUES (1)').run()
				s.run`INSERT INTO p VALUES (2)`
				s.run`INSERT INTO p VALUES (1)` // unique violation
			}),
		).toThrow()
		expect(count('p')).toBe(0)
	})

	it('rolls back when COMMIT fails (deferred foreign key)', () => {
		const s = createTagStore(db)
		expect(() =>
			transaction(db, () => {
				s.run`INSERT INTO p VALUES (1)`
				s.run`INSERT INTO c VALUES (99)`
			}),
		).toThrow(/FOREIGN KEY/)
		expect(db.isTransaction).toBe(false)
		expect(count('p')).toBe(0)
		expect(count('c')).toBe(0)
	})

	it('rejects nesting without disturbing the outer transaction', () => {
		const s = createTagStore(db)
		transaction(db, () => {
			s.run`INSERT INTO p VALUES (1)`
			expect(() => transaction(db, () => 1)).toThrow(/nested/)
			expect(db.isTransaction).toBe(true)
		})
		expect(count('p')).toBe(1)
	})

	it('rejects async callbacks and rolls back', () => {
		const s = createTagStore(db)
		expect(() =>
			transaction(db, (async () => s.run`INSERT INTO p VALUES (1)`) as () => unknown),
		).toThrow(/synchronous/)
		expect(db.isTransaction).toBe(false)
		expect(count('p')).toBe(0)
	})

	it('throws SuppressedError when rollback fails after an error', () => {
		const orig = new Error('body failed')
		const fake = {
			isTransaction: false,
			exec(sql: string) {
				if (sql.startsWith('BEGIN')) fake.isTransaction = true
				else if (sql === 'ROLLBACK') throw new Error('rollback boom')
			},
		}
		let caught: unknown
		try {
			transaction(fake as unknown as DatabaseSync, () => {
				throw orig
			})
		} catch (e) {
			caught = e
		}
		expect(caught).toBeInstanceOf(SuppressedError)
		expect((caught as SuppressedError).suppressed).toBe(orig)
		expect((caught as SuppressedError).error).toEqual(new Error('rollback boom'))
	})
})

describe('createDriver', () => {
	it('queues concurrent async transactions while an earlier transaction awaits', async () => {
		const driver = createDriver(db)
		let release!: () => void
		const gate = new Promise<void>((r) => {
			release = r
		})
		const order: string[] = []

		const p1 = driver.transaction(async (tx) => {
			order.push('tx1:start')
			tx.run(tag`INSERT INTO p VALUES (1)`)
			await gate
			order.push('tx1:end')
			return 'first'
		})

		await Promise.resolve()
		expect(db.isTransaction).toBe(true)

		const p2 = driver.transaction(async (tx) => {
			order.push('tx2:start')
			tx.run(tag`INSERT INTO p VALUES (2)`)
			order.push('tx2:end')
			return 'second'
		})

		release()
		expect(await Promise.all([p1, p2])).toEqual(['first', 'second'])
		expect(order).toEqual(['tx1:start', 'tx1:end', 'tx2:start', 'tx2:end'])
		expect(
			db
				.prepare('SELECT id FROM p ORDER BY id')
				.all()
				.map((r) => r.id),
		).toEqual([1, 2])
		expect(db.isTransaction).toBe(false)
	})

	it('rejects nested driver.transaction() inside the same async context and external BEGIN', async () => {
		const driver = createDriver(db)
		await driver.transaction(async (tx) => {
			await expect(driver.transaction(async () => 'nested')).rejects.toThrow(/nested/)
			await expect(tx.transaction(async () => 'nested')).rejects.toThrow(/nested/)
		})

		db.exec('BEGIN')
		try {
			await expect(driver.transaction(async () => 'ext')).rejects.toThrow(/nested/)
		} finally {
			db.exec('ROLLBACK')
		}
	})

	it('serializes non-tx get/all/run behind active transactions without deadlocking inside tx', async () => {
		const driver = createDriver(db)
		let release!: () => void
		const gate = new Promise<void>((r) => {
			release = r
		})

		const p1 = driver.transaction(async (tx) => {
			tx.run(tag`INSERT INTO p VALUES (1)`)
			// calling driver.* from inside the same async tx context runs directly without deadlocking
			expect(driver.get(tag`SELECT id FROM p WHERE id = 1`)).toEqual({ id: 1 })
			await gate
			throw new Error('rollback')
		})

		await Promise.resolve()
		expect(db.isTransaction).toBe(true)

		const outsideRead = driver.all(tag`SELECT id FROM p`)
		const outsideRun = driver.run(tag`INSERT INTO p VALUES (2)`)
		release()

		await expect(p1).rejects.toThrow('rollback')
		expect(await outsideRead).toEqual([])
		expect((await outsideRun).changes).toBe(1)
		expect(driver.all(tag`SELECT id FROM p`)).toEqual([{ id: 2 }])
	})

	it('caches per DatabaseSync/TagStore and shares one queue per DatabaseSync', async () => {
		const d1 = createDriver(db)
		const d2 = createDriver(db)
		expect(d2).toBe(d1)

		const s = createTagStore(db)
		const d3 = createDriver(s)
		expect(createDriver(s)).toBe(d3)
		expect(d3).not.toBe(d1)

		let release!: () => void
		const gate = new Promise<void>((r) => {
			release = r
		})
		const p1 = d1.transaction(async (tx) => {
			tx.run(tag`INSERT INTO p VALUES (1)`)
			await gate
		})
		await Promise.resolve()
		expect(db.isTransaction).toBe(true)

		const p2 = d3.transaction(async (tx) => {
			tx.run(tag`INSERT INTO p VALUES (2)`)
		})
		release()
		await Promise.all([p1, p2])
		expect(
			db
				.prepare('SELECT id FROM p ORDER BY id')
				.all()
				.map((r) => r.id),
		).toEqual([1, 2])
	})

	it('tx.isTransaction reflects live db.isTransaction after commit and rollback', async () => {
		const driver = createDriver(db)
		let committedTx!: typeof driver
		await driver.transaction(async (tx) => {
			committedTx = tx
			expect(tx.isTransaction).toBe(true)
		})
		expect(committedTx.isTransaction).toBe(false)

		let rolledBackTx!: typeof driver
		await expect(
			driver.transaction(async (tx) => {
				rolledBackTx = tx
				expect(tx.isTransaction).toBe(true)
				throw new Error('abort')
			}),
		).rejects.toThrow('abort')
		expect(rolledBackTx.isTransaction).toBe(false)
	})

	it('scopes driver.isTransaction and driver.savepoint to the active async tx context', async () => {
		const driver = createDriver(db)
		let release!: () => void
		const gate = new Promise<void>((r) => {
			release = r
		})

		const p1 = driver.transaction(async (tx) => {
			expect(driver.isTransaction).toBe(true)
			tx.run(tag`INSERT INTO p VALUES (1)`)
			await driver.savepoint(async () => {
				tx.run(tag`INSERT INTO p VALUES (2)`)
			})
			await gate
			throw new Error('abort')
		})

		await Promise.resolve()
		expect(db.isTransaction).toBe(true)
		// an unrelated concurrent caller must not see the in-flight tx as its own
		expect(driver.isTransaction).toBe(false)
		await expect(driver.savepoint(async () => 1)).rejects.toThrow(/require a transaction/)

		release()
		await expect(p1).rejects.toThrow('abort')
		expect(driver.all(tag`SELECT id FROM p`)).toEqual([])
	})

	it('throws SuppressedError when driver transaction or savepoint rollback fails', async () => {
		const orig = new Error('body failed')
		const fake = {
			isTransaction: false,
			exec(sql: string) {
				if (sql.startsWith('BEGIN')) fake.isTransaction = true
				else if (sql === 'ROLLBACK') throw new Error('rollback boom')
				else if (sql.startsWith('ROLLBACK TO')) throw new Error('sp rollback boom')
			},
		}
		const driver = createDriver({ db: fake } as unknown as ReturnType<typeof createTagStore>)

		let txErr: unknown
		try {
			await driver.transaction(async () => {
				throw orig
			})
		} catch (e) {
			txErr = e
		}
		expect(txErr).toBeInstanceOf(SuppressedError)
		expect((txErr as SuppressedError).suppressed).toBe(orig)
		expect((txErr as SuppressedError).error).toEqual(new Error('rollback boom'))

		let spErr: unknown
		fake.isTransaction = true
		try {
			await driver.savepoint(async () => {
				throw orig
			})
		} catch (e) {
			spErr = e
		}
		expect(spErr).toBeInstanceOf(SuppressedError)
		expect((spErr as SuppressedError).suppressed).toBe(orig)
		expect((spErr as SuppressedError).error).toEqual(new Error('sp rollback boom'))
	})
})
