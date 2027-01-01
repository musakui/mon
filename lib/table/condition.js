import { isArr } from '../util/index.js'
import { InputError } from './error.js'
import { parseText } from './value.js'

/**
 * @import {
 *   ComparisonOp,
 *   Condition,
 *   FieldType,
 *   FilterOp
 * } from './types'
 */

/** @type {ComparisonOp[]} */
export const COMPARISON = ['=', '!=', '<', '>', '<=', '>=']

/**
 * @param {string} field
 * @param {{ type: FieldType; filter: FilterOp[] }} info
 * @param {FilterOp | 'contains'} op
 * @param {string | string[]} [text]
 * @param {{ not?: boolean }} [opts]
 * @returns {Condition}
 */
export function fieldCondition(field, info, op, text = '', opts) {
	const real = op === 'contains' ? 'like' : op
	if (!info.filter.includes(real)) throw new InputError(`${field} cannot be filtered with ${op}`)

	/** @param {string} t */
	const one = (t) => parseText(info.type, t, field)

	/** @param {string | string[]} t */
	const only = (t) => {
		if (isArr(t)) throw new InputError(`${field} takes one value with ${op}`)
		return t
	}
	const base = { s: field, ...(opts?.not && { not: true }) }

	if (real === 'null') return { op: real, ...base }
	if (real === 'like') {
		// the text of `contains` is literal, so `\`, `%` and `_` are escaped (see `like`)
		const v = op === 'contains' ? `%${only(text).replace(/[\\%_]/g, '\\$&')}%` : only(text)
		return { op: real, ...base, v }
	}
	if (real === 'in' || real === 'hasAny' || real === 'hasAll') {
		return { op: real, ...base, v: [text].flat().map(one) }
	}
	return { op: real, ...base, v: one(only(text)) }
}

/**
 * @param {Condition[]} conditions
 * @param {'and' | 'or'} [op]
 * @returns {Condition | undefined}
 */
export function groupConditions(conditions, op = 'and') {
	return conditions.length > 1 ? { op, v: conditions } : conditions[0]
}
