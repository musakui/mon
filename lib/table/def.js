import {
	concat,
	raw,
	ident,
	joinFragments,
	mergeConditions,
	nonEmpty,
	tag as sql,
} from '../core/index.js'
import { isArr, isPosInt, isStr } from '../util/index.js'
import { COMPARISON } from './condition.js'
import { InputError } from './error.js'
import { createFilter } from './filter.js'
import { createKeyset } from './keyset.js'
import { resolveLimits } from './limits.js'
import { isOfType, parseText, toHexText, toId, toIds, toJsonText } from './value.js'

/**
 * @import {
 *   FieldInfo,
 *   Fields,
 *   FieldType,
 *   FilterOp,
 *   ItemOf,
 *   PageOpts,
 *   RawField,
 *   ResolvedField,
 *   TableDef,
 *   TableDefOpts,
 *   WriteResult
 * } from './types'
 */

const SCALAR_OPS = [...COMPARISON, 'in']
const ASSOC_OPS = ['has', 'hasAny', 'hasAll']

/** @param {FieldType} type */
const isKeyType = (type) => type === 'int' || type === 'text'

/**
 * @template {Fields} F
 * @param {TableDefOpts<F>} opts
 */
export function createTableDef(opts) {
	const name = opts.name
	const dialect = opts.dialect
	if (!dialect) throw new TypeError('dialect is required')
	const fields = new Map(
		Object.entries(opts.fields).map(([k, d]) => [k, resolveField(name, k, d, dialect)]),
	)
	const entries = [...fields]

	const pk = /** @type {keyof F & string} */ (opts.pk ?? 'id')
	const found = fields.get(pk)
	if (!found || found.kind !== 'column' || !isKeyType(found.type) || found.nullable) {
		throw new TypeError(`primary key must be a non-null integer or text column field: ${pk}`)
	}

	/** @param {string} s */
	function field(s) {
		const f = fields.get(s)
		if (!f) throw new InputError(`unknown field: ${s}`)
		return f
	}

	const tb = ident(name)
	const pkField = found
	const owner = pkField.expr
	const lim = resolveLimits(opts.limits)

	// an order cannot be longer than the fields that can be sorted
	const maxOrder = entries.filter(([, f]) => f.sortable).length
	const keyset = createKeyset({ field, pk, pkField, maxOrder, dialect })
	const compile = createFilter({ field, owner, lim, dialect })

	/** Fields that the database returns as JSON text */
	const parsedKeys = dialect.parseJson
		? entries.flatMap(([k, f]) => (f.kind === 'assoc' || f.type === 'json' ? [k] : []))
		: []

	/**
	 * @param {ResolvedField} f
	 * @param {string} key
	 */
	const select = (f, key) => {
		const expr =
			f.kind === 'assoc'
				? dialect.assoc.related(f.def, owner)
				: f.type === 'blob'
					? dialect.hexOf(f.expr)
					: f.expr
		return sql`${expr} AS ${ident(key)}`
	}

	/** @param {PageOpts} [p] */
	function page(p) {
		const { limit, offset } = p ?? {}
		// a limit is clamped, but an offset that cannot be bound is the client's mistake
		if (offset !== undefined && !isPosInt(offset)) {
			throw new InputError('offset must be an integer >= 0')
		}
		if (limit === undefined) return dialect.limitOffset(undefined, offset)
		return dialect.limitOffset(
			limit >= 0 ? Math.trunc(Math.min(limit, lim.maxLimit)) : lim.maxLimit,
			offset,
		)
	}

	const allCols = concat(
		entries.map(([k, f]) => select(f, k)),
		', ',
	)

	/** @param {unknown} val */
	const id = (val) => toId(val, pkField.type)

	return /** @type {TableDef<F>} */ ({
		name,
		pk,
		pkColumn: pkField.column,
		limits: lim,
		dialect,
		page,
		id,
		assocs: Object.fromEntries(
			entries.flatMap(([k, f]) => (f.kind === 'assoc' ? [[k, f.def]] : [])),
		),
		ref(key) {
			const f = field(key)
			return 'expr' in f ? f.expr : undefined
		},
		filter: (cond) => (cond ? compile(cond) : raw('TRUE')),
		fields: /** @type {Record<keyof F & string, FieldInfo>} */ (
			Object.fromEntries(entries.map(([k, fd]) => [k, mapField(fd)]))
		),
		order: keyset.order,
		cursorOf: keyset.cursorOf,
		get: (value) => sql`SELECT ${allCols} FROM ${tb} WHERE ${owner} = ${id(value)}`,
		parse(s, text) {
			return parseText(field(s).type, text, s)
		},
		projection(names) {
			return names
				? concat(
						names.map((k) => select(field(k), k)),
						', ',
					)
				: allCols
		},
		read(row) {
			const out = { ...row }
			for (const k of parsedKeys) {
				if (isStr(out[k])) out[k] = JSON.parse(out[k])
			}
			return /** @type {ItemOf<F>} */ (out)
		},
		write(item, wo) {
			/** @type {WriteResult} */
			const out = { values: {}, assocs: {} }
			for (const [k, v] of Object.entries(item)) {
				if (v === undefined) continue
				const f = fields.get(k)
				if (!f) throw new InputError(`unknown field: ${k}`)
				if (f.readonly) throw new InputError(`field is read-only: ${k}`)
				if (f.kind === 'column') {
					if (f.type === 'json' && v !== null) {
						const text = toJsonText(k, v)
						if (text.length > lim.maxJson) throw new InputError(`${k} is too large`)
						// `null` for a missing value is not a merge, it clears the column
						out.values[f.column] =
							wo?.merge && f.merge && dialect.jsonMerge ? dialect.jsonMerge(f.expr, text) : text
						continue
					}
					if (f.type === 'blob' && v !== null) {
						out.values[f.column] = dialect.fromHex(toHexText(k, v, lim.maxBlob))
						continue
					}
					if (v === null ? !f.nullable : !isOfType(f.type, v)) {
						throw new InputError(v === null ? `${k} must not be null` : `${k} must be ${f.type}`)
					}
					out.values[f.column] = /** @type {string | number | null} */ (v)
					continue
				}
				out.assocs[k] = toIds(v, { max: lim.maxList, type: f.type })
			}
			return out
		},
		query(q, extra) {
			const { cursor, reverse } = keyset.cursor(q)
			const terms = keyset.terms(q?.order)
			const base = [
				q?.filter ? compile(q.filter) : undefined,
				nonEmpty(extra?.where) && sql`(${extra?.where})`,
			]
			const countWhere = mergeConditions(base)
			const listWhere = mergeConditions([
				...base,
				cursor ? keyset.where(cursor, terms, reverse) : undefined,
			])
			const from = nonEmpty(extra?.from) ?? tb
			const columns = nonEmpty(extra?.columns) ?? (q?.ids ? select(pkField, pk) : allCols)
			// custom FROM scopes (joins) may multiply rows
			const countExpr = nonEmpty(extra?.from) ? sql`DISTINCT ${owner}` : raw('*')

			return {
				list: joinFragments([
					sql`SELECT ${columns} FROM ${from} WHERE ${listWhere}`,
					keyset.orderBy(terms, reverse),
					page(q),
				]),
				count: sql`SELECT COUNT(${countExpr}) AS count FROM ${from} WHERE ${countWhere}`,
				reverse,
			}
		},
	})
}

