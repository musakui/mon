import type { Field } from '#/table/types.d.ts'
import type { FieldType } from '#/table/types.d.ts'

type Open<F> = F extends FieldType
	? { type: F; sortable: true; filter: true }
	: F extends { assoc: unknown }
		? F & { filter: true }
		: F & { sortable: true; filter: true }

/** A field that clients can filter with and, unless it is an association, sort by */
export const open = <const F extends Field>(field: F) => {
	const f = (typeof field === 'string' ? { type: field } : field) as Exclude<Field, string>
	return { ...f, filter: true, ...('assoc' in f ? null : { sortable: true }) } as unknown as Open<F>
}
