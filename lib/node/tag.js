import { tag, isFragment } from '../core/index.js'

/**
 * @import {
 *   DatabaseSync,
 *   SQLInputValue,
 *   StatementSync
 * } from 'node:sqlite'
 */
/**
 * @import {
 *   SqlFragment,
 *   StatementWithParams,
 *   TagStore
 * } from './types'
 */

/**
 * @param {TemplateStringsArray | SqlFragment} s
 * @param {...unknown} args
 */
const asFrag = (s, ...args) => (isFragment(s) ? s : tag(s, ...args))

/**
 * @param {DatabaseSync} db
 * @param {number} [maxSize] Maximum number of cached statements
 */
export function createTagStore(db, maxSize = 1000) {
	if (maxSize < 1 || !Number.isInteger(maxSize)) {
		throw new RangeError('maxSize must be a positive integer')
	}

	/** @type {Map<string, StatementSync>} */
	const cache = new Map()

	/** @param {string} str */
	const prepare = (str) => {
		const found = cache.get(str)
		if (found) {
			// re-insert value to bump last use
			cache.delete(str)
			cache.set(str, found)
			return found
		}
		const st = db.prepare(str)
		cache.set(str, st)
		if (cache.size > maxSize) {
			const del = cache.keys().next().value
			if (del !== undefined) cache.delete(del)
		}
		return st
	}

	return /** @type {TagStore} */ ({
		db,
		raw: tag,
		capacity: maxSize,
		prepare,
		statement(strs, ...p) {
			const s = asFrag(strs, ...p)
			return /** @type {StatementWithParams} */ ([prepare(s.sql), ...s.values])
		},
		run(strs, ...p) {
			const s = asFrag(strs, ...p)
			return prepare(s.sql).run(...getValues(s))
		},
		all(strs, ...p) {
			const s = asFrag(strs, ...p)
			return prepare(s.sql).all(...getValues(s))
		},
		get(strs, ...p) {
			const s = asFrag(strs, ...p)
			return prepare(s.sql).get(...getValues(s))
		},
		iterate(strs, ...p) {
			const s = asFrag(strs, ...p)
			return db.prepare(s.sql).iterate(...getValues(s))
		},
		clear() {
			cache.clear()
		},
		get size() {
			return cache.size
		},
	})
}

/** @param {SqlFragment} frag */
export function getValues(frag) {
	return /** @type {readonly SQLInputValue[]} */ (frag.values)
}
