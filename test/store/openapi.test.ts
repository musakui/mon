import { describe, it, expect, beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'

import { createDriver } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { createOpenApi as openApi } from '#/store/index.js'
import { createHandler } from '../handler.js'
import { open } from '../fields.js'
import { createDb } from '../fixtures.js'

/** The tests probe the document by path, so they read it as loose JSON */
const createOpenApi = (opts: Parameters<typeof openApi>[0]) => openApi(opts) as any

/** Just enough JSON Schema to check the generated schemas against real traffic */
function validate(doc: any, schema: any, value: any, path = '$'): string[] {
	if (schema.$ref) {
		const name = schema.$ref.replace('#/components/schemas/', '')
		return validate(doc, doc.components.schemas[name], value, path)
	}
	const errs: string[] = []
	const typeOk = (t: string) =>
		t === 'null'
			? value === null
			: t === 'integer'
				? Number.isInteger(value)
				: t === 'number'
					? typeof value === 'number'
					: t === 'array'
						? Array.isArray(value)
						: t === 'object'
							? typeof value === 'object' && value !== null && !Array.isArray(value)
							: typeof value === t
	if (schema.type && ![schema.type].flat().some(typeOk)) errs.push(`${path}: type`)
	if (schema.enum && !schema.enum.includes(value)) errs.push(`${path}: enum`)
	if ('const' in schema && schema.const !== value) errs.push(`${path}: const`)
	if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${path}: minimum`)
	if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${path}: maximum`)
	if (Array.isArray(value)) {
		if (schema.maxItems !== undefined && value.length > schema.maxItems)
			errs.push(`${path}: maxItems`)
		if (schema.uniqueItems && new Set(value).size !== value.length) errs.push(`${path}: unique`)
		if (schema.items)
			value.forEach((v, i) => errs.push(...validate(doc, schema.items, v, `${path}[${i}]`)))
	}
	if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
		for (const k of schema.required ?? []) if (!(k in value)) errs.push(`${path}: missing ${k}`)
		for (const [k, v] of Object.entries(value)) {
			if (schema.properties?.[k])
				errs.push(...validate(doc, schema.properties[k], v, `${path}.${k}`))
			else if (schema.additionalProperties === false && schema.properties)
				errs.push(`${path}: extra ${k}`)
		}
	}
	if (schema.allOf) for (const s of schema.allOf) errs.push(...validate(doc, s, value, path))
	if (schema.oneOf) {
		const ok = schema.oneOf.filter((s: any) => validate(doc, s, value, path).length === 0)
		if (ok.length !== 1) errs.push(`${path}: oneOf matched ${ok.length}`)
	}
	if (schema.anyOf) {
		const ok = schema.anyOf.filter((s: any) => validate(doc, s, value, path).length === 0)
		if (!ok.length) errs.push(`${path}: anyOf matched none`)
	}
	return errs
}

const valid = (doc: any, name: string, value: unknown) =>
	validate(doc, { $ref: `#/components/schemas/${name}` }, value)

let db: DatabaseSync
let handle: ReturnType<typeof createHandler>
let doc: any

