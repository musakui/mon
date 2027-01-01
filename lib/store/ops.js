import { InputError } from '../table/error.js'
import { createRepo } from './repo.js'
import { describeError, ItemError } from './error.js'

/** @import {Driver} from '../sql/types' */
/**
 * @import {
 *   Fields,
 *   ItemOf,
 *   QueryExtra
 * } from '../table/types'
 */
/** @import {Rec} from '../util/types' */
/**
 * @import {
 *   Ops,
 *   OpsOpts,
 *   Repo,
 *   SearchQuery,
 *   WriteOpts
 * } from './types'
 */

/**
 * @template {Fields} F
 * @param {OpsOpts<F>} opts
 * @returns {Ops<F>}
 */
export function createOps(opts) {
	const { sql: driver, table } = opts
	const repo = createRepo({ sql: driver, table })
	const { pk } = table
	const { maxBulk } = table.limits
	const hasAssocs = Object.keys(table.assocs).length > 0

	/** @param {unknown} v */
	const asItem = (v) => /** @type {Partial<ItemOf<F>>} */ (v)

	/**
	 * Run `fn` in a savepoint; 4xx errors settle as `{ ok: false }`, 5xx rethrow to roll back the
	 * request
	 *
	 * @template T
	 * @param {Driver} tx
	 * @param {(sp: Driver) => Promise<T>} fn
	 * @returns {Promise<{ ok: true; value: T } | { ok: false; status: number; error: string }>}
	 */
	const settle = async (tx, fn) => {
		try {
			return { ok: true, value: await tx.savepoint(fn) }
		} catch (err) {
			const { status, body } = describeError(err, { dialect: table.dialect })
			if (status >= 500) throw err
			return { ok: false, status, error: String(body.error) }
		}
	}

	/**
	 * Apply `fn` to each item sequentially in one transaction
	 *
	 * @template T
	 * @param {Rec[]} body
	 * @param {(r: Repo<ItemOf<F>>, item: Rec) => Promise<T>} fn
	 * @param {boolean} [partial] Settle items one by one (see {@link settle})
	 */
	const writeEach = async (body, fn, partial) => {
		if (body.length > maxBulk) throw new InputError(`at most ${maxBulk} items per request`)
		if (!body.length) return []
		/** @param {Driver} tx */
		const run = async (tx) => {
			const r = repo.with(tx)
			const out = []
			for (let i = 0; i < body.length; i++) {
				const item = body[i]
				try {
					out.push(partial ? await settle(tx, (sp) => fn(repo.with(sp), item)) : await fn(r, item))
				} catch (e) {
					throw new ItemError(i, e)
				}
			}
			return out
		}
		return driver.isTransaction ? driver.savepoint(run) : driver.transaction(run)
	}

	/** @param {string} s */
	const parseId = (s) => table.parse(pk, s)

	return {
		/** @param {Driver} tx */
		with: (tx) => createOps({ sql: tx, table }),

		/** @param {string} id */
		get: async (id) => repo.get(parseId(id)),

		/** @param {string} id */
		delete: async (id) =>
			!hasAssocs || driver.isTransaction
				? repo.delete(parseId(id))
				: driver.transaction((tx) => repo.with(tx).delete(parseId(id))),

		/**
		 * @param {Rec[]} body
		 * @param {WriteOpts} [o]
		 */
		insert: async (body, o) => {
			if (body.length === 1 && !hasAssocs && !o?.partial && !driver.isTransaction) {
				try {
					return { items: /** @type {any} */ ([await repo.insert(asItem(body[0]))]) }
				} catch (e) {
					throw new ItemError(0, e)
				}
			}
			return {
				items: /** @type {any} */ (
					await writeEach(body, (r, i) => r.insert(asItem(i)), o?.partial)
				),
			}
		},

		/**
		 * @param {Rec[]} body
		 * @param {WriteOpts} [o]
		 */
		upsert: async (body, o) => ({
			items: /** @type {any} */ (await writeEach(body, (r, i) => r.upsert(asItem(i)), o?.partial)),
		}),

		/**
		 * @param {string} id
		 * @param {Rec} body
		 */
		update: async (id, body) =>
			!hasAssocs || driver.isTransaction
				? repo.update(parseId(id), asItem(body))
				: driver.transaction((tx) => repo.with(tx).update(parseId(id), asItem(body))),

		/**
		 * @param {SearchQuery} [query]
		 * @param {QueryExtra} [extra]
		 */
		list: async (query, extra) =>
			repo.page({ ...query, limit: query?.limit ?? table.limits.defaultLimit }, extra),
	}
}
