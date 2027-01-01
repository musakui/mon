import { tag as sql } from '../core/index.js'
import { clear, has, parts } from '../sql/assoc.js'
import { deleteFrom, onConflict } from '../sql/statement.js'
import { inList, jsonEach } from './json.js'

export { clear, has }

/** @import {SqlFragment} from '../core/frag' */
/**
 * @import {
 *   AssocDef,
 *   Dialect
 * } from '../sql/types'
 */
/** @import {IdType} from '../util/types' */

/**
 * Subquery returning related ids as a JSON array
 *
 * @param {AssocDef} def
 * @param {SqlFragment} owner Owner id expression
 */
export function related(def, owner) {
	const [t, src, dst] = parts(def)
	return sql`(SELECT json_group_array(${dst}) FROM ${t} WHERE ${src} = ${owner})`
}

/**
 * Predicate: owner has any of `ids` (empty -> false)
 *
 * @param {AssocDef} def
 * @param {SqlFragment} owner
 * @param {Iterable<IdType>} ids
 */
export function hasAny(def, owner, ids) {
	const [t, src, dst] = parts(def)
	return sql`EXISTS (SELECT 1 FROM ${t} WHERE ${src} = ${owner} AND ${dst} IN ${inList(ids)})`
}

/**
 * Predicate: owner has all of `ids` (empty -> true)
 *
 * @param {AssocDef} def
 * @param {SqlFragment} owner
 * @param {Iterable<IdType>} ids
 */
export function hasAll(def, owner, ids) {
	const [t, src, dst] = parts(def)
	return sql`NOT EXISTS (SELECT 1 FROM ${jsonEach(ids)} AS j WHERE NOT EXISTS (SELECT 1 FROM ${t} WHERE ${src} = ${owner} AND ${dst} = j.value))`
}

/**
 * `[delete, insert]` statements to replace owner's related ids with `ids`
 *
 * @param {AssocDef} def
 * @param {IdType} owner
 * @param {Iterable<IdType>} ids
 */
export function replace(def, owner, ids) {
	const [t, src, dst] = parts(def)
	return /** @type {[del: SqlFragment, add: SqlFragment]} */ ([
		deleteFrom(def[0], sql`${src} = ${owner} AND ${dst} NOT IN ${inList(ids)}`),
		// `WHERE 1` keeps the parser from reading `ON` as a join
		sql`INSERT INTO ${t} (${src}, ${dst}) SELECT ${owner}, value FROM ${jsonEach(ids)} WHERE 1 ${onConflict([def[1], def[2]], null)}`,
	])
}

/** @type {Dialect['assoc']} */
export const assoc = { related, has, hasAny, hasAll, replace, clear }