const call = async (
	method: string,
	path: string,
	body?: unknown,
): Promise<{ status: number; body: any }> => {
	const res = await handle(
		new Request(`http://x/api${path}`, {
			method,
			headers: { 'content-type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	)
	return { status: res.status, body: res.status === 204 ? null : await res.json() }
}

beforeEach(async () => {
	db = createDb(
		'ALTER TABLE projects ADD COLUMN score REAL; INSERT INTO tags VALUES (1), (2), (3);',
	)
})

describe('document', () => {
	const make = () =>
		createOpenApi({
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: {
					id: open('int'),
					name: open('text'),
					status: open({ type: 'text', nullable: true }),
					tags: open({ type: 'int', assoc: ['project_tags', 'project_id', 'tag_id'] }),
				},
			}),
			base: '/api/projects/',
			title: 'Projects',
			version: '1.2.3',
		})

	it('describes the fixed protocol, with QUERY as the query operation', () => {
		const d = make()
		expect(d.openapi).toBe('3.2.0')
		expect(d.info).toEqual({ title: 'Projects', version: '1.2.3' })
		expect(Object.keys(d.paths)).toEqual(['/api/projects/list', '/api/projects/item/{id}'])
		const list = d.paths['/api/projects/list']
		expect(Object.keys(list).sort()).toEqual(['get', 'post', 'put', 'query'])
		expect(list.query.requestBody.required).toBe(true)
		expect(Object.keys(d.paths['/api/projects/item/{id}']).sort()).toEqual([
			'delete',
			'get',
			'parameters',
			'patch',
		])
		// every operation with a JSON requestBody declares 415
		for (const op of [list.query, list.post, list.put, d.paths['/api/projects/item/{id}'].patch]) {
			expect(Object.keys(op.responses)).toContain('415')
		}
		expect(Object.keys(list.get.responses)).not.toContain('415')
		expect(Object.keys(d.paths['/api/projects/item/{id}'].get.responses)).not.toContain('415')
		expect(Object.keys(d.paths['/api/projects/item/{id}'].delete.responses)).not.toContain('415')
	})

	it('derives field schemas from the table', () => {
		const { schemas } = make().components
		expect(schemas.Item.properties).toEqual({
			id: { type: 'integer' },
			name: { type: 'string' },
			status: { type: ['string', 'null'] },
			tags: { type: 'array', items: { type: 'integer' }, uniqueItems: true },
		})
		expect(schemas.Item.required).toEqual(['id', 'name', 'status', 'tags'])
		expect(schemas.ItemInput.required).toBeUndefined()
		expect(schemas.ItemUpsert.required).toEqual(['id'])
		expect(schemas.ItemUpsert.properties).toEqual(schemas.ItemInput.properties)
	})

	it('leaves computed fields out of input schemas and marks them read-only', async () => {
		const { raw } = await import('#/core/index.js')
		const d = createOpenApi({
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: { id: 'int', shout: { type: 'text', expr: raw('upper(name)') } },
			}),
		})
		expect(d.components.schemas.Item.properties.shout).toEqual({ type: 'string', readOnly: true })
		expect(d.components.schemas.ItemInput.properties).not.toHaveProperty('shout')
	})

	it('omits PUT /list and upsert schemas when the primary key is read-only', () => {
		const d = createOpenApi({
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: {
					id: { type: 'int', readonly: true },
					name: 'text',
				},
				limits: { maxBulk: 25 },
			}),
		})
		const { ItemInput, ItemInsert } = d.components.schemas
		expect(ItemInput.properties).not.toHaveProperty('id')
		expect(ItemInsert.properties).not.toHaveProperty('id')
		expect(d.paths['/list']).not.toHaveProperty('put')
		expect(d.components.schemas).not.toHaveProperty('ItemUpsert')
		expect(d.components.schemas).not.toHaveProperty('UpsertResult')
		expect(d.components.schemas).not.toHaveProperty('PartialUpserts')
		expect(d.paths['/list'].post.requestBody.content['application/json'].schema.maxItems).toBe(25)
	})

	it('bounds and/or maxItems to maxConditions - 1 to account for the enclosing node', () => {
		const d = createOpenApi({
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: { id: 'int' },
				limits: { maxConditions: 10 },
			}),
		})
		const group = d.components.schemas.Condition.oneOf.find((v: any) =>
			v.properties.op.enum?.includes('and'),
		)
		expect(group.properties.v.maxItems).toBe(9)
	})

	it('documents is:null and prefixed-term negation in field parameter descriptions', () => {
		const d = createOpenApi({
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: {
					id: 'int',
					status: { type: 'text', nullable: true, filter: ['=', 'null'] },
				},
			}),
		})
		const desc = d.paths['/list'].get.parameters.find((p: any) => p.name === 'status').description
		expect(desc).toContain('`is:null`')
		expect(desc).not.toContain('`is:value`')
		expect(desc).toContain('prefixed terms')
	})

	it('names only fields that exist, and has association operators only when there are any', () => {
		const q = (d: any) => d.components.schemas.Condition.oneOf.map((v: any) => v.properties.op)
		expect(JSON.stringify(q(make()))).toContain('hasAll')
		const plain = createOpenApi({
			table: createTableDef({ dialect: sqlite, name: 'tags', fields: { id: open('int') } }),
		})
		expect(JSON.stringify(q(plain))).not.toContain('hasAll')
		expect(plain.paths['/list'].get.parameters.map((p: any) => p.name)).toEqual([
			'limit',
			'offset',
			'order',
			'total',
			'cursors',
			'after',
			'before',
			'filter',
			'id',
		])
	})

	it('follows what each field allows', () => {
		const d = createOpenApi({
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: {
					id: { type: 'int', sortable: true },
					name: { type: 'text', sortable: true, filter: ['=', 'like'] },
					note: 'text',
					owner: { type: 'text', readonly: true },
				},
			}),
		})
		const params = d.paths['/list'].get.parameters
		// only fields with a filter operator get a parameter, described by those operators
		expect(params.filter((p: any) => ['id', 'name', 'note', 'owner'].includes(p.name))).toEqual([
			expect.objectContaining({ name: 'name', description: expect.stringContaining('`li:value`') }),
		])
		expect(params.find((p: any) => p.name === 'name').description).not.toContain('`gt:value`')
		// only sortable fields can be ordered by, and cursors carry those and the key
		const { Query, Cursor, Condition, Item, ItemInput } = d.components.schemas
		expect(Query.properties.order.items.properties.field.enum).toEqual(['id', 'name'])
		expect(Object.keys(Cursor.properties)).toEqual(['id', 'name'])
		// conditions only name the operators and fields that are allowed
		expect(Condition.oneOf.map((v: any) => v.properties.op)).toEqual([
			{ const: '=' },
			{ const: 'like' },
			{ enum: ['and', 'or'] },
		])
		expect(Item.properties.owner).toEqual({ type: 'string', readOnly: true })
		expect(ItemInput.properties).not.toHaveProperty('owner')
	})

	it('keeps per-field comparison and association operator subsets separate in Condition', () => {
		const d = createOpenApi({
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: {
					id: 'int',
					status: { type: 'text', filter: ['='] },
					score: { type: 'real', filter: ['=', '>', '<'] },
					tags: {
						type: 'int',
						assoc: ['project_tags', 'project_id', 'tag_id'],
						filter: ['hasAny'],
					},
					members: {
						type: 'int',
						assoc: ['project_members', 'project_id', 'user_id'],
						filter: ['hasAll'],
					},
				},
			}),
		})
		expect(valid(d, 'Condition', { op: '=', s: 'status', v: 'open' })).toEqual([])
		expect(valid(d, 'Condition', { op: '>', s: 'status', v: 'open' })).not.toEqual([])
		expect(valid(d, 'Condition', { op: '>', s: 'score', v: 1 })).toEqual([])
		expect(valid(d, 'Condition', { op: 'hasAny', s: 'tags', v: [1] })).toEqual([])
		expect(valid(d, 'Condition', { op: 'hasAll', s: 'tags', v: [1] })).not.toEqual([])
		expect(valid(d, 'Condition', { op: 'hasAll', s: 'members', v: [1] })).toEqual([])
	})

	it('has no order or filter parameters when nothing can be sorted or filtered', () => {
		const d = createOpenApi({
			table: createTableDef({ dialect: sqlite, name: 'tags', fields: { id: 'int' } }),
		})
		expect(d.paths['/list'].get.parameters.map((p: any) => p.name)).toEqual([
			'limit',
			'offset',
			'total',
			'cursors',
			'after',
			'before',
			'filter',
		])
		expect(d.components.schemas.Query.properties).not.toHaveProperty('order')
	})

	it('is plain JSON data', () => {
		const d = make()
		expect(JSON.parse(JSON.stringify(d))).toEqual(d)
	})
})

