import { jsonType, uint } from './json.js'

/**
 * @import {
 *   FieldInfo,
 *   Fields
 * } from '../../table/types'
 */
/** @import {Rec} from '../../util/types' */
/** @import {OpenApiOpts} from '../types' */
/** @typedef {ReturnType<typeof createContext>} Context */

/** @param {FieldInfo} f */
function valueSchema(f) {
	if (f.kind === 'assoc') {
		return {
			type: 'array',
			items: { type: jsonType(f.type) },
			uniqueItems: true,
			...(f.resource && { 'x-resource': f.resource }),
		}
	}
	if (f.type === 'json') {
		// any JSON value; narrow it with the `fields` annotations
		return {
			...(!f.nullable && { not: { type: 'null' } }),
			...(f.merge && { description: 'Merged into the stored value (RFC 7396)' }),
		}
	}
	if (f.type === 'blob') {
		return {
			type: f.nullable ? ['string', 'null'] : 'string',
			pattern: '^([0-9a-fA-F]{2})*$',
			description: 'Hex text',
		}
	}
	return {
		type: f.nullable ? [jsonType(f.type), 'null'] : jsonType(f.type),
		...(f.resource && { 'x-resource': f.resource }),
	}
}

/**
 * Build shared table/option context for OpenAPI generators
 *
 * @template {Fields} F
 * @param {OpenApiOpts<F>} opts
 */
export function createContext(opts) {
	const { table } = opts
	const entries = Object.entries(table.fields)
	const scalars = entries.filter(([, f]) => f.kind !== 'assoc')
	const assocs = entries.filter(([, f]) => f.kind === 'assoc')

	/** @type {Rec<Rec | undefined>} */
	const notes = opts.fields ?? {}
	for (const k of Object.keys(notes)) {
		if (!Object.hasOwn(table.fields, k)) throw new TypeError(`unknown field: ${k}`)
	}

	const required = opts.required ?? []
	for (const k of required) {
		if (!Object.hasOwn(table.fields, k)) throw new TypeError(`unknown field: ${k}`)
		if (table.fields[k].readonly) throw new TypeError(`field is read-only: ${k}`)
	}

	/**
	 * Field schema with caller overrides applied
	 *
	 * @param {string} k
	 * @param {FieldInfo} f
	 */
	const fieldSchema = (k, f) => ({ ...valueSchema(f), ...notes[k] })

	const idTypes = [...new Set(assocs.map(([, f]) => jsonType(f.type)))]

	return {
		table,
		entries,
		scalars,
		required,
		fieldSchema,
		base: (opts.base ?? '').replace(/\/+$/, ''),
		maxBulk: table.limits.maxBulk,
		upsertable: !table.fields[table.pk].readonly,
		/** @param {typeof entries} list */
		names: (list) => list.map(([k]) => k),
		/** @param {typeof entries} list */
		props: (list) => Object.fromEntries(list.map(([k, f]) => [k, fieldSchema(k, f)])),
		id: { type: idTypes.length === 1 ? idTypes[0] : idTypes },
		pkSchema: { type: jsonType(table.fields[table.pk].type) },
		sortable: scalars.filter(([, f]) => f.sortable),
		writable: entries.filter(([, f]) => !f.readonly),
		limit: {
			...uint,
			maximum: table.limits.maxLimit,
			default: table.limits.defaultLimit,
		},
	}
}
