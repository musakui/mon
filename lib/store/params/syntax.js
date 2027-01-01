/** @import {FilterOp} from '../../table/types' */
/** @import {Rec} from '../../util/types' */

/** The keys of a query; as URL parameters they are not field names */
export const QUERY_KEYS = new Set([
	'filter',
	'order',
	'limit',
	'offset',
	'total',
	'cursors',
	'after',
	'before',
])

/** Comparison operators by their name in a term */
export const COMPARE = /** @type {const} */ ({ ne: '!=', gt: '>', lt: '<', ge: '>=', le: '<=' })

/**
 * Term names by the operator that they are written from
 *
 * @type {Rec<string>}
 */
export const NAMES = {
	...Object.fromEntries(Object.entries(COMPARE).map(([k, v]) => [v, k])),
	like: 'li',
	in: 'in',
	hasAny: 'any',
	hasAll: 'all',
}

/** Terms that take one parameter per value */
export const LISTS = ['in', 'any', 'all']

/** `[!]op:value`; anything else is a plain value */
export const TERM = new RegExp(
	`^(!?)(${['eq', 'is', 'li', ...Object.keys(COMPARE), ...LISTS].join('|')}):([^]*)$`,
)

/**
 * The terms that a field parameter takes for the operators, where `''` is a plain value
 *
 * @param {FilterOp[]} ops
 */
export function termsOf(ops) {
	const terms = ops.map((op) =>
		op === '=' || op === 'has' ? '' : op === 'null' ? 'is' : NAMES[op],
	)
	return [...new Set(terms)]
}
