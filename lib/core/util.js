import { create as _, isFragment as isFrag } from './frag.js'

/** @import {SqlFragment} from './frag' */

/** @typedef {Iterable<[key: string, val: unknown]>} KeyValEntries */

/**
 * Combine items; non-fragment values are bound as parameters
 *
 * @param {string} glue String to use for joining (e.g. ',')
 * @param {...unknown} items Things to join
 */
export function concat(glue, ...items) {
	if (!items.length) return _('')

	const frags = items.map((v) => {
		if (v === undefined) throw new TypeError('cannot bind undefined')
		return isFrag(v) ? v : _('?', v)
	})

	if (frags.length === 1) return frags[0]

	return _(frags.join(glue), ...frags.flatMap((f) => f.values))
}

/**
 * Template literal tag to create an SQL fragment
 *
 * @param {TemplateStringsArray} strs
 * @param {...unknown} params
 */
export function tag(strs, ...params) {
	// interlace raw strings with interpolated values
	const rest = params.flatMap((v, i) => [v, _(strs[i + 1])])
	return concat('', _(strs[0]), ...rest)
}

/**
 * `INSERT` statement cols and vals from key-value entries
 *
 * @param {KeyValEntries} entries
 */
export function toColsVals(entries) {
	const cols = []
	const vals = []

	for (const [k, v] of entries) {
		if (!k || v === undefined) continue
		cols.push(ident(k))
		vals.push(v)
	}

	return /** @type {readonly [cols: SqlFragment, vals: SqlFragment]} */ ([
		concat(',', ...cols),
		concat(',', ...vals),
	])
}

/**
 * Transform key-value entries into `"key"=value` fragments
 *
 * @param {KeyValEntries} entries
 * @param {string} [eq] Equals (default: `=`)
 */
export function* toFragments(entries, eq = '=') {
	for (const [k, v] of entries) {
		if (!k || v === undefined) continue

		const key = ident(k).sql

		if (!isFrag(v)) {
			yield _(`${key}${eq}?`, v)
			continue
		}

		// skip empty fragments
		if (!v.sql) continue

		yield _(`${key}${eq}${v.sql}`, ...v.values)
	}
}

/**
 * Combine key-value entries e.g.: `"foo"=?,"bar"=?`
 *
 * @param {KeyValEntries} entries
 * @param {string} [glue] String to join the pairs (default: `,`)
 */
export function fromEntries(entries, glue = ',') {
	return concat(glue, ...toFragments(entries))
}

/**
 * Combine an object as `key=value` fragments e.g.: `"foo"=?,"bar"=?`
 *
 * **DO NOT** use untrusted objects as-is; instead, explicitly read from allowed keys e.g.:
 *
 * ```js
 * fromObject({ foo: values.foo, bar: values.bar })
 * ```
 *
 * @param {Record<string, unknown>} obj Object with literal or fragment values
 * @param {string} [glue] String to join the pairs (default: `,`)
 */
export function fromObject(obj, glue = ',') {
	return fromEntries(Object.entries(obj), glue)
}

/**
 * @param {unknown} val
 * @returns {val is SqlFragment}
 */
export function isNonEmptyFragment(val) {
	return isFrag(val) && !!val.sql
}

/**
 * @param {unknown[]} items
 * @param {string} [sep] Default: single whitespace
 */
export function joinFragments(items, sep = ' ') {
	return concat(sep, ...items.filter(isNonEmptyFragment))
}

/**
 * Combine multiple conditions into one
 *
 * An empty `AND` is true (`1`) and an empty `OR` is false (`0`)
 *
 * @param {unknown[]} [conditions]
 * @param {boolean} [disjunct] Combine with `OR` (default is `AND`)
 */
export function mergeConditions(conditions, disjunct) {
	const cs = conditions?.filter(isNonEmptyFragment)

	// empty sum / product
	if (!cs?.length) return _(disjunct ? '0' : '1')

	// always wrap in parens
	return tag`(${concat(disjunct ? ' OR ' : ' AND ', ...cs)})`
}

/**
 * Quote an SQL identifier (e.g. table or column name)
 *
 * ```js
 * ident('users', 'id') // "users"."id"
 * ident('users.id') // "users.id"
 * ```
 *
 * @param {...string} parts
 */
export function ident(...parts) {
	if (!parts.length) throw new TypeError('ident requires at least one part')
	const quoted = parts.map((p) => {
		if (!p || p.includes('\0')) throw new TypeError(`invalid identifier: ${JSON.stringify(p)}`)
		return `"${p.replaceAll('"', '""')}"`
	})
	return _(quoted.join('.'))
}
