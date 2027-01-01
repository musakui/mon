import { concat, raw, mergeConditions, tag as sql } from '../core/index.js'
import { InputError } from './error.js'
import { isOfType } from './value.js'

/** @import {SqlFragment} from '../core/frag' */
/** @import {Dialect} from '../sql/types' */
/** @import {Rec} from '../util/types' */
/**
 * @import {
 *   OrderTerm,
 *   QueryOpts,
 *   ResolvedField,
 *   ScalarField,
 *   Term
 * } from './types'
 */

/**
 * Ordering and keyset (cursor) paging for one table
 *
 * @param {object} opts
 * @param {number} opts.maxOrder
 * @param {string} opts.pk Primary key field name
 * @param {ScalarField} opts.pkField Primary key field
 * @param {(s: string) => ResolvedField} opts.field
 * @param {Pick<Dialect, 'sortsAfter'>} opts.dialect
 */
export function createKeyset({ pk, pkField, field, maxOrder, dialect }) {
	/** @param {string} s */
	function sortable(s) {
		const f = field(s)
		if (!f.sortable || f.kind === 'assoc') throw new InputError(`field cannot be sorted: ${s}`)
		return f
	}

	/**
	 * Order terms, with the primary key as a tie-breaker
	 *
	 * @param {OrderTerm[]} [ts]
	 */
	function terms(ts) {
		const seen = new Set()
		/** @type {Term[]} */
		const out = (ts ?? []).map((t) => {
			const f = sortable(t.field)
			if (seen.has(t.field)) throw new InputError(`duplicate order field: ${t.field}`)
			seen.add(t.field)
			return {
				key: t.field,
				desc: !!t.desc,
				field: f,
			}
		})
		if (out.length > maxOrder) throw new InputError('too many order terms')
		if (!out.some((t) => t.key === pk)) out.push({ key: pk, field: pkField, desc: false })
		return out
	}

	/**
	 * @param {Term[]} all
	 * @param {boolean} flip Reverse every direction
	 */
	function orderBy(all, flip) {
		const ts = all.map((t) => sql`${t.field.expr} ${raw(t.desc !== flip ? 'DESC' : 'ASC')}`)
		return sql`ORDER BY ${concat(ts, ', ')}`
	}

	return {
		terms,
		orderBy,

		/**
		 * `ORDER BY` clause for `ts`
		 *
		 * @param {OrderTerm[]} [ts]
		 */
		order: (ts) => orderBy(terms(ts), false),

		/**
		 * Cursor pointing at `item` (primary key + order fields)
		 *
		 * @param {Rec} item
		 * @param {OrderTerm[]} [ts]
		 */
		cursorOf(item, ts) {
			return Object.fromEntries(
				terms(ts).map(({ key }) => {
					if (!Object.hasOwn(item, key)) throw new InputError(`item requires ${key}`)
					return [key, item[key]]
				}),
			)
		},

		/**
		 * Extract active cursor and direction (`before` -> `reverse: true`)
		 *
		 * @param {Pick<QueryOpts, 'after' | 'before' | 'offset'>} [q]
		 */
		cursor(q) {
			const { after, before } = q ?? {}
			// a `null` cursor (the `next` or `prev` of a last page) is no cursor
			if (after != null && before != null) {
				throw new InputError('after and before cannot be combined')
			}
			const cursor = after ?? before
			if (cursor && q?.offset) throw new InputError('a cursor cannot be combined with offset')
			return { cursor, reverse: before != null }
		},

		/**
		 * Predicate for rows strictly after (or before) `cursor`
		 *
		 * @param {Rec} cursor
		 * @param {Term[]} all
		 * @param {boolean} before
		 */
		where(cursor, all, before) {
			// the primary key is unique, so terms after it never decide anything
			const used = all.slice(0, all.findIndex((t) => t.key === pk) + 1)
			// fields after the key are allowed (a whole last item as a cursor), but not needed
			const allowed = new Set(all.map((t) => t.key))
			for (const k of Object.keys(cursor)) {
				if (!allowed.has(k)) throw new InputError(`unknown cursor key: ${k}`)
			}

			/** @type {SqlFragment[]} */
			const eqs = []
			/** @type {SqlFragment[]} */
			const afters = []
			for (const { key, field: f, desc: d } of used) {
				if (!Object.hasOwn(cursor, key)) throw new InputError(`cursor requires ${key}`)
				const x = cursor[key]
				if (x === null ? !f.nullable : !isOfType(f.type, x)) {
					throw new InputError(`cursor ${key} must be ${f.nullable ? 'null or ' : ''}${f.type}`)
				}
				const e = f.expr
				const desc = d !== before
				eqs.push(x === null ? sql`${e} IS NULL` : sql`${e} = ${x}`)
				afters.push(
					dialect.sortsAfter(e, /** @type {string | number | null} */ (x), desc, f.nullable),
				)
			}
			return mergeConditions(
				afters.map((a, i) => mergeConditions([...eqs.slice(0, i), a])),
				true,
			)
		},
	}
}
