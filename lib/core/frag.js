export class SqlFragment {
	/** @type {string} */
	#s

	/** @type {readonly unknown[]} */
	#v

	/**
	 * @param {string} sql SQL string
	 * @param {...unknown} values SQL values
	 */
	constructor(sql, ...values) {
		this.#s = sql
		this.#v = values
	}

	toString() {
		return this.#s
	}

	/** Source string */
	get sql() {
		return this.#s
	}

	/** Parameters to be bound */
	get values() {
		return this.#v
	}
}

/**
 * Create an SQL fragment
 *
 * @param {string} sql Part of an SQL statement
 * @param {...unknown} params Parameters to be bound
 */
export function create(sql, ...params) {
	return new SqlFragment(sql, ...params)
}

/** @param {unknown} val */
export function isFragment(val) {
	return val instanceof SqlFragment
}