describe('customisation', () => {
	const table = createTableDef({
		dialect: sqlite,
		name: 'projects',
		fields: {
			id: open('int'),
			name: open('text'),
			status: open('int'),
			tags: open({ type: 'int', assoc: ['project_tags', 'project_id', 'tag_id'] }),
		},
	})

	const status = {
		title: 'Status',
		oneOf: [
			{ const: 0, title: 'Draft' },
			{ const: 1, title: 'Published' },
		],
	}

	it('merges field annotations over the derived schemas', () => {
		const { schemas } = createOpenApi({
			table,
			fields: { name: { title: 'Name', format: 'slug' }, status },
		}).components
		for (const s of ['Item', 'ItemInput', 'ItemUpsert']) {
			expect(schemas[s].properties.name).toEqual({ type: 'string', title: 'Name', format: 'slug' })
			expect(schemas[s].properties.status).toEqual({ type: 'integer', ...status })
			expect(schemas[s].properties.id).toEqual({ type: 'integer' })
		}
	})

	it('lets annotations win, but not over read-only', async () => {
		const { raw } = await import('#/core/index.js')
		const d = createOpenApi({
			table: createTableDef({
				dialect: sqlite,
				name: 'projects',
				fields: { id: 'int', shout: { type: 'text', expr: raw('upper(name)') } },
			}),
			fields: { shout: { type: 'string', readOnly: false, title: 'Shout' } },
		})
		expect(d.components.schemas.Item.properties.shout).toEqual({
			type: 'string',
			readOnly: true,
			title: 'Shout',
		})
	})

	it('rejects annotations for fields that do not exist', () => {
		expect(() => createOpenApi({ table, fields: { nope: { title: 'x' } } as never })).toThrow(
			'unknown field: nope',
		)
	})

	it('adds to info, and the additions win', () => {
		const d = createOpenApi({
			table,
			title: 'Projects',
			info: { description: 'All projects', title: 'Renamed' },
		})
		expect(d.info).toEqual({ title: 'Renamed', version: '0.0.0', description: 'All projects' })
	})

	it('adds top-level properties and components, but never replaces the generated ones', () => {
		const d = createOpenApi({
			table,
			document: {
				openapi: '9.9.9',
				paths: { '/x': {} },
				servers: [{ url: 'https://example.com' }],
				security: [{ key: [] }],
				components: {
					securitySchemes: { key: { type: 'apiKey', in: 'header', name: 'x-key' } },
					schemas: { Extra: { type: 'string' }, Item: { type: 'null' } },
				},
			},
		})
		expect(d.openapi).toBe('3.2.0')
		expect(Object.keys(d.paths)).toEqual(['/list', '/item/{id}'])
		expect(d.servers).toEqual([{ url: 'https://example.com' }])
		expect(d.security).toEqual([{ key: [] }])
		expect(d.components.securitySchemes.key.type).toBe('apiKey')
		expect(d.components.schemas.Extra).toEqual({ type: 'string' })
		expect(d.components.schemas.Item.type).toBe('object')
	})

	it('is unchanged without options, and stays plain JSON', () => {
		const plain = createOpenApi({ table })
		const d = createOpenApi({ table, fields: { name: { title: 'Name' } }, info: { a: 1 } })
		expect(createOpenApi({ table, fields: {}, info: {}, document: {} })).toEqual(plain)
		expect(JSON.parse(JSON.stringify(d))).toEqual(d)
	})
})

