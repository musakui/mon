import { ident, tag as sql } from '../core/index.js'
import { deleteFrom } from './statement.js'

/** @import {SqlFragment} from '../core/frag' */
/** @import {IdType} from '../util/types' */
/** @import {AssocDef} from './types' */

/**
 * Quote `[joinTable, ownerCol, relatedCol]` identifiers
 *
 * @param {AssocDef} def
 */
export function parts(def) {
	return def.map((s) => ident(s))
}

/**
 * Predicate: owner has `id`
 *
 * @param {AssocDef} def
 * @param {SqlFragment} owner
 * @param {IdType} id
 */
export function has(def, owner, id) {
	const [t, src, dst] = parts(def)
	return sql`EXISTS (SELECT 1 FROM ${t} WHERE ${src} = ${owner} AND ${dst} = ${id})`
}

/**
 * Delete all association rows for `owner`
 *
 * @param {AssocDef} def
 * @param {IdType} owner
 */
export function clear(def, owner) {
	return deleteFrom(def[0], sql`${ident(def[1])} = ${owner}`)
}
