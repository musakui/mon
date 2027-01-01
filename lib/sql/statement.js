import {
	raw,
	fromObject,
	ident,
	joinFragments,
	nonEmpty,
	tag as sql,
	toColsVals,
} from '../core/index.js'
import { isArr } from '../util/index.js'

/** @import {SqlFragment} from '../core/frag' */
/** @import {Rec} from '../util/types' */
/** @import {TableName} from './types' */

/** @param {TableName} t */
const table = (t) => (isArr(t) ? ident(...t) : ident(t))

/**
 * `ON CONFLICT` clause
 *
 * - `null` -> `DO NOTHING`
 * - `string[]` -> `DO UPDATE` from `excluded`
 * - `object` -> `DO UPDATE SET`
 *
 * @param {string[]} target Conflict columns (required for `DO UPDATE`)
 * @param {Rec | string[] | null} action
 */
export function onConflict(target, action) {
	const t = target.length ? ` (${target.map((c) => ident(c).sql).join(',')})` : ''

	if (action === null) return raw(`ON CONFLICT${t} DO NOTHING`)

	if (!t) throw new TypeError('DO UPDATE requires a conflict target')

	const acts = isArr(action) ? Object.fromEntries(action.map((c) => [c, excluded(c)])) : action
	const updates = fromObject(acts)
	if (updates.isEmpty) throw new TypeError('DO UPDATE requires at least one column')
	return sql`ON CONFLICT${raw(t)} DO UPDATE SET ${updates}`
}

/**
 * `excluded."col"` reference for upsert actions
 *
 * @param {string} col
 */
export function excluded(col) {
	return sql`excluded.${ident(col)}`
}

/**
 * `INSERT INTO` statement (uses `DEFAULT VALUES` if empty)
 *
 * @param {TableName} into
 * @param {Rec} values
 */
export function insertInto(into, values) {
	const [cols, vals] = toColsVals(Object.entries(values))
	if (cols.isEmpty) return sql`INSERT INTO ${table(into)} DEFAULT VALUES`
	return sql`INSERT INTO ${table(into)} (${cols}) VALUES (${vals})`
}

/**
 * `UPDATE ... SET ... [WHERE ...]` statement, or `null` if `values` is empty
 *
 * @param {TableName} tb
 * @param {Rec} values
 * @param {SqlFragment} [where]
 */
export function updateSet(tb, values, where) {
	const updates = fromObject(values)
	if (updates.isEmpty) return null
	return joinFragments([
		sql`UPDATE ${table(tb)} SET ${updates}`,
		nonEmpty(where) && sql`WHERE ${where}`,
	])
}

/**
 * `DELETE FROM ... [WHERE ...]` statement
 *
 * @param {TableName} tb
 * @param {SqlFragment} [where]
 */
export function deleteFrom(tb, where) {
	return joinFragments([sql`DELETE FROM ${table(tb)}`, nonEmpty(where) && sql`WHERE ${where}`])
}
