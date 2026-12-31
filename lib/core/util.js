import { SqlFragment, isFragment as isFrag } from './frag.js'

/** @typedef {Iterable<[key: string, val: unknown]>} KeyValEntries */
/** @typedef {[cols: SqlFragment, vals: SqlFragment]} ColsVals */

/** Empty {@link SqlFragment} (shared) */
export const EMPTY = new SqlFragment([''], [])

/**
 * Combine items; non-fragment values are bound as parameters
 *
 * @param {Iterable<unknown>} items
 * @param {string} [glue] Separator (e.g. `,`)
 */
export function concat(items, glue = '') {
	const lst = [...items]
	if (!lst.length) return EMPTY
	if (lst.length === 1 && isFrag(lst[0])) return lst[0]
	return new SqlFragment([...lst.map((_, i) => (i ? glue : '')), ''], lst)
}

/**
 * Embed raw SQL as-is
 *
 * **DO NOT** pass untrusted input
 *
 * @param {string} text
 */
export function raw(text) {
	return text ? new SqlFragment([text], []) : EMPTY
}

/**
 * Quote an SQL identifier (`ident('users', 'id')` -> `"users"."id"`)
 *
 * @param {...string} parts
 */
export function ident(...parts) {
	if (!parts.length) throw new TypeError('ident requires at least one part')
	const quoted = parts.map((p) => {
		if (!p || p.includes('\0')) throw new TypeError(`invalid identifier: ${JSON.stringify(p)}`)
		return `"${p.replaceAll('"', '""')}"`
	})
	return raw(quoted.join('.'))
}

/**
 * Tagged template for creating a {@link SqlFragment}
 *
 * @param {TemplateStringsArray} strs
 * @param {...unknown} params
 */
export function tag(strs, ...params) {
	return new SqlFragment(strs, params)
}

/**
 * Build `[cols, vals]` fragments for `INSERT`; skips empty keys, `undefined`, and empty fragments
 *
 * **DO NOT** pass untrusted keys; pick allowed columns first
 *
 * @param {KeyValEntries} entries
 */
export function toColsVals(entries) {
	const cols = []
	const vals = []
	const seps = ['']

	for (const [k, v] of entries) {
		if (!k || v === undefined) continue
		if (isFrag(v) && v.isEmpty) continue
		cols.push(ident(k))
		vals.push(v)
		seps.push(',')
	}

	if (!cols.length) return /** @type {ColsVals} */ ([EMPTY, EMPTY])

	seps[seps.length - 1] = ''

	return /** @type {ColsVals} */ ([new SqlFragment(seps, cols), new SqlFragment(seps, vals)])
}

/**
 * Yield `"key"=value` fragments; skips empty keys, `undefined`, and empty fragments
 *
 * **DO NOT** pass untrusted keys or `operator` (`operator` is embedded as raw SQL)
 *
 * @param {KeyValEntries} entries
 * @param {string} [operator] Operator (default: `=`)
 */
export function* toFragments(entries, operator = '=') {
	const op = raw(operator)
	const spcs = ['', '', '', '']
	for (const [k, v] of entries) {
		if (!k || v === undefined) continue
		if (isFrag(v) && v.isEmpty) continue
		yield new SqlFragment(spcs, [ident(k), op, v])
	}
}

/**
 * Combine key-value entries e.g.: `"foo"=?,"bar"=?`
 *
 * **DO NOT** pass untrusted keys; pick allowed columns first
 *
 * @param {KeyValEntries} entries
 * @param {string} [glue] Separator (default: `,`)
 */
export function fromEntries(entries, glue = ',') {
	return concat(toFragments(entries), glue)
}

/**
 * Combine an object as `"foo"=?,"bar"=?`
 *
 * **DO NOT** pass untrusted objects; pick allowed keys first
 *
 * @param {Record<string, unknown>} obj
 * @param {string} [glue] Separator (default: `,`)
 */
export function fromObject(obj, glue = ',') {
	return fromEntries(Object.entries(obj), glue)
}

/**
 * @param {unknown} val
 * @returns {val is SqlFragment}
 */
export function isNonEmptyFragment(val) {
	return isFrag(val) && !val.isEmpty
}

/**
 * Return `val` if it is a non-empty {@link SqlFragment}
 *
 * @param {unknown} val
 */
export function nonEmpty(val) {
	return isNonEmptyFragment(val) ? val : undefined
}

/**
 * Join non-empty fragments
 *
 * @param {unknown[]} items
 * @param {string} [sep] Default: single whitespace
 */
export function joinFragments(items, sep = ' ') {
	return concat(items.filter(isNonEmptyFragment), sep)
}

/**
 * Combine conditions in parens (`AND` by default; empty is `TRUE` for `AND`, `FALSE` for `OR`)
 *
 * @param {unknown[]} [conditions]
 * @param {boolean} [disjunct] Use `OR` instead of `AND`
 */
export function mergeConditions(conditions, disjunct) {
	const cs = conditions?.filter(isNonEmptyFragment)

	// empty sum / product
	if (!cs?.length) return raw(disjunct ? 'FALSE' : 'TRUE')

	// always wrap in parens
	return tag`(${concat(cs, disjunct ? ' OR ' : ' AND ')})`
}

/**
 * Create an {@link SqlFragment}
 *
 * @param {readonly string[]} strs
 * @param {readonly unknown[]} parts
 */
export function createFragment(strs, parts) {
	const ex = parts.length + 1
	if (strs.length !== ex) {
		throw new TypeError(`expected ${ex} strings for ${parts.length} parts, got ${strs.length}`)
	}
	return new SqlFragment([...strs], [...parts])
}
