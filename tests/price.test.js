/**
 * 价格分/元转换（与 miniprogram/utils/price.js 一致）
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const { fenToYuan, yuanToFen } = require(path.join(__dirname, '../miniprogram/utils/price.js'))

test('fenToYuan', () => {
  assert.equal(fenToYuan(0), '0.00')
  assert.equal(fenToYuan(1500), '15.00')
  assert.equal(fenToYuan(99), '0.99')
})

test('yuanToFen', () => {
  assert.equal(yuanToFen('12.34'), 1234)
  assert.equal(yuanToFen(10), 1000)
  assert.equal(yuanToFen(''), 0)
  assert.equal(yuanToFen('abc'), 0)
})
