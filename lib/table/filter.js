import { raw, mergeConditions, tag as sql } from '../core/index.js'
import { isStr } from '../util/index.js'
import { COMPARISON } from './condition.js'
import { InputError } from './error.js'
import { isOfType, toId, toIds, toValues } from './value.js'

/** @import {SqlFragment} from '../core/frag' */
/** @import {Dialect} from '../sql/types' */
/** @import {Rec} from '../util/types' */
/**
 * @import {
 *   Condition,
 *   FilterOp,
 *   Limits,
 *   ResolvedField
 * } from './types'
 */

/** @typedef {Rec<(s: string, v: unknown) => SqlFragment>} Leaves */

/**
 * Complement of a match: `NULL` is treated as non-matching
 *
 * @param {SqlFragment} f
 * @param {boolean} [not]
 */
const withNot = (f, not) => (not ? sql`(${f}) IS NOT TRUE` : f)

/**
 * Create a condition compiler for one table
 *
 * @param {object} opts
 * @param {(s: string) => ResolvedField} opts.field
 * @param {SqlFragment} opts.owner Owner id expression for associations
 * @param {Limits} opts.lim
 * @param {Dialect} opts.dialect
 */
export function createFilter({ field, owner, lim, dialect }) {
	const { assoc, distinctFrom, inValues, like } = dialect
	/**
	 * @param {string} s
	 * @param {FilterOp} op
	 */
	function scalar(s, op) {
		const f = field(s)
		if (f.kind === 'assoc') throw new InputError(`operator not supported for field: ${s}`)
		allow(f, s, op)
		return f
	}

	/**
	 * @param {string} s
	 * @param {FilterOp} op
	 */
	function assocField(s, op) {
		const f = field(s)
		if (f.kind !== 'assoc') throw new InputError(`operator not supported for field: ${s}`)
		allow(f, s, op)
		return f
	}

	/** @type {Leaves} */
	const leaves = Object.assign(
		Object.create(null),
		/** @satisfies {Leaves} */ ({
			null: (s) => sql`${scalar(s, 'null').expr} IS NULL`,
			like(s, v) {
				const f = scalar(s, 'like')
				if (!isStr(v)) throw new InputError(`like requires a string value for ${s}`)
				return like(f.expr, v)
			},
			in(s, v) {
				const f = scalar(s, 'in')
				return inValues(f.expr, toValues(v, { max: lim.maxList, type: f.type }))
			},
			has(s, v) {
				const f = assocField(s, 'has')
				return assoc.has(f.def, owner, toId(v, f.type))
			},
			hasAny: (s, v) => hasMany('hasAny', assoc.hasAny, s, v),
			hasAll: (s, v) => hasMany('hasAll', assoc.hasAll, s, v),
		}),
	)

	for (const op of COMPARISON) {
		leaves[op] = (s, v) => {
			const f = scalar(s, op)
			if (!isOfType(f.type, v)) throw new InputError(`${op} requires a ${f.type} value for ${s}`)
			// `!=` treats NULL as different (`IS NOT`); the others never match NULL
			return op === '!=' ? distinctFrom(f.expr, v) : sql`${f.expr} ${raw(op)} ${v}`
		}
	}

	/**
	 * @param {'hasAny' | 'hasAll'} op
	 * @param {typeof assoc.hasAny} fn
	 * @param {string} s
	 * @param {unknown} v
	 */
	function hasMany(op, fn, s, v) {
		const f = assocField(s, op)
		return fn(f.def, owner, toIds(v, { max: lim.maxList, type: f.type }))
	}

	/**
	 * @param {Condition} c
	 * @param {{ count: number }} st Conditions seen so far in the whole tree
	 * @param {number} depth
	 * @returns {SqlFragment}
	 */
	function compile(c, st, depth) {
		if (depth > lim.maxDepth) throw new InputError('condition nested too deeply')
		if (++st.count > lim.maxConditions) throw new InputError('too many conditions')

		if (c.op === 'and' || c.op === 'or') {
			const d = depth + 1
			const parts = c.v.map((x) => compile(x, st, d))
			return withNot(mergeConditions(parts, c.op === 'or'), c.not)
		}

		const op = leaves[c.op]
		if (!op) throw new InputError(`unknown op: ${c.op}`)
		const { s, v } = /** @type {{ s: string; v: unknown }} */ (c)
		return withNot(op(s, v), c.not)
	}

	/** @param {Condition} c */
	return (c) => compile(c, { count: 0 }, 0)
}

/**
 * Assert `f` allows `op`
 *
 * @param {ResolvedField} f
 * @param {string} s
 * @param {FilterOp} op
 */
function allow(f, s, op) {
	if (!f.filter.includes(op)) throw new InputError(`${op} is not allowed for field: ${s}`)
}
