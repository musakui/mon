import { QUERY_KEYS, termsOf } from '../params/syntax.js'
import { bool, content, ref, uint } from './json.js'

/** @import {FilterOp} from '../../table/types' */
/** @import {Context} from './context' */

/**
 * Describe accepted filter syntax for a field parameter
 *
 * @param {FilterOp[]} ops
 */
function fieldParam(ops) {
	const terms = termsOf(ops).map((t) =>
		t === '' ? 'a plain value' : t === 'is' ? '`is:null`' : `\`${t}:value\``,
	)
	return `Matches the field: ${terms.join(', ')}. A leading \`!\` negates prefixed terms (\`!eq:value\`, \`!gt:5\`, \`!is:null\`).`
}

/** @param {'after' | 'before'} dir */
const cursorParam = (dir) => ({
	name: dir,
	in: 'query',
	description: `Keyset cursor (JSON): the page ${dir} this position`,
	content: content(ref('Cursor')),
})

/** The `partial` parameter of the bulk writes */
export const partial = {
	name: 'partial',
	in: 'query',
	description:
		'`true`: each item settles on its own, and the response has a result per item. ' +
		'Default: one failing item undoes the whole request.',
	schema: { ...bool, default: false },
}

/**
 * `GET /list` query parameters: paging followed by filterable fields
 *
 * @param {Pick<Context, 'entries' | 'limit' | 'sortable'>} ctx
 */
export function listParameters({ entries, limit, sortable }) {
	const paging = [
		{ name: 'limit', in: 'query', schema: limit },
		{ name: 'offset', in: 'query', schema: uint },
		...(sortable.length
			? [
					{
						name: 'order',
						in: 'query',
						description: 'Comma-separated fields; a leading `-` sorts descending',
						schema: { type: 'string' },
					},
				]
			: []),
		{ name: 'total', in: 'query', schema: bool },
		{
			name: 'cursors',
			in: 'query',
			description: 'Also return `next` and `prev`, the cursors of the pages after and before',
			schema: bool,
		},
		cursorParam('after'),
		cursorParam('before'),
		{
			name: 'filter',
			in: 'query',
			description: 'A condition (JSON), combined with the field parameters by `and`',
			content: content(ref('Condition')),
		},
	]

	// A parameter per field; a field named like a paging parameter needs `QUERY`
	const filters = entries
		.filter(([k, f]) => f.filter.length && !QUERY_KEYS.has(k))
		.map(([k, f]) => ({
			name: k,
			in: 'query',
			description: fieldParam(f.filter),
			schema: { type: 'array', items: { type: 'string' } },
		}))

	return [...paging, ...filters]
}
