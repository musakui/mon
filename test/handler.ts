import { InputError } from '#/table/index.js'
import type { Fields } from '#/table/types.d.ts'
import {
	createOps,
	describeError,
	describeIssues,
	ManySchema,
	QuerySchema,
	queryFromParams,
	RecSchema,
} from '#/store/index.js'
import type { OpsOpts, StandardSchema } from '#/store/types.d.ts'

/**
 * A reference adapter from `createOps` and the helpers to a Fetch handler. The library does not
 * ship one (each framework has its own routing and body parsing); the tests use it to drive the
 * protocol.
 *
 * | Method | Path        | Operation                                                                        |
 * | ------ | ----------- | -------------------------------------------------------------------------------- |
 * | GET    | `/list`     | Query as URL parameters (see `queryFromParams`)                                  |
 * | QUERY  | `/list`     | Query as JSON: `{ filter, order, limit, offset, after, before, total, cursors }` |
 * | POST   | `/list`     | Insert an array of items                                                         |
 * | PUT    | `/list`     | Upsert an array of items                                                         |
 * | GET    | `/item/:id` | Retrieve                                                                         |
 * | PATCH  | `/item/:id` | Partial update                                                                   |
 * | DELETE | `/item/:id` | Delete                                                                           |
 *
 * The bulk writes (`POST` and `PUT` on `/list`) take arrays only and are all-or-nothing by default
 * (`{ items }`, or `{ error, index }` of the first failure). `?partial=true` settles each item on
 * its own instead (`{ items: [{ ok, value } | { ok: false, status, error }] }`, status 200).
 */
export type HandlerOpts<F extends Fields = Fields> = OpsOpts<F> & {
	/** Path prefix the handler is mounted at, e.g. `/api/projects` (default: none) */
	base?: string

	/** Called with unexpected (non-client, non-constraint) errors before a 500 is returned */
	onError?: (err: unknown, req: Request) => void
}

const fail = (status: number, error: string, headers?: ResponseInit['headers']) =>
	Response.json({ error }, { status, headers })

/** The JSON body, checked by the schema of the route (the ones that the library exports) */
async function readBody<T>(req: Request, schema: StandardSchema<T>) {
	let body: unknown
	try {
		body = await req.json()
	} catch {
		throw new InputError('invalid JSON body')
	}
	const res = schema['~standard'].validate(body)
	if ('issues' in res) throw new InputError(describeIssues(res.issues))
	return res.value
}

export function createHandler<F extends Fields>(opts: HandlerOpts<F>) {
	const { table, onError } = opts
	const base = (opts.base ?? '').replace(/\/+$/, '')
	const ops = createOps(opts)
	const upsertable = !table.fields[table.pk].readonly

	async function collection(req: Request, url: URL) {
		const partial = url.searchParams.get('partial') === 'true'
		switch (req.method) {
			case 'GET':
				return Response.json(await ops.list(queryFromParams(table, url.searchParams)))
			case 'QUERY':
				return Response.json(await ops.list(await readBody(req, QuerySchema)))
			case 'POST': {
				const body = await readBody(req, ManySchema)
				// per-item results are not "created"
				return Response.json(await ops.insert(body, { partial }), {
					status: partial ? 200 : 201,
				})
			}
			case 'PUT':
				if (upsertable) {
					return Response.json(await ops.upsert(await readBody(req, ManySchema), { partial }))
				}
		}
		return fail(405, 'method not allowed', {
			allow: upsertable ? 'GET, QUERY, POST, PUT' : 'GET, QUERY, POST',
		})
	}

	async function item(req: Request, rawId: string) {
		let id
		try {
			id = decodeURIComponent(rawId)
		} catch {
			throw new InputError('invalid id')
		}

		switch (req.method) {
			case 'GET': {
				const found = await ops.get(id)
				return found ? Response.json(found) : fail(404, 'not found')
			}
			case 'PATCH': {
				const updated = await ops.update(id, await readBody(req, RecSchema))
				return updated ? Response.json(updated) : fail(404, 'not found')
			}
			case 'DELETE':
				return (await ops.delete(id)) ? new Response(null, { status: 204 }) : fail(404, 'not found')
		}
		return fail(405, 'method not allowed', { allow: 'GET, PATCH, DELETE' })
	}

	return async (req: Request) => {
		try {
			const url = new URL(req.url)
			const path = url.pathname
			if (base && path !== base && !path.startsWith(`${base}/`)) return fail(404, 'not found')
			const rest = path.slice(base.length)

			if (rest === '/list') return await collection(req, url)
			const m = /^\/item\/([^/]+)$/.exec(rest)
			if (m) return await item(req, m[1]!)
			return fail(404, 'not found')
		} catch (err) {
			const { body, status } = describeError(err, {
				dialect: table.dialect,
				onError: (e) => onError?.(e, req),
			})
			return Response.json(body, { status })
		}
	}
}
