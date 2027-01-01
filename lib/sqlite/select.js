import { raw, tag as sql } from '../core/index.js'
export { like } from '../sql/select.js'

/** @import {SqlFragment} from '../core/frag' */

/**
 * `LIMIT` / `OFFSET` clause (uses `-1` for no limit)
 *
 * @param {number} [limit]
 * @param {number} [offset]
 */
export function limitOffset(limit, offset) {
	// SQLite requires a LIMIT to use OFFSET; -1 is no limit
	return sql`LIMIT ${limit ?? -1} OFFSET ${offset ?? 0}`
}

/**
 * Null-safe inequality (`IS NOT`)
 *
 * @param {SqlFragment} expr
 * @param {unknown} value
 */
export function distinctFrom(expr, value) {
	return sql`${expr} IS NOT ${value}`
}

/**
 * Keyset predicate for rows strictly after `value` (`NULL` sorts smallest in SQLite)
 *
 * @param {SqlFragment} expr
 * @param {string | number | null} value
 * @param {boolean} desc
 * @param {boolean} [nullable]
 */
export function sortsAfter(expr, value, desc, nullable = true) {
	if (value === null) return desc ? raw('FALSE') : sql`${expr} IS NOT NULL`
	return desc
		? nullable
			? sql`(${expr} < ${value} OR ${expr} IS NULL)`
			: sql`${expr} < ${value}`
		: sql`${expr} > ${value}`
}