describe('defaultLimit', () => {
	it('is the default of the limit parameter and of the QUERY body', () => {
		const make = (limits?: { defaultLimit?: number; maxLimit?: number }) =>
			createOpenApi({
				table: createTableDef({ dialect: sqlite, name: 'projects', fields: { id: 'int' }, limits }),
			})
		const limitParam = (d: any) =>
			d.paths['/list'].get.parameters.find((p: any) => p.name === 'limit')
		expect(limitParam(make({ defaultLimit: 25 })).schema.default).toBe(25)
		expect(limitParam(make()).schema.default).toBe(100)
		expect(limitParam(make({ maxLimit: 40 })).schema.default).toBe(40)
	})
})

describe('contract with the handler', () => {
	beforeEach(() => {
		const t = createTableDef({
			dialect: sqlite,
			name: 'projects',
			fields: {
				id: open('int'),
				name: open('text'),
				status: open({ type: 'text', nullable: true }),
				score: open({ type: 'real', nullable: true }),
				tags: open({ type: 'int', assoc: ['project_tags', 'project_id', 'tag_id'] }),
			},
		})
		handle = createHandler({ sql: createDriver(db), table: t, base: '/api' })
		doc = createOpenApi({ table: t, base: '/api' })
	})

	it('real responses match the response schemas', async () => {
		await call('PUT', '/list', [
			{ id: 1, name: 'a', status: 'open', score: 1.5, tags: [1, 2] },
			{ id: 2, name: 'b' },
		])
		const list = (await call('QUERY', '/list', { order: [{ field: 'id' }], total: true })).body
		expect(valid(doc, 'ListResult', list)).toEqual([])
		expect(list.items[1]).toEqual({ id: 2, name: 'b', status: null, score: null, tags: [] })
		expect(valid(doc, 'Item', (await call('GET', '/item/1')).body)).toEqual([])
		const one = await call('PUT', '/list', [{ id: 1, status: 'x' }])
		expect(one.body.items.map((r: unknown) => valid(doc, 'UpsertResult', r))).toEqual([[]])
		const many = await call('PUT', '/list', [
			{ id: 1, status: 'y' },
			{ id: 3, name: 'c' },
		])
		expect(many.body.items.map((r: unknown) => valid(doc, 'UpsertResult', r))).toEqual([[], []])
		expect(valid(doc, 'ItemUpsert', { id: 1, status: 'z' })).toEqual([])

		const err = await handle(new Request('http://x/api/item/nope'))
		expect(valid(doc, 'Error', await err.json())).toEqual([])
	})

	it('describes partial results, and real ones match', async () => {
		const mixed = await call('POST', '/list?partial=true', [
			{ id: 1, name: 'a', tags: [1] },
			{ id: 1, name: 'again' },
			{ id: 2, name: 5 },
		])
		expect(mixed.status).toBe(200)
		expect(valid(doc, 'PartialItems', mixed.body)).toEqual([])
		expect(mixed.body.items.map((r: any) => r.ok)).toEqual([true, false, false])

		const upserted = await call('PUT', '/list?partial=true', [
			{ id: 1, status: 'x' },
			{ name: 'k' },
		])
		expect(valid(doc, 'PartialUpserts', upserted.body)).toEqual([])
		expect(upserted.body.items.map((r: any) => r.ok)).toEqual([true, false])

		// the ones that are not partial results do not match
		expect(doc.components.schemas.PartialItems.required).toEqual(['items'])
		expect(doc.components.schemas.PartialUpserts.required).toEqual(['items'])
		expect(valid(doc, 'PartialItems', {})).not.toEqual([])
		expect(valid(doc, 'PartialItems', { items: [{ ok: true }] })).not.toEqual([])
		expect(valid(doc, 'PartialItems', { items: [{ ok: false, status: 409 }] })).not.toEqual([])

		const ops = doc.paths['/api/list']
		for (const m of ['post', 'put']) {
			expect(ops[m].parameters.map((p: any) => p.name)).toEqual(['partial'])
		}
		expect(ops.post.responses[200].content['application/json'].schema).toEqual({
			$ref: '#/components/schemas/PartialItems',
		})
		expect(JSON.stringify(ops.put.responses[200])).toContain('PartialUpserts')
	})

	it('describes the cursors of a page, and real ones match', async () => {
		await call(
			'POST',
			'/list',
			[1, 2, 3].map((id) => ({ id, name: `n${id}` })),
		)
		const first = (
			await call('QUERY', '/list', { cursors: true, limit: 2, order: [{ field: 'name' }] })
		).body
		expect(valid(doc, 'ListResult', first)).toEqual([])
		expect(first.next).toEqual({ name: 'n2', id: 2 })
		const second = (
			await call('QUERY', '/list', {
				cursors: true,
				limit: 2,
				order: [{ field: 'name' }],
				after: first.next,
			})
		).body
		expect(valid(doc, 'ListResult', second)).toEqual([])
		expect(second.next).toBeNull()
		expect(valid(doc, 'Query', { cursors: true })).toEqual([])

		expect(valid(doc, 'ListResult', { items: [], next: 5 })).not.toEqual([])
		expect(doc.paths['/api/list'].get.parameters.map((p: any) => p.name)).toContain('cursors')
	})

	it('matches empty bulk results, which are both a list and a partial result', async () => {
		const route = doc.paths['/api/list'].put.responses[200].content['application/json']
		for (const qs of ['', '?partial=true']) {
			const res = await call('PUT', `/list${qs}`, [])
			expect(res.body).toEqual({ items: [] })
			expect(validate(doc, route.schema, res.body)).toEqual([])
		}
		expect(JSON.stringify(route)).toContain('anyOf')
	})

	it('documents the constraint error of a delete, and the real one matches', async () => {
		await call('POST', '/list', [{ id: 1, name: 'a' }])
		db.exec('CREATE TABLE refs (p INTEGER REFERENCES projects(id))')
		db.exec('INSERT INTO refs VALUES (1)')
		const res = await call('DELETE', '/item/1')
		expect(res.status).toBe(422)
		const responses = doc.paths['/api/item/{id}'].delete.responses
		expect(Object.keys(responses)).toContain('422')
		expect(valid(doc, 'Error', res.body)).toEqual([])
	})

	it('requires the listed fields on insert only', async () => {
		const t = createTableDef({
			dialect: sqlite,
			name: 'projects',
			fields: {
				id: open('int'),
				name: open('text'),
				status: open({ type: 'text', nullable: true }),
			},
		})
		const d = createOpenApi({ table: t, base: '/api', required: ['name'] })
		const { ItemInsert, ItemInput, ItemUpsert } = d.components.schemas
		expect(ItemInsert.required).toEqual(['name'])
		expect(ItemInsert.properties).toEqual(ItemInput.properties)
		expect(ItemInput.required).toBeUndefined()
		expect(ItemUpsert.required).toEqual(['id'])
		const body = d.paths['/api/list'].post.requestBody.content['application/json'].schema
		// bulk writes take arrays only
		expect(body).toMatchObject({
			type: 'array',
			items: { $ref: '#/components/schemas/ItemInsert' },
		})
		expect(JSON.stringify(d.paths['/api/item/{id}'].patch.requestBody)).toContain('ItemInput')

		expect(valid(d, 'ItemInsert', { name: 'a' })).toEqual([])
		expect(valid(d, 'ItemInsert', { status: 'x' })).not.toEqual([])
		// what the schema requires is what the database needs: the handler turns the rest down
		handle = createHandler({ sql: createDriver(db), table: t, base: '/api' })
		expect((await call('POST', '/list', [{ status: 'x' }])).status).toBe(422)

		const none = createOpenApi({ table: t, base: '/api' })
		expect(none.components.schemas.ItemInsert.required).toBeUndefined()
		expect(() => createOpenApi({ table: t, required: ['nope' as any] })).toThrow(
			'unknown field: nope',
		)
	})

	it('accepts the bodies that the handler accepts and rejects the ones it rejects', () => {
		const ok = [{ id: 1, name: 'a', tags: [1] }, { status: null }, {}]
		for (const item of ok) expect(valid(doc, 'ItemInput', item)).toEqual([])
		const bad = [{ id: '1' }, { nope: 1 }, { tags: [1, 1] }, { name: 5 }]
		for (const item of bad) expect(valid(doc, 'ItemInput', item)).not.toEqual([])
		expect(valid(doc, 'ItemUpsert', { name: 'x' })).not.toEqual([])
	})

	it('accepts the queries that the handler accepts', async () => {
		await call('POST', '/list', { id: 1, name: 'a', tags: [1] })
		const queries = [
			{},
			{ limit: 5, offset: 0, total: true, order: [{ field: 'name', desc: true }] },
			{ filter: { op: '=', s: 'name', v: 'a' } },
			{
				filter: {
					op: 'and',
					v: [
						{ op: 'null', s: 'status', not: true },
						{ op: 'has', s: 'tags', v: 1 },
					],
				},
			},
			{
				filter: {
					op: 'or',
					v: [
						{ op: 'in', s: 'id', v: [1, 2] },
						{ op: 'hasAny', s: 'tags', v: [3] },
					],
				},
			},
			{ filter: { op: 'like', s: 'name', v: 'a%' } },
			{ order: [{ field: 'name' }], after: { id: 1, name: 'a' }, limit: 2 },
			{ before: { id: 1 } },
		]
		for (const q of queries) {
			expect([JSON.stringify(q), valid(doc, 'Query', q)]).toEqual([JSON.stringify(q), []])
			expect((await call('QUERY', '/list', q)).status).toBe(200)
		}
		const bad = [
			{ ids: true },
			{ limit: -1 },
			{ limit: 1_000_000 },
			{ filter: { op: '=', s: 'nope', v: 1 } },
			{ filter: { op: 'has', s: 'name', v: 1 } },
			{ filter: { op: 'drop', s: 'id', v: 1 } },
			{ order: [{ field: 'tags' }] },
			{ after: { nope: 1 } },
			{ after: {} },
			{ before: 5 },
		]
		for (const q of bad)
			expect([JSON.stringify(q), valid(doc, 'Query', q)]).not.toEqual([JSON.stringify(q), []])
	})
})

