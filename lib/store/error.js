import { InputError } from '../table/error.js'

/** @import {Dialect} from '../sql/types' */
/** @import {Rec} from '../util/types' */

/** A failure of one item of a bulk request */
export class ItemError extends Error {
	/**
	 * @param {number} index
	 * @param {unknown} cause
	 */
	constructor(index, cause) {
		super('item failed', { cause })
		this.name = 'ItemError'
		this.index = index
	}
}

/**
 * Map an error to an HTTP status and JSON body (never leaks DB messages)
 *
 * @param {unknown} err
 * @param {object} [opts]
 * @param {Pick<Dialect, 'classifyError'>} [opts.dialect] Dialect error classifier
 * @param {(err: unknown) => void} [opts.onError] Called for 500 errors only
 * @returns {{ status: number; body: Rec }}
 */
export function describeError(err, opts) {
	if (!(err instanceof ItemError)) return classify(err, opts)
	const { body, status } = classify(err.cause, opts)
	return { status, body: { ...body, index: err.index } }
}

/**
 * @param {unknown} err
 * @param {{ dialect?: Pick<Dialect, 'classifyError'>; onError?: (err: unknown) => void }} [opts]
 */
function classify(err, opts) {
	if (err instanceof InputError) return { status: 400, body: { error: err.message } }

	const kind = opts?.dialect?.classifyError(err)
	if (kind === 'conflict') return { status: 409, body: { error: 'conflict' } }
	if (kind === 'constraint') return { status: 422, body: { error: 'constraint failed' } }

	opts?.onError?.(err)
	return { status: 500, body: { error: 'internal error' } }
}
