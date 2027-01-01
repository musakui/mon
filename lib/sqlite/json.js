import { tag as sql } from '../core/index.js'

/** @import {SqlFragment} from '../core/frag' */

/**
 * Subquery expanding `values` via a single JSON parameter
 *
 * @param {Iterable<string | number>} values
 */
export function inList(values) {
	return sql`(SELECT value FROM ${jsonEach(values)})`
}

/**
 * `IN` predicate against `values`
 *
 * @param {SqlFragment} expr
 * @param {Iterable<string | number>} values
 */
export function inValues(expr, values) {
	return sql`${expr} IN ${inList(values)}`
}

/**
 * `json_each(?)` table-valued function
 *
 * @param {Iterable<string | number>} values
 * @see https://sqlite.org/json1.html#jeach
 */
export function jsonEach(values) {
	return sql`json_each(${JSON.stringify([...values])})`
}

/**
 * RFC 7396 JSON merge patch (`json_patch`) into `column`
 *
 * @param {SqlFragment} column
 * @param {string} patch JSON text
 * @see https://sqlite.org/json1.html#jpatch
 */
export function jsonMerge(column, patch) {
	return sql`json_patch(coalesce(${column}, 'null'), ${patch})`
}
