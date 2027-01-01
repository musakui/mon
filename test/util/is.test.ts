import { describe, it, expect } from 'vitest'

import { isStr, isNum, isArr, isRec, isScalarValue } from '#/util/index.js'

describe('type guards', () => {
	it('isStr, isNum and isArr check the type only', () => {
		expect([isStr('a'), isStr(1), isStr(null)]).toEqual([true, false, false])
		expect([isNum(1), isNum(NaN), isNum('1')]).toEqual([true, true, false])
		expect([isArr([]), isArr({ length: 0 }), isArr(null)]).toEqual([true, false, false])
	})

	it('isRec accepts plain objects but not null or arrays', () => {
		expect(isRec({})).toBe(true)
		expect(isRec({ a: 1 })).toBe(true)
		expect(isRec(null)).toBe(false)
		expect(isRec([])).toBe(false)
		expect(isRec('x')).toBe(false)
	})

	it('isScalarValue accepts strings and finite numbers only', () => {
		expect(isScalarValue('a')).toBe(true)
		expect(isScalarValue(0)).toBe(true)
		expect(isScalarValue(NaN)).toBe(false)
		expect(isScalarValue(Infinity)).toBe(false)
		expect(isScalarValue(null)).toBe(false)
		expect(isScalarValue(true)).toBe(false)
	})
})
