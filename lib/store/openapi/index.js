import { createContext } from './context.js'
import { pathsOf } from './paths.js'
import { schemasOf } from './schemas.js'

/** @import {Fields} from '../../table/types' */
/**
 * @import {
 *   OpenApiDocument,
 *   OpenApiOpts
 * } from '../types'
 */

/**
 * @template {Fields} F
 * @param {OpenApiOpts<F>} opts
 */
export function createOpenApi(opts) {
	const ctx = createContext(opts)
	const { components: extraComponents, ...extra } = opts.document ?? {}

	return /** @type {OpenApiDocument} */ ({
		...extra,
		openapi: '3.2.0',
		info: { title: opts.title ?? ctx.table.name, version: opts.version ?? '0.0.0', ...opts.info },
		paths: pathsOf(ctx),
		components: {
			...extraComponents,
			schemas: { ...extraComponents?.schemas, ...schemasOf(ctx) },
		},
	})
}
