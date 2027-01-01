import { COMPARISON } from '../../table/condition.js'
import { bool, nullable, object, ref, scalarValue, uint } from './json.js'

/** @import {FilterOp} from '../../table/types' */
/** @import {Rec} from '../../util/types' */
/** @import {Context} from './context' */

/**
 * The result of an array body with `partial=true`: one entry per item, in order
 *
 * @param {string} name Schema of the value of a success
 */
const settled = (name) =>
	object(
		{
			items: {
				type: 'array',
				items: {
					oneOf: [
						object({ ok: { const: true }, value: ref(name) }, ['ok', 'value']),
						object(
							{ ok: { const: false }, status: { type: 'integer' }, error: { type: 'string' } },
							['ok', 'status', 'error'],
						),
					],
				},
			},
		},
		['items'],
	)

/**
 * The variants of a condition, for the operators that some field allows
 *
 * @param {Pick<Context, 'entries' | 'id' | 'table'>} ctx
 */
function conditionVariants({ entries, id, table }) {
	const { limits } = table
	/**
	 * A variant for the operators that some field allows
	 *
	 * @param {FilterOp[]} ops
	 * @param {Rec} [v] Schema of the value
	 */
	const leaf = (ops, v) => {
		/** @type {Map<string, { ops: FilterOp[]; fields: string[] }>} */
		const groups = new Map()
		for (const [name, f] of entries) {
			const allowed = ops.filter((o) => f.filter.includes(o))
			if (!allowed.length) continue
			const key = allowed.join('\0')
			const group = groups.get(key)
			if (group) group.fields.push(name)
			else groups.set(key, { ops: allowed, fields: [name] })
		}
		return [...groups.values()].map(({ ops: found, fields }) => ({
			properties: {
				op: found.length === 1 ? { const: found[0] } : { enum: found },
				s: { enum: fields },
				...(v && { v }),
			},
			required: v ? ['op', 's', 'v'] : ['op', 's'],
		}))
	}

	return [
		...leaf(COMPARISON, scalarValue),
		...leaf(['null']),
		...leaf(['like'], { type: 'string' }),
		...leaf(['in'], { type: 'array', items: scalarValue, maxItems: limits.maxList }),
		{
			properties: {
				op: { enum: ['and', 'or'] },
				v: {
					type: 'array',
					items: ref('Condition'),
					maxItems: Math.max(0, limits.maxConditions - 1),
				},
			},
			required: ['op', 'v'],
		},
		...leaf(['has'], id),
		...leaf(['hasAny', 'hasAll'], { type: 'array', items: id, maxItems: limits.maxList }),
	]
}

/**
 * Build OpenAPI `components.schemas` for the table
 *
 * @param {Context} ctx
 */
export function schemasOf(ctx) {
	const { entries, scalars, writable, sortable, limit, pkSchema, required, table, upsertable } = ctx
	const { fieldSchema, names, props } = ctx
	const { pk } = table

	return {
		Item: object(
			Object.fromEntries(
				entries.map(([k, f]) => [
					k,
					{ ...fieldSchema(k, f), ...(f.readonly && { readOnly: true }) },
				]),
			),
			names(entries),
		),
		ItemInput: object(props(writable), undefined, {
			description: 'Missing fields are left alone (update) or defaulted (insert)',
		}),
		ItemInsert: object(props(writable), required.length ? required : undefined, {
			description: 'Like ItemInput, but the fields without a default are required',
		}),
		PartialItems: settled('Item'),
		...(upsertable && {
			ItemUpsert: object(props(writable), [pk], {
				description: 'Like ItemInput, but the primary key is required',
			}),
			PartialUpserts: settled('UpsertResult'),
			UpsertResult: object(
				{ id: pkSchema, outcome: { enum: ['inserted', 'updated', 'unchanged'] } },
				['id', 'outcome'],
			),
		}),
		Condition: {
			type: 'object',
			oneOf: conditionVariants(ctx).map((v) => object({ ...v.properties, not: bool }, v.required)),
		},
		Cursor: object(props(scalars.filter(([k, f]) => f.sortable || k === pk)), [pk], {
			description: 'Keyset position: the primary key and every field in the order',
		}),
		Query: object({
			filter: ref('Condition'),
			...(sortable.length && {
				order: {
					type: 'array',
					maxItems: sortable.length,
					items: object({ field: { enum: names(sortable) }, desc: bool }, ['field']),
				},
			}),
			limit,
			offset: uint,
			after: nullable(ref('Cursor'), 'The page after this position; null is no cursor'),
			before: nullable(ref('Cursor'), 'The page before this position; null is no cursor'),
			total: bool,
			cursors: bool,
		}),
		ListResult: object(
			{
				items: { type: 'array', items: ref('Item') },
				total: uint,
				next: nullable(
					ref('Cursor'),
					'With `cursors`: the `after` of the next page, or null if there is none',
				),
				prev: nullable(
					ref('Cursor'),
					'With `cursors`: the `before` of the previous page, or null if none',
				),
			},
			['items'],
		),
		Error: object(
			{
				error: { type: 'string' },
				index: {
					type: 'integer',
					description: 'Position of the failing item in a bulk request',
				},
			},
			['error'],
		),
	}
}
