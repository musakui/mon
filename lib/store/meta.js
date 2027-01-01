/** @import {Fields} from '../table/types' */
/** @import {Rec} from '../util/types' */
/**
 * @import {
 *   FieldMeta,
 *   MetaAction,
 *   MetaOpts,
 *   TableMeta
 * } from './types'
 */

/** @type {readonly MetaAction[]} */
const ALL_ACTIONS = ['list', 'get', 'insert', 'upsert', 'update', 'delete']

/**
 * Plain-JSON table descriptor for generic UIs and multi-table catalogs
 *
 * @template {Fields} F
 * @param {MetaOpts<F>} opts
 * @returns {TableMeta}
 */
export function createMeta(opts) {
	const { table } = opts
	const upsertable = !table.fields[table.pk].readonly

	if (opts.label !== undefined) {
		if (!Object.hasOwn(table.fields, opts.label))
			throw new TypeError(`unknown field: ${opts.label}`)
		if (table.fields[opts.label].kind === 'assoc') {
			throw new TypeError(`label cannot be an association: ${opts.label}`)
		}
	}

	/** @type {Rec<Rec | undefined>} */
	const notes = opts.fields ?? {}
	for (const k of Object.keys(notes)) {
		if (!Object.hasOwn(table.fields, k)) throw new TypeError(`unknown field: ${k}`)
	}

	const required = new Set(opts.required ?? [])
	for (const k of required) {
		if (!Object.hasOwn(table.fields, k)) throw new TypeError(`unknown field: ${k}`)
		if (table.fields[k].readonly) throw new TypeError(`field is read-only: ${k}`)
	}

	/** @type {MetaAction[]} */
	let actions
	if (opts.actions === undefined) {
		actions = upsertable ? [...ALL_ACTIONS] : ALL_ACTIONS.filter((a) => a !== 'upsert')
	} else {
		for (const a of opts.actions) {
			if (!ALL_ACTIONS.includes(a)) throw new TypeError(`unknown action: ${a}`)
			if (a === 'upsert' && !upsertable) {
				throw new TypeError(`upsert is not allowed with a read-only ${table.pk}`)
			}
		}
		actions = [...new Set(opts.actions)]
	}

	/** @type {Rec<FieldMeta>} */
	const fields = {}
	for (const [k, info] of Object.entries(table.fields)) {
		fields[k] = {
			...notes[k],
			...info,
			filter: [...info.filter],
			...(required.has(k) && { required: true }),
		}
	}

	return {
		...opts.extra,
		name: table.name,
		...(opts.base !== undefined && { base: opts.base.replace(/\/+$/, '') }),
		...(opts.title !== undefined && { title: opts.title }),
		pk: table.pk,
		...(opts.label !== undefined && { label: opts.label }),
		actions,
		limits: { ...table.limits },
		fields,
	}
}
