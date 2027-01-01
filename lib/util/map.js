/**
 * Ponyfill matching `Map.prototype.getOrInsertComputed`
 *
 * @template K, V
 * @param {{ has(k: K): boolean; get(k: K): V | undefined; set(k: K, v: V): unknown }} map
 * @param {K} key
 * @param {(key: K) => V} compute
 */
export function getOrInsertComputed(map, key, compute) {
	if (map.has(key)) return /** @type {V} */ (map.get(key))
	const value = compute(key)
	map.set(key, value)
	return value
}
