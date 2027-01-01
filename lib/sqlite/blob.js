import { tag as sql } from '../core/index.js'

/** @import {SqlFragment} from '../core/frag' */

/**
 * Lowercase hex text of a `BLOB`, preserving `NULL`
 *
 * @param {SqlFragment} expr
 */
export function hexOf(expr) {
	// `hex(NULL)` is an empty text, which is also what an empty blob gives
	return sql`CASE WHEN ${expr} IS NULL THEN NULL ELSE lower(hex(${expr})) END`
}

/**
 * `BLOB` from hex text (`unhex`)
 *
 * @param {string} text
 * @see https://sqlite.org/lang_corefunc.html#unhex
 */
export function fromHex(text) {
	return sql`unhex(${text})`
}
