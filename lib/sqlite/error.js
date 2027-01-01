import { isNum, isStr } from '../util/index.js'

/**
 * Classify a SQLite constraint error
 *
 * @param {unknown} err
 * @returns {'conflict' | 'constraint' | null}
 */
export function classifyError(err) {
	const { code, errcode, resultCode } =
		/** @type {{ code?: unknown; errcode?: unknown; resultCode?: unknown }} */ (err ?? {})
	if (isStr(code) && code.startsWith('SQLITE_CONSTRAINT')) {
		return code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || code === 'SQLITE_CONSTRAINT_UNIQUE'
			? 'conflict'
			: 'constraint'
	}
	const n =
		code === 'ERR_SQLITE_ERROR' && isNum(errcode) ? errcode : isNum(resultCode) ? resultCode : null
	if (n !== null && (n & 0xff) === 19) {
		// 1555 primary key, 2067 unique
		return n === 1555 || n === 2067 ? 'conflict' : 'constraint'
	}
	return null
}
