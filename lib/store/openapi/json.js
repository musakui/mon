/** @import {FieldType} from '../../table/types' */
/** @import {Rec} from '../../util/types' */

export const uint = { type: 'integer', minimum: 0 }
export const bool = { type: 'boolean' }
export const scalarValue = { type: ['string', 'number'] }

/** @param {string} name */
export const ref = (name) => ({ $ref: `#/components/schemas/${name}` })

/** @param {unknown} schema */
export const content = (schema) => ({ 'application/json': { schema } })

/**
 * @param {string} description
 * @param {unknown} schema
 */
export const ok = (description, schema) => ({ description, content: content(schema) })

/** @param {string} description */
export const errorResponse = (description) => ok(description, ref('Error'))

/** @param {unknown} schema */
export const body = (schema) => ({ required: true, content: content(schema) })

/**
 * A closed object schema
 *
 * @param {Rec} properties
 * @param {string[]} [required]
 * @param {Rec} [rest]
 */
export const object = (properties, required, rest) => ({
	type: 'object',
	...rest,
	properties,
	...(required && { required }),
	additionalProperties: false,
})

/**
 * `{ items: [...] }` of a schema
 *
 * @param {string} name
 */
export const itemsOf = (name) => object({ items: { type: 'array', items: ref(name) } }, ['items'])

/**
 * @param {Rec} schema
 * @param {string} description
 */
export const nullable = (schema, description) => ({
	oneOf: [schema, { type: 'null' }],
	description,
})

/** @param {FieldType} type */
export const jsonType = (type) =>
	type === 'real' ? 'number' : type === 'int' ? 'integer' : 'string'
