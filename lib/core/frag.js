const QN = () => '?'

/** @param {number} n */
const DOLLAR = (n) => `$${n}`

/** @typedef {typeof DOLLAR} Placeholder */

export class SqlFragment {
	/** @type {readonly string[]} */
	#s

	/** @type {readonly unknown[]} */
	#v

	/** @type {[text: string, vals: unknown[]] | undefined} */
	#qn

	/**
	 * @param {readonly string[]} strs
	 * @param {readonly unknown[]} parts
	 */
	constructor(strs, parts) {
		if (parts.includes(undefined)) throw new TypeError('cannot bind undefined')
		this.#s = strs
		this.#v = parts
	}

	/** SQL with `?` placeholders */
	get sql() {
		return this.#qnr().text
	}

	/** SQL with `$1, $2, ...` placeholders */
	get text() {
		return this.render(DOLLAR).text
	}

	/** Parameters to be bound */
	get values() {
		return this.#qnr().values
	}

	/**
	 * `true` if no SQL text and no bound parameters
	 *
	 * @returns {boolean}
	 */
	get isEmpty() {
		return this.#s.every((s) => !s) && this.#v.every((p) => isFragment(p) && p.isEmpty)
	}

	toString() {
		return this.sql
	}

	/** Plain `{ text, values }` with `$n` placeholders */
	toJSON() {
		return this.render(DOLLAR)
	}

	/**
	 * Render SQL and bound values
	 *
	 * @param {Placeholder} [placeholder] Default: `?`
	 */
	render(placeholder) {
		if (!placeholder) return this.#qnr()
		/** @type {unknown[]} */
		const values = []
		return { text: this.#r(placeholder, values), values }
	}

	#qnr() {
		if (!this.#qn) {
			/** @type {unknown[]} */
			const vs = []
			this.#qn = [this.#r(QN, vs), vs]
		}
		const [text, vals] = this.#qn
		return { text, values: [...vals] }
	}

	/**
	 * @param {Placeholder} ph
	 * @param {unknown[]} vs
	 */
	#r(ph, vs) {
		let out = this.#s[0]
		for (let i = 0; i < this.#v.length; i++) {
			const p = this.#v[i]
			out += (isFragment(p) ? p.#r(ph, vs) : ph(vs.push(p))) + this.#s[i + 1]
		}
		return out
	}
}

/**
 * Type guard for {@link SqlFragment}
 *
 * @param {unknown} val
 */
export function isFragment(val) {
	return val instanceof SqlFragment
}
