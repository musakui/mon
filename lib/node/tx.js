import { beginSavepoint, beginTx } from './common.js'

/** @import {DatabaseSync} from 'node:sqlite' */

/**
 * Run synchronous `fn` in a transaction (nesting throws)
 *
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} fn
 * @param {object} [opts]
 * @param {'deferred' | 'immediate' | 'exclusive'} [opts.mode] Default: `immediate`
 */
export function transaction(db, fn, opts) {
	const scope = beginTx(db, opts?.mode)
	try {
		const result = sync(fn())
		scope.commit()
		return result
	} catch (err) {
		return scope.rollback(err)
	}
}

/**
 * Run synchronous `fn` in a savepoint within the active transaction
 *
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} fn
 * @param {object} [opts]
 * @param {string} [opts.name]
 */
export function savepoint(db, fn, opts) {
	const scope = beginSavepoint(db, opts?.name)
	try {
		const result = sync(fn())
		scope.commit()
		return result
	} catch (err) {
		return scope.rollback(err)
	}
}

/**
 * @template T
 * @param {T} result
 */
function sync(result) {
	if (typeof (/** @type {{ then?: unknown }} */ (result)?.then) === 'function') {
		throw new TypeError('function must be synchronous')
	}
	return result
}
