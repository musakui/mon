import { listParameters, partial } from './parameters.js'
import { body, errorResponse, itemsOf, ok, ref } from './json.js'

/** @import {Context} from './context' */

const badRequest = errorResponse('Invalid input')
const notFound = errorResponse('Not found')
const notJson = errorResponse('The body is not JSON')
const constraint = {
	409: errorResponse('Primary key or unique value already exists'),
	422: errorResponse('Constraint violation, e.g. an unknown related id'),
}

/**
 * @param {string} operationId
 * @param {string} summary
 * @param {unknown[]} parameters
 */
const listOp = (operationId, summary, parameters) => ({
	operationId,
	summary,
	parameters,
	responses: { 200: ok('Matching items', ref('ListResult')), 400: badRequest },
})

/**
 * The routes of the table
 *
 * @param {Context} ctx
 */
export function pathsOf(ctx) {
	const { base, maxBulk, pkSchema, upsertable } = ctx

	/** @param {string} name */
	const many = (name) => ({ type: 'array', items: ref(name), maxItems: maxBulk })

	return {
		[`${base}/list`]: {
			get: listOp('list', 'List items (simple query)', listParameters(ctx)),
			query: {
				...listOp('query', 'List items (structured query)', []),
				requestBody: body(ref('Query')),
				responses: { 200: ok('Matching items', ref('ListResult')), 400: badRequest, 415: notJson },
			},
			post: {
				operationId: 'insert',
				summary: 'Insert items',
				description: 'Insert the items in one transaction (a single item is an array of one)',
				parameters: [partial],
				requestBody: body(many('ItemInsert')),
				responses: {
					201: ok('The stored items', itemsOf('Item')),
					200: ok('With `partial=true`: a result per item', ref('PartialItems')),
					400: badRequest,
					415: notJson,
					...constraint,
				},
			},
			...(upsertable && {
				put: {
					operationId: 'upsert',
					summary: 'Upsert items',
					description: 'Create each item, or update the provided fields of the existing one',
					parameters: [partial],
					requestBody: body(many('ItemUpsert')),
					responses: {
						200: ok(
							'`{ items }`: `{ id, outcome }` of each, or a result per item with `partial=true`',
							{ anyOf: [itemsOf('UpsertResult'), ref('PartialUpserts')] },
						),
						400: badRequest,
						415: notJson,
						...constraint,
					},
				},
			}),
		},
		[`${base}/item/{id}`]: {
			parameters: [{ name: 'id', in: 'path', required: true, schema: pkSchema }],
			get: {
				operationId: 'get',
				summary: 'Get an item',
				responses: { 200: ok('The item', ref('Item')), 400: badRequest, 404: notFound },
			},
			patch: {
				operationId: 'update',
				summary: 'Update an item',
				requestBody: body(ref('ItemInput')),
				responses: {
					200: ok('The updated item', ref('Item')),
					400: badRequest,
					404: notFound,
					415: notJson,
					...constraint,
				},
			},
			delete: {
				operationId: 'delete',
				summary: 'Delete an item',
				responses: {
					204: { description: 'Deleted' },
					400: badRequest,
					404: notFound,
					422: constraint[422],
				},
			},
		},
	}
}
