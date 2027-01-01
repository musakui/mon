import { InputError } from '../../table/error.js'
import { isArr, isRec, isScalarValue, isStr } from '../../util/index.js'
import { LISTS, NAMES, QUERY_KEYS, TERM } from './syntax.js'

/**
 * @import {
 *   Condition,
 *   OrderTerm
 * } from '../../table/types'
 */
/** @import {SearchQuery} from '../types' */

/** @param {unknown} v */
const toText = (v) => (isScalarValue(v) ? String(v) : null)

/**
 * The parameters for a leaf condition, or `null` if it has no parameter form
 *
 * `taken` holds the single-valued groups used, as a second would merge into the first when parsed.
 *
 * @param {unknown} c
 * @param {Set<string>} taken
 * @returns {[string, string][] | null}
 */
function leafParams(c, taken) {
	if (!isRec(c)) return null
	const { op, s, v, not } = c
	if (!isStr(s) || QUERY_KEYS.has(s)) return null
	const neg = not ? '!' : ''

	/** @param {string} key */
	const claim = (key) => (taken.has(key) ? false : (taken.add(key), true))

	if (!isStr(op)) return null
	if (op === '=' || op === 'has') {
		const text = toText(v)
		if (text === null) return null
		if (not) return [[s, `!eq:${text}`]]
		if (!claim(`bare:${s}`)) return null
		return [[s, TERM.test(text) ? `eq:${text}` : text]]
	}
	if (op === 'null') return [[s, `${neg}is:null`]]
	if (!Object.hasOwn(NAMES, op)) return null

	const name = NAMES[op]
	if (!LISTS.includes(name)) {
		const text = toText(v)
		return text === null ? null : [[s, `${neg}${name}:${text}`]]
	}
	if (!isArr(v) || !v.length || !claim(`${name}:${Boolean(not)}:${s}`)) return null
	const texts = v.map(toText)
	if (texts.includes(null)) return null
	return texts.map((t) => [s, `${neg}${name}:${t}`])
}

/**
 * The parameters for a filter: one per condition of a simple `and`, else a `filter` JSON parameter
 *
 * @param {Condition} filter
 */
function filterParams(filter) {
	const leaves =
		filter.op === 'and' && !filter.not && isArr(filter.v) && filter.v.length > 1
			? filter.v
			: [filter]
	const taken = new Set()
	/** @type {[string, string][]} */
	const out = []
	for (const leaf of leaves) {
		const ps = leafParams(leaf, taken)
		if (!ps) return [/** @type {[string, string]} */ (['filter', JSON.stringify(filter)])]
		out.push(...ps)
	}
	return out
}

/**
 * Serialize a {@link SearchQuery} to `URLSearchParams` (inverse of `queryFromParams`)
 *
 * @param {SearchQuery} query
 */
export function queryToParams(query) {
	const { order, limit, offset, after, before, total, cursors } = query
	return new URLSearchParams([
		...(query.filter === undefined ? [] : filterParams(query.filter)),
		...Object.entries({
			...(order?.length && { order: orderParam(order) }),
			...(total !== undefined && { total: String(total) }),
			...(cursors !== undefined && { cursors: String(cursors) }),
			...(limit !== undefined && { limit: String(limit) }),
			...(offset !== undefined && { offset: String(offset) }),
			...(after !== undefined && { after: JSON.stringify(after) }),
			...(before !== undefined && { before: JSON.stringify(before) }),
		}),
	])
}

/** @param {OrderTerm[]} order */
function orderParam(order) {
	for (const { field } of order) {
		if (!isStr(field) || field.includes(',') || field.startsWith('-')) {
			throw new InputError(`field cannot be used in order parameters: ${field}`)
		}
	}
	return order.map((t) => (t.desc ? '-' : '') + t.field).join(',')
}
