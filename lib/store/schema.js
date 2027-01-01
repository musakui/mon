import { COMPARISON } from '../table/condition.js'
import { isArr, isNum, isPosInt, isRec, isScalarValue, isStr } from '../util/index.js'

/** @import {Condition} from '../table/types' */
/** @import {Rec} from '../util/types' */
/**
 * @import {
 *   Check,
 *   Issue,
 *   ObjectOf,
 *   SearchQuery,
 *   StandardSchema
 * } from './types'
 */

/** @param {string} message */
const fail = (message) => {
	throw new Bad(message)
}

/**
 * @template T
 * @param {Check<T>} check
 * @returns {StandardSchema<T>}
 */
const createSchema = (check) => ({
	'~standard': {
		version: 1,
		vendor: 'mon',
		validate(value) {
			try {
				return { value: check(value) }
			} catch (e) {
				// a hostile body that is nested deeper than the stack is a problem of the body
				if (e instanceof RangeError) return { issues: [{ message: 'is nested too deeply' }] }
				if (!(e instanceof Bad)) throw e
				return { issues: [{ message: e.message, path: e.path }] }
			}
		},
	},
})

/**
 * @template T
 * @param {(x: unknown) => x is T} ok
 * @param {string} what
 * @returns {Check<T>}
 */
const is = (ok, what) => (x) => (ok(x) ? x : fail(`must be ${what}`))

const str = is(isStr, 'a string')
const bool = is((x) => typeof x === 'boolean', 'a boolean')
const scalar = is(isScalarValue, 'a string or number')
const count = is(isPosInt, 'an integer >= 0')
const rec = is(isRec, 'an object')

/**
 * @template T
 * @param {Check<T>} check
 * @returns {Check<T[]>}
 */
const array = (check) => (x) => {
	if (!isArr(x)) return fail('must be an array')
	return x.map((e, i) => at(i, check, e))
}

/**
 * @template T
 * @param {Check<T>} check
 * @returns {Check<T | undefined>}
 */
const optional = (check) => (x) => (x === undefined ? undefined : check(x))

/**
 * @template T
 * @param {Check<T>} check
 * @returns {Check<T | null>}
 */
const nullable = (check) => (x) => (x === null ? null : check(x))

/**
 * An object keeping only the given properties (unknown keys are dropped)
 *
 * @template {Rec<Check<unknown>>} P
 * @param {P} props
 * @returns {Check<ObjectOf<P>>}
 */
const object = (props) => (x) => {
	const o = rec(x)
	/** @type {Rec} */
	const out = {}
	for (const [key, check] of Object.entries(props)) {
		const v = at(key, check, Object.hasOwn(o, key) ? o[key] : undefined)
		if (v !== undefined) out[key] = v
	}
	return /** @type {ObjectOf<P>} */ (out)
}

/** The properties of a condition besides `op` and `not`, by operator */
const OPS = {
	or: { v: array(condition) },
	and: { v: array(condition) },
	null: { s: str },
	like: { s: str, v: str },
	in: { s: str, v: array(scalar) },
	has: { s: str, v: scalar },
	hasAny: { s: str, v: array(scalar) },
	hasAll: { s: str, v: array(scalar) },
	...Object.fromEntries(COMPARISON.map((op) => [op, { s: str, v: scalar }])),
}

/** The checker of each operator, built once */
const BY_OP = new Map(
	Object.entries(OPS).map(([op, props]) => [
		op,
		object({ op: str, not: optional(bool), ...props }),
	]),
)

/**
 * @param {unknown} x
 * @returns {Condition}
 */
function condition(x) {
	const check = BY_OP.get(/** @type {string} */ (rec(x).op))
	if (!check) throw new Bad('must be a known operator', 'op')
	return /** @type {Condition} */ (check(x))
}

/** A filter condition */
export const FilterSchema = createSchema(condition)

/** A plain object */
export const RecSchema = createSchema(rec)

/** An array of plain objects: the body of a bulk write */
export const ManySchema = createSchema(array(rec))

/** The body of a `QUERY /list` request */
export const QuerySchema = /** @type {StandardSchema<SearchQuery>} */ (
	createSchema(
		object({
			total: optional(bool),
			cursors: optional(bool),
			limit: optional(count),
			offset: optional(count),
			filter: optional(condition),
			after: optional(nullable(rec)),
			before: optional(nullable(rec)),
			order: optional(array(object({ field: str, desc: optional(bool) }))),
		}),
	)
)

/**
 * Text for a list of issues, e.g. `order[0].field must be a string`
 *
 * @param {readonly Issue[]} issues
 */
export function describeIssues(issues) {
	return issues
		.map(({ message, path = [] }) => {
			let where = ''
			for (const seg of path) {
				const k = typeof seg === 'object' ? seg.key : seg
				const text = String(k)
				where = isNum(k) ? `${where}[${text}]` : where ? `${where}.${text}` : text
			}
			return where ? `${where} ${message}` : message
		})
		.join('; ')
}

/**
 * Check a part of a value; a problem in it is reported under `key`
 *
 * @template T
 * @param {string | number} key
 * @param {Check<T>} check
 * @param {unknown} x
 */
function at(key, check, x) {
	try {
		return check(x)
	} catch (e) {
		if (e instanceof Bad) e.path.unshift(key)
		throw e
	}
}

class Bad extends Error {
	/**
	 * @param {string} message
	 * @param {(string | number)[]} path
	 */
	constructor(message, ...path) {
		super(message)
		this.path = path
	}
}
