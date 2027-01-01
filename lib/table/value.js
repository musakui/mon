import { isArr, isScalarValue, isStr } from '../util/index.js'
import { InputError } from './error.js'

/** @import {IdType} from '../util/types' */
/**
 * @import {
 *   FieldType,
 *   InListOpts
 * } from './types'
 */

const HEX = /^(?:[0-9a-fA-F]{2})*$/
const INT = /^-?\d+$/
const REAL = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

export const DEFAULT_MAX_LIST = 1_000

/**
 * Check whether `v` matches `type`
 *
 * @param {FieldType} type
 * @param {unknown} v
 */
export function isOfType(type, v) {
	if (type === 'int') return Number.isSafeInteger(v)
	if (type === 'real') return Number.isFinite(v)
	if (type === 'blob') return isStr(v) && HEX.test(v)
	return isStr(v)
}

/**
 * Parse a string (e.g. URL param) into `type`
 *
 * @param {FieldType} type
 * @param {string} text
 * @param {string} what Label for error messages
 */
export function parseText(type, text, what) {
	if (type === 'json' || type === 'blob') throw new InputError(`${what} cannot be compared`)
	if (type === 'text') return text
	const re = type === 'int' ? INT : REAL
	const n = re.test(text) ? Number(text) : NaN
	if (!isOfType(type, n)) {
		throw new InputError(`${what} must be ${type === 'int' ? 'an integer' : 'a number'}`)
	}
	return n
}

/**
 * Validate an id (safe integer or non-empty string)
 *
 * @param {unknown} id
 * @param {FieldType} [type]
 */
export function toId(id, type) {
	const int = type !== 'text' && Number.isSafeInteger(id)
	const text = type !== 'int' && isStr(id) && id !== ''
	if (!int && !text) throw new InputError(`invalid id: ${JSON.stringify(id)}`)
	return /** @type {IdType} */ (id)
}

/**
 * @param {unknown} values
 * @param {InListOpts} [opts]
 */
function toArray(values, opts) {
	if (!isArr(values)) throw new InputError('expected an array')
	const max = opts?.max ?? DEFAULT_MAX_LIST
	if (values.length > max) throw new InputError(`list too long (max ${max})`)
	return [...new Set(values)]
}

/**
 * Validate and deduplicate a list of ids
 *
 * @param {unknown} ids
 * @param {InListOpts} [opts]
 */
export function toIds(ids, opts) {
	return toArray(ids, opts).map((v) => toId(v, opts?.type))
}

/**
 * Validate and deduplicate scalar comparison values
 *
 * @param {unknown} values
 * @param {InListOpts} [opts]
 */
export function toValues(values, opts) {
	const list = toArray(values, opts)
	const type = opts?.type
	for (const v of list) {
		const ok = type ? isOfType(type, v) : isScalarValue(v)
		if (!ok) throw new InputError(`invalid list value: ${JSON.stringify(v)}`)
	}
	return /** @type {(string | number)[]} */ (list)
}

/**
 * Serialize `value` to strict JSON (rejects non-plain objects, `NaN`, `Infinity`, `undefined`)
 *
 * @param {string} key
 * @param {unknown} value
 */
export function toJsonText(key, value) {
	try {
		return JSON.stringify(value, function (k) {
			const raw = this[k]
			const t = typeof raw
			if (raw === undefined || t === 'function' || t === 'symbol' || t === 'bigint') throw 0
			if (t === 'number' && !Number.isFinite(raw)) throw 0
			if (t === 'object' && raw) {
				if (typeof raw.toJSON === 'function') throw 0
				if (!isArr(raw)) {
					const proto = Object.getPrototypeOf(raw)
					if (proto !== Object.prototype && proto !== null) throw 0
				}
			}
			return raw
		})
	} catch {
		throw new InputError(`${key} must be JSON`)
	}
}

/**
 * Validate a hex string within `maxBytes`
 *
 * @param {string} key
 * @param {unknown} value
 * @param {number} maxBytes
 */
export function toHexText(key, value, maxBytes) {
	if (!isStr(value) || !HEX.test(value)) throw new InputError(`${key} must be a hex string`)
	if (value.length / 2 > maxBytes) throw new InputError(`${key} is too large`)
	return value
}