/**
 * @param {string} table
 * @param {string} key
 * @param {FieldType | RawField} def
 * @param {import('./types').Dialect} dialect
 * @returns {ResolvedField}
 */
function resolveField(table, key, def, dialect) {
	const raw = isStr(def) ? { type: def } : def
	const { type, column, expr, assoc: ad, resource, filter = false } = raw

	if ([ad !== undefined, expr !== undefined, column !== undefined].filter(Boolean).length > 1) {
		throw new TypeError(`field cannot combine assoc, expr, and column: ${key}`)
	}
	if (column !== undefined && (!isStr(column) || column === '')) {
		throw new TypeError(`column must be a non-empty string: ${key}`)
	}
	if (
		ad !== undefined &&
		(!isArr(ad) || ad.length !== 3 || !ad.every((s) => isStr(s) && s !== ''))
	) {
		throw new TypeError(`invalid association for field: ${key}`)
	}

	if (raw.merge && (type !== 'json' || ad || expr)) {
		throw new TypeError(`merge needs a json column field: ${key}`)
	}
	if (raw.merge && !dialect.jsonMerge) {
		throw new TypeError(`merge is not supported by this dialect: ${key}`)
	}

	if (resource !== undefined && (!(ad || isKeyType(type)) || !isStr(resource) || resource === '')) {
		throw new TypeError(`resource needs an association or an int or text field, and a name: ${key}`)
	}

	const nullable = !!raw.nullable
	if (ad && (!isKeyType(type) || nullable)) {
		throw new TypeError(`invalid association for field: ${key}`)
	}

	if (raw.sortable) {
		if (ad) throw new TypeError(`an association cannot be sorted: ${key}`)
		if (type === 'json' || type === 'blob') {
			throw new TypeError(`a ${type} field cannot be sorted: ${key}`)
		}
	}

	const all = filterOps(!!ad, type, nullable)
	if (isArr(filter) && !filter.every((o) => all.includes(o))) {
		throw new TypeError(`invalid filter for field: ${key}`)
	}

	const base = {
		type,
		nullable,
		sortable: !!raw.sortable,
		readonly: !!raw.readonly || (!ad && !!expr),
		filter: /** @type {FilterOp[]} */ (isArr(filter) ? [...new Set(filter)] : filter ? all : []),
	}

	if (ad) return { kind: 'assoc', ...base, def: ad, resource }
	if (expr) return { kind: 'computed', ...base, expr: sql`(${expr})`, resource }

	const col = column ?? key
	return {
		kind: 'column',
		...base,
		column: col,
		expr: ident(table, col),
		merge: !!raw.merge,
		resource,
	}
}

/**
 * The public description of a field
 *
 * @param {ResolvedField} fd
 */
function mapField(fd) {
	const { kind, type, nullable, sortable, readonly, filter } = fd
	return {
		kind,
		type,
		nullable,
		sortable,
		readonly,
		filter,
		...('merge' in fd && fd.merge && { merge: true }),
		...('resource' in fd && fd.resource && { resource: fd.resource }),
	}
}

/**
 * @param {boolean} assoc
 * @param {FieldType} type
 * @param {boolean} nullable
 */
function filterOps(assoc, type, nullable) {
	if (assoc) return [...ASSOC_OPS]
	if (type === 'json' || type === 'blob') return nullable ? ['null'] : []
	return [...SCALAR_OPS, ...(type === 'text' ? ['like'] : []), ...(nullable ? ['null'] : [])]
}
