/** @import {Rec} from './types' */

/** @param {unknown} v */
export const isStr = (v) => typeof v === 'string'

/** @param {unknown} v */
export const isNum = (v) => typeof v === 'number'

/**
 * @param {unknown} v
 * @returns {v is unknown[]}
 */
export const isArr = (v) => Array.isArray(v)

/**
 * @param {unknown} v
 * @returns {v is Rec}
 */
export const isRec = (v) => !!v && typeof v === 'object' && !isArr(v)

/**
 * A value that can be compared or listed: a string or a finite number
 *
 * @param {unknown} v
 * @returns {v is string | number}
 */
export function isScalarValue(v) {
	return isStr(v) || Number.isFinite(v)
}

/**
 * @param {unknown} v
 * @returns {v is number}
 */
export const isPosInt = (v) => Number.isSafeInteger(v) && /** @type {number} */ (v) >= 0
