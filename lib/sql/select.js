import { tag as sql } from '../core/index.js'

/** @import {SqlFragment} from '../core/frag' */

/**
 * `LIKE` predicate with `\` escape
 *
 * @param {SqlFragment} expr
 * @param {string} pattern
 */
export function like(expr, pattern) {
	return sql`${expr} LIKE ${pattern} ESCAPE '\\'`
}
