import { ident, mergeConditions, tag as sql } from '../core/index.js'
import { deleteFrom, insertInto, updateSet } from '../sql/statement.js'
import { InputError } from '../table/error.js'

/** @import {Driver} from '../sql/types' */
/**
 * @import {
 *   Fields,
 *   ItemOf,
 *   QueryExtra,
 *   QueryOpts
 * } from '../table/types'
 */
/**
 * @import {
 *   IdType,
 *   Rec
 * } from '../util/types'
 */
/**
 * @import {
 *   Repo,
 *   RepoOpts,
 *   SearchQuery,
 *   UpsertOutcome
 * } from './types'
 */

/**
 * @template {Fields} F
 * @param {RepoOpts<F>} opts
 */
export function createRepo(opts) {
	const { sql: driver, table } = opts
	const { assoc, distinctFrom } = table.dialect
	const pkCol = table.pkColumn
	const hasMerge = Object.values(table.fields).some((f) => f.merge)

	/** @param {IdType} key */
	const byPk = (key) => sql`${ident(table.name, pkCol)} = ${key}`

	/** @param {string} what */
	const needTransaction = (what) => {
		if (!driver.isTransaction) {
			throw new Error(`${what} executes several statements and requires a transaction`)
		}
	}

	/**
	 * Replace association sets; returns the number of association rows added or removed
	 *
	 * @param {Rec<IdType[]>} sets
	 * @param {IdType} id
	 */
	const writeAssoc = async (sets, id) => {
		let changes = 0
		for (const [k, ids] of Object.entries(sets)) {
			const def = table.assocs[k]
			if (!ids.length) {
				// nothing to add: clearing is the whole replacement
				changes += Number((await driver.run(assoc.clear(def, id))).changes)
				continue
			}
			for (const s of assoc.replace(def, id, ids)) {
				changes += Number((await driver.run(s)).changes)
			}
		}
		return changes
	}

	/** @param {IdType} id */
	const get = async (id) => {
		const row = await driver.get(table.get(id))
		return row ? table.read(row) : null
	}

	/**
	 * @param {QueryOpts} [query]
	 * @param {QueryExtra} [extra]
	 */
	const list = async (query, extra) => {
		const out = table.query(query, extra)
		const items = (await driver.all(out.list)).map(table.read)
		return out.reverse ? items.toReversed() : items
	}

	/**
	 * @param {QueryOpts} [query]
	 * @param {QueryExtra} [extra]
	 */
	const count = async (query, extra) => {
		const out = table.query({ filter: query?.filter }, extra)
		return Number((await driver.get(out.count))?.count ?? 0)
	}

	/**
	 * @param {Repo<ItemOf<F>>} r
	 * @param {QueryOpts} query The query of the page
	 * @param {Rec[]} items The page, in the order of the query
	 * @param {QueryExtra} [extra]
	 */
	const neighbours = async (r, query, items, extra) => {
		const { after, before, offset, ...rest } = query
		const first = items.length ? table.cursorOf(items[0], query.order) : null
		const last = items.length ? table.cursorOf(items[items.length - 1], query.order) : null
		const scope = extra ? { where: extra.where, from: extra.from } : undefined

		/** @param {QueryOpts} q */
		const exists = async (q) =>
			(await r.list({ ...rest, ...q, limit: 1, ids: true }, scope)).length > 0
		const hasPrev = async () => !!first && (await exists({ before: first }))
		const hasNext = async () => !!last && (await exists({ after: last }))

		if (before) {
			return {
				next: (await hasNext()) ? last : null,
				prev: (await hasPrev()) ? first : null,
			}
		}

		return {
			next: (await hasNext()) ? last : null,
			prev: (after || offset) && (await hasPrev()) ? first : null,
		}
	}

	/**
	 * @param {SearchQuery} [query]
	 * @param {QueryExtra} [extra]
	 */
	const page = async (query, extra) => {
		const { total, cursors, ...q } = query ?? {}
		if (!total && !cursors) return { items: await list(q, extra) }
		/** @param {Driver} tx */
		const run = async (tx) => {
			const r = tx === driver ? repo : createRepo({ sql: tx, table })
			const items = await r.list(q, extra)
			return {
				items,
				...(total && { total: await r.count(q, extra) }),
				...(cursors && (await neighbours(r, q, items, extra))),
			}
		}
		return driver.isTransaction ? run(driver) : driver.transaction(run, { readOnly: true })
	}

	/** @type {Repo<ItemOf<F>>} */
	const repo = {
		with: (tx) => createRepo({ sql: tx, table }),
		get,
		list,
		count,
		page,
		async insert(item) {
			const { values, assocs } = table.write(item)
			if (Object.keys(assocs).length) needTransaction('insert with associations')

			// a bad key must fail before the row is written
			if (values[pkCol] !== undefined) {
				table.id(values[pkCol])
			} else if (table.fields[table.pk].type === 'text') {
				throw new InputError(`insert requires ${table.pk}`)
			}

			const row = await driver.get(sql`${insertInto(table.name, values)} RETURNING ${ident(pkCol)}`)
			const id = table.id(row?.[pkCol])

			await writeAssoc(assocs, id)
			const ret = await get(id)
			if (!ret) throw new Error('inserted row could not be read back')
			return ret
		},

		async upsert(item) {
			needTransaction('upsert')
			if (table.fields[table.pk].readonly) {
				throw new InputError(`upsert is not allowed with a read-only ${table.pk}`)
			}
			const { values: merged, assocs } = table.write(item, { merge: true })
			const id = merged[pkCol]
			if (id == null) throw new InputError(`upsert requires ${table.pk}`)
			const key = table.id(id)

			const cols = Object.entries(merged).filter(([c]) => c !== pkCol)
			const where = byPk(key)

			/** @type {UpsertOutcome | null} */
			let outcome = null
			if (cols.length) {
				const cond = cols.map(([c, v]) => distinctFrom(ident(table.name, c), v))
				const stmt = updateSet(
					table.name,
					Object.fromEntries(cols),
					mergeConditions([where, mergeConditions(cond, true)]),
				)
				if (stmt && (await driver.run(stmt)).changes) outcome = 'updated'
			}

			if (!outcome) {
				if (await driver.get(sql`SELECT 1 AS found FROM ${ident(table.name)} WHERE ${where}`)) {
					outcome = 'unchanged'
				} else {
					// a new item has to be insertable on its own
					const values = hasMerge ? table.write(item).values : merged
					await driver.run(insertInto(table.name, values))
					outcome = 'inserted'
				}
			}

			if ((await writeAssoc(assocs, key)) && outcome === 'unchanged') outcome = 'updated'
			return { id: key, outcome }
		},

		async update(id, patch) {
			const key = table.id(id)
			if (patch[table.pk] !== undefined) {
				if (table.id(patch[table.pk]) !== key) throw new InputError(`${table.pk} cannot be changed`)
				const { [table.pk]: _, ...rest } = patch
				patch = /** @type {Partial<ItemOf<F>>} */ (rest)
			}
			const { values, assocs } = table.write(patch, { merge: true })
			if (Object.keys(assocs).length) needTransaction('update with associations')

			const stmt = updateSet(table.name, values, byPk(key))
			if (stmt && !(await driver.run(stmt)).changes) return null

			const item = await get(key)
			if (!item) return null

			await writeAssoc(assocs, key)
			return Object.keys(assocs).length ? get(key) : item
		},

		async delete(id) {
			const key = table.id(id)
			const rels = Object.values(table.assocs)
			if (rels.length) needTransaction('delete')

			// association rows reference the item, but the related items are left alone
			for (const def of rels) await driver.run(assoc.clear(def, key))
			return Number((await driver.run(deleteFrom(table.name, byPk(key)))).changes) > 0
		},
	}

	return repo
}
