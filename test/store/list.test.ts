import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

import { createDriver } from '#/node/index.js'
import * as sqlite from '#/sqlite/index.js'
import { createTableDef } from '#/table/index.js'
import { createHandler } from '../handler.js'
import { open } from '../fields.js'
import { createDb } from '../fixtures.js'

let db: DatabaseSync
let handle: ReturnType<typeof createHandler>
let unexpected: unknown[]

type Res = Omit<Response, 'json'> & { json(): Promise<any> }

const json = (method: string, path: string, body?: unknown) =>
	handle(
		new Request(`http://x${path}`, {
			method,
			headers: { 'content-type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	) as Promise<Res>

const get = (path: string) => handle(new Request(`http://x${path}`)) as Promise<Res>

beforeEach(() => {
	unexpected = []
	db = createDb('INSERT INTO tags VALUES (1), (2), (3);')
	handle = createHandler({
		sql: createDriver(db),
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
		onError: (e) => unexpected.push(e),
	})
})

const seed = () =>
	json('PUT', '/list', [
		{ id: 1, name: 'alpha', status: 'open', tags: [1, 2] },
		{ id: 2, name: 'beta', status: 'closed', tags: [2] },
		{ id: 3, name: 'gamma', status: 'open' },
	])

describe('list', () => {
	beforeEach(async () => {
		await seed()
	})

	const names = async (res: Res) => (await res.json()).items.map((i: any) => i.name)

	it('GET encodes limit, offset, order and field=value', async () => {
		expect(await names(await get('/list?order=-id'))).toEqual(['gamma', 'beta', 'alpha'])
		expect(await names(await get('/list?order=name&limit=1&offset=1'))).toEqual(['beta'])
		expect(await names(await get('/list?status=open&order=id'))).toEqual(['alpha', 'gamma'])
		expect(await names(await get('/list?status=open&name=gamma'))).toEqual(['gamma'])
	})

	it('GET filters association fields with has', async () => {
		expect(await names(await get('/list?tags=2&order=id'))).toEqual(['alpha', 'beta'])
	})

	it('GET returns a total only when asked, and ignores paging for it', async () => {
		expect(await (await get('/list?limit=1')).json()).not.toHaveProperty('total')
		const res = await (await get('/list?status=open&limit=1&total=true')).json()
		expect(res.items).toHaveLength(1)
		expect(res.total).toBe(2)
	})

	it('GET rejects bad parameters', async () => {
		for (const q of [
			'limit=-1',
			'limit=x',
			'offset=1.5',
			'total=maybe',
			'nope=1',
			'id=abc',
			'order=nope',
		]) {
			const res = await get(`/list?${q}`)
			expect([q, res.status]).toEqual([q, 400])
		}
	})

	it('QUERY takes a structured query', async () => {
		const res = await json('QUERY', '/list', {
			filter: {
				op: 'or',
				v: [
					{ op: 'hasAll', s: 'tags', v: [1, 2] },
					{ op: 'like', s: 'name', v: 'g%' },
				],
			},
			order: [{ field: 'id', desc: true }],
			total: true,
		})
		expect(await res.json()).toMatchObject({
			items: [{ name: 'gamma' }, { name: 'alpha' }],
			total: 2,
		})
	})

	it('QUERY rejects incomplete cursors, bad filters and bodies that are not objects', async () => {
		for (const body of [
			{ before: 5 },
			{ after: [] },
			{ filter: { op: 'drop', s: 'id', v: 1 } },
			{ filter: { op: '=', s: 'nope', v: 1 } },
			[],
			'x',
		]) {
			expect([JSON.stringify(body), (await json('QUERY', '/list', body)).status]).toEqual([
				JSON.stringify(body),
				400,
			])
		}
	})
})

describe('search parameters and cursors', () => {
	beforeEach(async () => {
		await seed()
	})

	const names = async (res: Res) => (await res.json()).items.map((i: any) => i.name)

	it('GET reads a repeated value as a list', async () => {
		expect(await names(await get('/list?id=1&id=3&order=id'))).toEqual(['alpha', 'gamma'])
		expect(await names(await get('/list?tags=1&tags=2&order=id'))).toEqual(['alpha', 'beta'])
	})

	it('GET reads operators, negation and null checks', async () => {
		expect(await names(await get('/list?id=gt:1&order=id'))).toEqual(['beta', 'gamma'])
		expect(await names(await get('/list?name=li:%25a&order=id'))).toEqual([
			'alpha',
			'beta',
			'gamma',
		])
		expect(await names(await get('/list?name=!li:al%25&order=id'))).toEqual(['beta', 'gamma'])
		expect(await names(await get('/list?status=!eq:open&order=id'))).toEqual(['beta'])
		await json('PATCH', '/item/2', { status: null })
		expect(await names(await get('/list?status=is:null'))).toEqual(['beta'])
		expect(await names(await get('/list?tags=all:1&tags=all:2'))).toEqual(['alpha'])
	})

	it('GET takes a filter as JSON for what parameters cannot say', async () => {
		const or = {
			op: 'or',
			v: [
				{ op: '=', s: 'id', v: 1 },
				{ op: '=', s: 'id', v: 3 },
			],
		}
		const q = new URLSearchParams({ filter: JSON.stringify(or), order: 'id' })
		expect(await names(await get(`/list?${q}`))).toEqual(['alpha', 'gamma'])
	})

	it('pages with after and before on GET and QUERY', async () => {
		const q = (extra: object) => new URLSearchParams({ order: '-name', limit: '1', ...extra })
		const first = await (await get(`/list?${q({})}`)).json()
		expect(first.items.map((i: any) => i.name)).toEqual(['gamma'])
		const cursor = JSON.stringify({ id: first.items[0].id, name: first.items[0].name })

		expect(await names(await get(`/list?${q({ after: cursor })}`))).toEqual(['beta'])
		expect(await names(await get(`/list?${q({ before: cursor })}`))).toEqual([])
		const res = await json('QUERY', '/list', {
			order: [{ field: 'name', desc: true }],
			limit: 5,
			before: { id: 1, name: 'alpha' },
			total: true,
		})
		expect(await names(res)).toEqual(['gamma', 'beta'])
		expect((await get(`/list?${q({ after: cursor, offset: '1' })}`)).status).toBe(400)
		expect((await get('/list?after=5')).status).toBe(400)
		expect((await get(`/list?${q({ after: '{"nope":1}' })}`)).status).toBe(400)
	})
})

describe('page cursors', () => {
	// ids 1..7 are a..g; the status is null for b and e
	const STATUS = ['x', null, 'y', 'x', null, 'y', 'x']
	beforeEach(async () => {
		await json(
			'POST',
			'/list',
			'abcdefg'.split('').map((name, i) => ({ id: i + 1, name, status: STATUS[i] })),
		)
	})

	type Page = { items: { id: number; name: string }[]; next?: any; prev?: any; total?: number }
	const query = async (q: object): Promise<Page> =>
		(await json('QUERY', '/list', { cursors: true, ...q })).json()
	const letters = (p: Page) => p.items.map((i) => i.name).join('')

	/** Follow `next` (or `prev`) from a page until there is none */
	async function walk(q: object, dir: 'next' | 'prev' = 'next', first?: Page) {
		const out: string[] = []
		let page = first ?? (await query(q))
		for (let i = 0; i < 20; i++) {
			out.push(letters(page))
			const cursor = page[dir]
			if (!cursor) return out
			page = await query({ ...q, [dir === 'next' ? 'after' : 'before']: cursor })
		}
		throw new Error('did not end')
	}

	it('walks forward and backward through the pages, and ends on null', async () => {
		const q = { order: [{ field: 'name' }], limit: 3 }
		const first = await query(q)
		expect(letters(first)).toBe('abc')
		expect(first.prev).toBeNull()
		expect(first.next).toEqual({ name: 'c', id: 3 })
		expect(await walk(q)).toEqual(['abc', 'def', 'g'])

		// from the last page, back to the start; the pages are the same as in the other direction
		const last = await query({ ...q, after: { name: 'f', id: 6 } })
		expect(last.next).toBeNull()
		expect(last.prev).toEqual({ name: 'g', id: 7 })
		expect(await walk(q, 'prev', last)).toEqual(['g', 'def', 'abc'])
	})

	it('reaches the same page from either side', async () => {
		const q = { order: [{ field: 'name' }], limit: 3 }
		const middle = await query({ ...q, after: { name: 'c', id: 3 } })
		expect(letters(middle)).toBe('def')
		const back = await query({ ...q, before: middle.prev })
		expect(letters(back)).toBe('abc')
		expect(back.prev).toBeNull()
		// `next` of a page reached with `before` continues where the page that was left starts
		expect(letters(await query({ ...q, after: back.next }))).toBe('def')
	})

	it('has no next page when the last one is full, or when everything fits', async () => {
		await json('DELETE', '/item/7')
		const exact = await query({ order: [{ field: 'name' }], limit: 3, after: { name: 'c', id: 3 } })
		expect(letters(exact)).toBe('def')
		expect(exact.next).toBeNull()
		const all = await query({ order: [{ field: 'name' }], limit: 100 })
		expect(letters(all)).toBe('abcdef')
		expect([all.next, all.prev]).toEqual([null, null])
	})

	it('follows descending and mixed orders, with a nullable field', async () => {
		const orders = [
			[{ field: 'name', desc: true }],
			[{ field: 'status' }, { field: 'name', desc: true }],
			[{ field: 'status', desc: true }, { field: 'name' }],
		]
		for (const order of orders) {
			const whole = letters(await query({ order, limit: 100 }))
			expect(whole).toHaveLength(7)
			const forward = await walk({ order, limit: 2 })
			expect(forward.join('')).toBe(whole)
			const lastPage = await query({ order, limit: 2, ...afterAll(forward, order) })
			const backward = await walk({ order, limit: 2 }, 'prev', lastPage)
			expect(backward.reverse().join('')).toBe(whole)
		}
	})

	/** The `after` cursor of the item before the last page */
	function afterAll(pages: string[], order: any[]) {
		const rest = pages.slice(0, -1).join('')
		const last = rest.at(-1)!
		const i = 'abcdefg'.indexOf(last)
		const cursor: any = { id: i + 1 }
		for (const t of order) cursor[t.field] = t.field === 'name' ? last : STATUS[i]
		return { after: cursor }
	}

	it('only counts what matches the filter', async () => {
		const q = { filter: { op: '=', s: 'status', v: 'x' }, order: [{ field: 'name' }], limit: 2 }
		expect(await walk(q)).toEqual(['ad', 'g'])
		const none = await query({ filter: { op: '=', s: 'status', v: 'nope' } })
		expect(none).toEqual({ items: [], next: null, prev: null })
	})

	it('works with offset and total, and without a cursor to start from', async () => {
		const q = { order: [{ field: 'name' }], limit: 2, offset: 1, total: true }
		const page = await query(q)
		expect(letters(page)).toBe('bc')
		expect(page.total).toBe(7)
		// the page has an item before it
		expect(page.prev).toEqual({ name: 'b', id: 2 })
		expect(letters(await query({ order: q.order, limit: 1, before: page.prev }))).toBe('a')
		expect(page.next).toEqual({ name: 'c', id: 3 })
		expect(letters(await query({ order: q.order, limit: 2, after: page.next }))).toBe('de')
	})

	it('has no prev on the first page of an offset query, or past the end', async () => {
		const order = [{ field: 'name' }]
		expect((await query({ order, limit: 2, offset: 0 })).prev).toBeNull()
		expect((await query({ order, limit: 2, offset: 100 })).prev).toBeNull()
	})

	it('takes a null cursor in QUERY as none', async () => {
		const order = [{ field: 'name' }]
		const first = await query({ order, limit: 2 })
		expect(await query({ order, limit: 2, after: null })).toEqual(first)
		expect(await query({ order, limit: 2, before: null })).toEqual(first)
		// the `next` of the last page can be sent back as it is
		const last = await query({ order, limit: 100 })
		expect(last.next).toBeNull()
		expect(await query({ order, limit: 100, after: last.next })).toEqual(last)
	})

	it('takes a null cursor in GET as none', async () => {
		const list = async (params: string): Promise<Page> =>
			(await get(`/list?cursors=true&limit=2&order=name&${params}`)).json()
		const first = await list('')
		expect(await list('after=null')).toEqual(first)
		expect(await list('before=null')).toEqual(first)
		expect(await list('after=null&before=null')).toEqual(first)
		// a `before` is not lost behind a null `after`
		const page = await list(`after=${JSON.stringify(first.next)}`)
		const back = await list(`after=null&before=${JSON.stringify(page.prev)}`)
		expect(letters(back)).toBe(letters(first))
	})

	it('keeps working when the item of a cursor is gone', async () => {
		const page = await query({ order: [{ field: 'name' }], limit: 3 })
		await json('DELETE', '/item/3')
		expect(letters(await query({ order: [{ field: 'name' }], limit: 3, after: page.next }))).toBe(
			'def',
		)
	})

	it('returns null prev/next when cursor is beyond the first or last item', async () => {
		const order = [{ field: 'id' }]
		const afterBeforeStart = await query({ order, limit: 2, after: { id: 0 } })
		expect(letters(afterBeforeStart)).toBe('ab')
		expect(afterBeforeStart.prev).toBeNull()
		expect(afterBeforeStart.next).toEqual({ id: 2 })

		const beforeAfterEnd = await query({ order, limit: 2, before: { id: 99 } })
		expect(letters(beforeAfterEnd)).toBe('fg')
		expect(beforeAfterEnd.prev).toEqual({ id: 6 })
		expect(beforeAfterEnd.next).toBeNull()

		await json('DELETE', '/item/1')
		const afterDeletedFirst = await query({ order, limit: 2, after: { id: 1 } })
		expect(letters(afterDeletedFirst)).toBe('bc')
		expect(afterDeletedFirst.prev).toBeNull()
	})

	it('is only there when asked for, in QUERY and in GET', async () => {
		const plain = await (await json('QUERY', '/list', { limit: 2 })).json()
		expect(Object.keys(plain)).toEqual(['items'])
		const viaGet = await (await get('/list?cursors=true&limit=2&order=name')).json()
		expect(viaGet.next).toEqual({ name: 'b', id: 2 })
		expect(viaGet.prev).toBeNull()
		expect((await get('/list?cursors=maybe')).status).toBe(400)
		expect(Object.keys(await (await get('/list?cursors=false')).json())).toEqual(['items'])
	})
})

describe('defaultLimit', () => {
	const make = (defaultLimit?: number) => {
		const table = createTableDef({
			dialect: sqlite,
			name: 'projects',
			fields: { id: 'int', name: 'text' },
			limits: { maxLimit: 10, defaultLimit },
		})
		const db = new DatabaseSync(':memory:')
		db.exec('CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT)')
		for (let i = 1; i <= 20; i++) db.exec(`INSERT INTO projects VALUES (${i}, 'p${i}')`)
		return createHandler({ sql: createDriver(db), table })
	}
	const count = async (h: ReturnType<typeof make>, req: Request) =>
		((await (await h(req)).json()) as any).items.length

	it('pages a request without a limit, for GET and QUERY', async () => {
		const h = make(3)
		expect(await count(h, new Request('http://x/list'))).toBe(3)
		expect(
			await count(
				h,
				new Request('http://x/list', {
					method: 'QUERY',
					headers: { 'content-type': 'application/json' },
					body: '{}',
				}),
			),
		).toBe(3)
	})

	it('lets a request choose its own limit, and a total ignores the page', async () => {
		const h = make(3)
		expect(await count(h, new Request('http://x/list?limit=5'))).toBe(5)
		const res = (await (await h(new Request('http://x/list?total=true'))).json()) as any
		expect([res.items.length, res.total]).toEqual([3, 20])
	})

	it('defaults to 100, at most the maxLimit of the table', async () => {
		expect(await count(make(), new Request('http://x/list'))).toBe(10)
	})

	it('rejects a size that the table would not accept', () => {
		expect(() => make(0)).toThrow(RangeError)
		expect(() => make(11)).toThrow(RangeError)
		expect(() => make(1.5)).toThrow(RangeError)
	})
})
