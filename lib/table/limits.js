import { DEFAULT_MAX_LIST } from './value.js'

/** @import {Limits} from './types' */

/** @type {Limits} */
const DEFAULT_LIMITS = {
	maxDepth: 5,
	maxConditions: 50,
	maxList: DEFAULT_MAX_LIST,
	maxBulk: 1000,
	maxLimit: 1000,
	defaultLimit: 100,
	maxJson: 1_000_000,
	maxBlob: 1_000_000,
}

/**
 * Merge `limits` with defaults and validate `defaultLimit`
 *
 * @param {Partial<Limits>} [limits]
 */
export function resolveLimits(limits) {
	const lim = { ...DEFAULT_LIMITS, ...limits }
	// unless it is set, the page size follows a `maxLimit` below it
	lim.defaultLimit = limits?.defaultLimit ?? Math.min(DEFAULT_LIMITS.defaultLimit, lim.maxLimit)
	if (
		!Number.isSafeInteger(lim.defaultLimit) ||
		lim.defaultLimit < 1 ||
		lim.defaultLimit > lim.maxLimit
	) {
		throw new RangeError(`defaultLimit must be an integer from 1 to ${lim.maxLimit}`)
	}
	return /** @type {Limits} */ (lim)
}
