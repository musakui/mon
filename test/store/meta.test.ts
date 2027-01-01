import { describe, it, expect } from 'vitest'

import { raw } from '#/core/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createMeta } from '#/store/index.js'
import { createTableDef } from '#/table/index.js'
import { open } from '../fields.js'

const projects = createTableDef({
	dialect: sqlite,
	name: 'projects',
	fields: {
		id: open('int'),
		name: open('text'),
		status: { type: 'text', nullable: true, filter: ['='] },
		info: { type: 'json', merge: true },
		shout: { type: 'text', expr: raw('upper(name)') },
		owner_id: { type: 'int', nullable: true, resource: 'users' },
		tags: {
			type: 'int',
			assoc: ['project_tags', 'project_id', 'tag_id'],
			filter: true,
			resource: 'tags',
		},
	},
	limits: { defaultLimit: 25, maxBulk: 50 },
})

describe('createMeta', () => {
	it('describes table capabilities, limits, relations and UI annotations as plain JSON', () => {
		const meta = createMeta({
			table: projects,
			base: '/api/projects/',
			title: 'Projects',
			label: 'name',
			required: ['name'],
			fields: {
				name: { title: 'Name', placeholder: 'Project name' },
				status: { widget: 'select', options: ['open', 'closed'] },
			},
			extra: { icon: 'folder', name: 'ignored' },
		})

		expect(JSON.parse(JSON.stringify(meta))).toEqual(meta)
		expect(meta.name).toBe('projects')
		expect(meta.base).toBe('/api/projects')
		expect(meta.title).toBe('Projects')
		expect(meta.pk).toBe('id')
		expect(meta.label).toBe('name')
		expect(meta.icon).toBe('folder')
		expect(meta.actions).toEqual(['list', 'get', 'insert', 'upsert', 'update', 'delete'])
		expect(meta.limits).toMatchObject({ defaultLimit: 25, maxBulk: 50 })

		expect(meta.fields.name).toMatchObject({
			kind: 'column',
			type: 'text',
			sortable: true,
			required: true,
			title: 'Name',
			placeholder: 'Project name',
		})
		expect(meta.fields.status).toMatchObject({
			nullable: true,
			filter: ['='],
			widget: 'select',
			options: ['open', 'closed'],
		})
		expect(meta.fields.info).toMatchObject({ type: 'json', merge: true })
		expect(meta.fields.shout).toMatchObject({ kind: 'computed', readonly: true })
		expect(meta.fields.owner_id).toMatchObject({ kind: 'column', resource: 'users' })
		expect(meta.fields.tags).toMatchObject({
			kind: 'assoc',
			type: 'int',
			filter: ['has', 'hasAny', 'hasAll'],
			resource: 'tags',
		})
		// no DB internals leak
		expect(meta.fields.tags).not.toHaveProperty('def')
		expect(meta.fields.shout).not.toHaveProperty('expr')
		expect(meta.fields.name).not.toHaveProperty('column')
	})

	it('never lets field annotations override table truth and returns defensive copies', () => {
		const meta = createMeta({
			table: projects,
			fields: {
				shout: { readonly: false, kind: 'column', type: 'int', filter: ['='], title: 'Shout' },
			},
		})
		expect(meta.fields.shout).toMatchObject({
			kind: 'computed',
			type: 'text',
			readonly: true,
			filter: [],
			title: 'Shout',
		})
		meta.fields.name.filter.push('like')
		meta.limits.maxBulk = 1
		expect(projects.limits.maxBulk).toBe(50)
	})

	it('omits upsert for read-only primary keys and supports narrowing actions per role', () => {
		const ro = createTableDef({
			dialect: sqlite,
			name: 'items',
			fields: { id: { type: 'int', readonly: true }, name: 'text' },
		})
		expect(createMeta({ table: ro }).actions).toEqual(['list', 'get', 'insert', 'update', 'delete'])
		expect(() => createMeta({ table: ro, actions: ['list', 'upsert'] })).toThrow(/read-only id/)

		const viewer = createMeta({ table: projects, actions: ['list', 'get', 'list'] })
		expect(viewer.actions).toEqual(['list', 'get'])
	})

	it('composes cleanly into a multi-table catalog', () => {
		const tags = createTableDef({
			dialect: sqlite,
			name: 'tags',
			fields: { id: open('int'), name: open('text') },
		})
		const catalog = {
			projects: createMeta({ table: projects, base: '/api/projects', label: 'name' }),
			tags: createMeta({ table: tags, base: '/api/tags', label: 'name' }),
		}
		const target = catalog.projects.fields.tags.resource!
		expect(catalog[target as keyof typeof catalog]).toMatchObject({
			base: '/api/tags',
			pk: 'id',
			label: 'name',
		})
	})

	it('validates label, fields, required and actions', () => {
		expect(() => createMeta({ table: projects, label: 'nope' as any })).toThrow(/unknown field/)
		expect(() => createMeta({ table: projects, label: 'tags' })).toThrow(/association/)
		expect(() => createMeta({ table: projects, fields: { nope: {} } as any })).toThrow(
			/unknown field/,
		)
		expect(() => createMeta({ table: projects, required: ['nope' as any] })).toThrow(
			/unknown field/,
		)
		expect(() => createMeta({ table: projects, required: ['shout'] })).toThrow(/read-only/)
		expect(() => createMeta({ table: projects, actions: ['nope' as any] })).toThrow(
			/unknown action/,
		)
	})
})