describe('association resource', () => {
	const assoc: [string, string, string] = ['project_tags', 'project_id', 'tag_id']
	const table = createTableDef({
		dialect: sqlite,
		name: 'projects',
		fields: {
			id: open('int'),
			tags: open({ type: 'int', assoc, resource: 'tags' }),
			labels: open({ type: 'text', assoc }),
			owner_id: open({ type: 'int', nullable: true, resource: 'users' }),
		},
	})

	it('is in the document of an association that names one', () => {
		const { schemas } = createOpenApi({ table }).components
		expect(schemas.Item.properties.tags['x-resource']).toBe('tags')
		expect(schemas.ItemInput.properties.tags['x-resource']).toBe('tags')
		expect(schemas.Item.properties.labels).not.toHaveProperty('x-resource')
	})

	it('is in the document of a column of related ids that names one', () => {
		const { schemas } = createOpenApi({ table }).components
		expect(schemas.Item.properties.owner_id).toEqual({
			type: ['integer', 'null'],
			'x-resource': 'users',
		})
		expect(schemas.Item.properties.id).not.toHaveProperty('x-resource')
	})

	it('lets an annotation win', () => {
		const { schemas } = createOpenApi({
			table,
			fields: { tags: { 'x-resource': 'labels' } },
		}).components
		expect(schemas.Item.properties.tags['x-resource']).toBe('labels')
	})
})

describe('json fields', () => {
	const table = createTableDef({
		dialect: sqlite,
		name: 'docs',
		fields: {
			id: 'int',
			meta: { type: 'json', nullable: true, filter: true },
			info: { type: 'json', merge: true },
			prefs: { type: 'json', nullable: true, merge: true },
		},
	})

	it('describes the value as any JSON, and says which fields merge', () => {
		const { schemas } = createOpenApi({ table }).components
		expect(schemas.Item.properties.meta).toEqual({})
		expect(schemas.Item.properties.info).toEqual({
			not: { type: 'null' },
			description: 'Merged into the stored value (RFC 7396)',
		})
		expect(schemas.ItemInput.properties.prefs.description).toContain('RFC 7396')
	})

	it('lets the annotations narrow it', () => {
		const { schemas } = createOpenApi({
			table,
			fields: { info: { type: 'object', title: 'Info' } },
		}).components
		expect(schemas.Item.properties.info).toMatchObject({ type: 'object', title: 'Info' })
	})
})
