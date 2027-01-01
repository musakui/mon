import { ident } from '../core/index.js'

/** @import {DatabaseSync} from 'node:sqlite' */

export const NO_NEST = 'nested transactions are not supported'
export const REQ_TXN = 'savepoints require a transaction'

/** @typedef {{ commit: () => void; rollback: (err: unknown) => never }} TxScope */

let savepoints = 0

/**
 * Begin a transaction and return `commit` / `rollback` handlers
 *
 * @param {DatabaseSync} db
 * @param {'deferred' | 'immediate' | 'exclusive'} [mode]
 * @returns {TxScope}
 */
export function beginTx(db, mode = 'immediate') {
	if (db.isTransaction) throw new Error(NO_NEST)
	db.exec(`BEGIN ${mode.toUpperCase()}`)
	return {
		commit: () => db.exec('COMMIT'),
		rollback: (err) => rollback(db, 'ROLLBACK', err),
	}
}

/**
 * Begin a savepoint within the active transaction and return `commit` / `rollback` handlers
 *
 * @param {DatabaseSync} db
 * @param {string} [customName]
 * @returns {TxScope}
 */
export function beginSavepoint(db, customName) {
	if (!db.isTransaction) throw new Error(REQ_TXN)
	const name = ident(customName ?? `mon_sp_${++savepoints}`).sql
	db.exec(`SAVEPOINT ${name}`)
	return {
		commit: () => db.exec(`RELEASE ${name}`),
		rollback: (err) => rollback(db, `ROLLBACK TO ${name}; RELEASE ${name}`, err),
	}
}

/**
 * Roll back if a transaction is still active, wrapping rollback failures in a
 * {@link SuppressedError}
 *
 * @param {DatabaseSync} db
 * @param {string} sql
 * @param {unknown} err
 * @returns {never}
 */
function rollback(db, sql, err) {
	try {
		// SQLite rolls the whole transaction back on some errors, taking the savepoint with it
		if (db.isTransaction) db.exec(sql)
	} catch (rollbackErr) {
		throw new SuppressedError(rollbackErr, err, 'rollback failed')
	}
	throw err
}
