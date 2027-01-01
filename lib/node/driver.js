import { AsyncLocalStorage } from 'node:async_hooks'

import { getOrInsertComputed } from '../util/index.js'
import { beginSavepoint, beginTx, NO_NEST, REQ_TXN } from './common.js'
import { createTagStore } from './tag.js'

/** @import {DatabaseSync} from 'node:sqlite' */
/** @import {TagStore} from './types' */
/** @import {Driver} from '../sql/types' */

/** @typedef {{ queue: Promise<void>; active: number; inTx: AsyncLocalStorage<boolean> }} DbState */

/** @type {WeakMap<DatabaseSync, DbState>} */
const states = new WeakMap()

/** @type {WeakMap<DatabaseSync | TagStore, Driver>} */
const drivers = new WeakMap()

/**
 * Wrap a `node:sqlite` {@link DatabaseSync} or {@link TagStore} as an async {@link Driver}
 *
 * @param {DatabaseSync | TagStore} input
 * @returns {Driver}
 */
export function createDriver(input) {
	return getOrInsertComputed(drivers, input, (key) => {
		const sql = 'db' in key ? key : createTagStore(key)
		const { db } = sql
		const state = getOrInsertComputed(
			states,
			db,
			() =>
				/** @type {DbState} */ ({
					queue: Promise.resolve(),
					active: 0,
					inTx: new AsyncLocalStorage(),
				}),
		)

		/**
		 * @template T
		 * @param {() => T} op
		 */
		const runOp = (op) => (state.active > 0 && !state.inTx.getStore() ? state.queue.then(op) : op())

		/** @type {Driver} */
		const tx = {
			get: (frag) => sql.get(frag),
			all: (frag) => sql.all(frag),
			run: (frag) => sql.run(frag),
			get isTransaction() {
				return db.isTransaction
			},
			async transaction() {
				throw new Error(NO_NEST)
			},
			async savepoint(fn, opts) {
				const scope = beginSavepoint(db, opts?.name)
				try {
					const result = await fn(tx)
					scope.commit()
					return result
				} catch (err) {
					return scope.rollback(err)
				}
			},
		}

		/** @type {Driver} */
		const driver = {
			get: (frag) => runOp(() => sql.get(frag)),
			all: (frag) => runOp(() => sql.all(frag)),
			run: (frag) => runOp(() => sql.run(frag)),
			get isTransaction() {
				return db.isTransaction && (state.inTx.getStore() || state.active === 0)
			},
			transaction(fn, opts) {
				if (state.inTx.getStore()) return Promise.reject(new Error(NO_NEST))
				const run = async () => {
					const scope = beginTx(db, opts?.readOnly ? 'deferred' : 'immediate')
					try {
						const result = await state.inTx.run(true, () => fn(tx))
						scope.commit()
						return result
					} catch (err) {
						return scope.rollback(err)
					}
				}
				state.active++
				const next = state.queue.then(run).finally(() => {
					state.active--
				})
				state.queue = next.then(NO_OP, NO_OP)
				return next
			},
			savepoint(fn, opts) {
				return driver.isTransaction ? tx.savepoint(fn, opts) : Promise.reject(new Error(REQ_TXN))
			},
		}
		return driver
	})
}

function NO_OP() {}
