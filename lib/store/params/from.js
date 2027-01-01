import { groupConditions } from '../../table/condition.js'
import { InputError } from '../../table/error.js'
import { getOrInsertComputed, isRec } from '../../util/index.js'
import { describeIssues, FilterSchema } from '../schema.js'
import { COMPARE, LISTS, QUERY_KEYS, TERM } from './syntax.js'

/**
 * @import {
 *   Condition,
 *   TableDef
 * } from '../../table/types'
 */
/**
 * @import {
 *   ListSlot,
 *   SearchQuery
 * } from '../types'
 */

const LIST_OP = /** @type {const} */ ({ in: 'in', any: 'hasAny', all: 'hasAll' })

/**
 * @param {string} name
 * @param {string | null} text
 */
const toCount = (name, text) => {
	if (text === null) return undefined
	if (!/^\d{1,15}$/.test(text)) throw new InputError(`${name} must be a non-negative integer`)
	return Number(text)
}

/**
 * @param {string} name
 * @param {string} text
 */
const toJson = (name, text) => {
	try {
		return JSON.parse(text)
	} catch {
		throw new InputError(`${name} must be JSON`)
	}
}

/**
 * The shape of a `filter` parameter is not trusted, as it is a body that did not go through `Query`
 *
 * @param {unknown} value
 */
function toCondition(value) {
	const result = FilterSchema['~standard'].validate(value)
	if ('issues' in result) {
		const issues = result.issues.map((i) => ({ ...i, path: ['filter', ...(i.path ?? [])] }))
		throw new InputError(describeIssues(issues))
	}
	return result.value
}

/**
 * Parse URL query parameters into a {@link SearchQuery} (inverse of `queryToParams`)
 *
 * - Paging: `limit`, `offset`, `order=name,-id`, `total`, `cursors`, `after`/`before` (JSON)
 * - Filters: `field=value`, `field=[!]op:value` (`eq ne gt lt ge le li in any all is:null`),
 *   `filter` (JSON)
 *
 * @param {TableDef} table
 * @param {URLSearchParams | string | Record<string, string>} params
 */
export function queryFromParams(table, params) {
	const p = params instanceof URLSearchParams ? params : new URLSearchParams(params)
	const query = pagingFromParams(p)
	const filter = filterFromParams(table, p)
	if (filter) query.filter = filter
	return query
}

/**
 * `limit`, `offset`, `order`, `total`, `after` and `before`
 *
 * @param {URLSearchParams} p
 */
function pagingFromParams(p) {
	/** @type {SearchQuery} */
	const query = {}
	const limit = toCount('limit', p.get('limit'))
	const offset = toCount('offset', p.get('offset'))
	if (limit !== undefined) query.limit = limit
	if (offset !== undefined) query.offset = offset

	const order = p.get('order')
	if (order !== null) {
		query.order = order.split(',').map((t) => {
			const desc = t.startsWith('-')
			return desc ? { field: t.slice(1), desc } : { field: t }
		})
	}

	for (const k of /** @type {const} */ (['total', 'cursors'])) {
		const flag = p.get(k)
		if (flag === null) continue
		if (flag !== 'true' && flag !== 'false') throw new InputError(`${k} must be true or false`)
		query[k] = flag === 'true'
	}
	for (const k of /** @type {const} */ (['after', 'before'])) {
		const text = p.get(k)
		if (text === null) continue
		const cursor = toJson(k, text)
		if (cursor !== null && !isRec(cursor)) throw new InputError(`${k} must be an object or null`)
		query[k] = cursor
	}
	return query
}

/**
 * The field parameters and `filter`, combined with `and`
 *
 * @param {TableDef} table
 * @param {URLSearchParams} p
 */
function filterFromParams(table, p) {
	/**
	 * Conditions in parameter order, with the values of one list condition in the same slot
	 *
	 * @type {(Condition | ListSlot)[]}
	 */
	const slots = []

	/** @type {Map<string, ListSlot>} */
	const lists = new Map()

	for (const [name, text] of p) {
		if (QUERY_KEYS.has(name)) continue
		if (!Object.hasOwn(table.fields, name)) throw new InputError(`unknown field: ${name}`)
		const assoc = Object.hasOwn(table.assocs, name)
		const m = TERM.exec(text)
		const not = m?.[1] === '!'
		const op = m?.[2] ?? 'bare'
		const value = m ? m[3] : text
		const flag = not ? { not } : {}
		const parse = () => table.parse(name, value)

		/**
		 * @param {string} key
		 * @param {ListSlot['make']} make
		 */
		const collect = (key, make) => {
			getOrInsertComputed(lists, key, () => {
				const slot = { field: name, list: [], make }
				slots.push(slot)
				return slot
			}).list.push(value)
		}

		const one = assoc ? 'has' : '='
		const some = assoc ? 'hasAny' : 'in'

		if (op === 'bare') {
			// one value is equality; more than one is a list
			collect(`bare:${name}`, (v) =>
				v.length > 1 ? { op: some, s: name, v } : { op: one, s: name, v: v[0] },
			)
		} else if (op === 'eq') {
			slots.push({ op: one, s: name, v: parse(), ...flag })
		} else if (LISTS.includes(op)) {
			const o = LIST_OP[/** @type {keyof typeof LIST_OP} */ (op)]
			collect(`${op}:${not}:${name}`, (v) => ({ op: o, s: name, v, ...flag }))
		} else if (op === 'li') {
			slots.push({ op: 'like', s: name, v: value, ...flag })
		} else if (op === 'is') {
			if (value !== 'null') throw new InputError(`${name}: is: only supports null`)
			slots.push({ op: 'null', s: name, ...flag })
		} else {
			const cmp = COMPARE[/** @type {keyof typeof COMPARE} */ (op)]
			slots.push({ op: cmp, s: name, v: parse(), ...flag })
		}
	}

	// values are converted after grouping, as each group has one field
	const conds = slots.map((s) =>
		'list' in s ? s.make(s.list.map((t) => table.parse(s.field, t))) : s,
	)

	const json = p.get('filter')
	if (json !== null) conds.push(toCondition(toJson('filter', json)))

	return groupConditions(conds)
}
