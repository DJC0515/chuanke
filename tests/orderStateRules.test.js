/**
 * 订单状态规则（与 order/orderStateRules.js 一致）
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../cloud/functions/order/orderStateRules.js'))

test('用户可取消状态', () => {
  assert.equal(rules.isUserCancelableStatus('unpaid'), true)
  assert.equal(rules.isUserCancelableStatus('pending_pickup'), true)
  assert.equal(rules.isUserCancelableStatus('pending_prepare'), true)
  assert.equal(rules.isUserCancelableStatus('completed'), false)
  assert.equal(rules.isUserCancelableStatus('cancelled'), false)
})

test('核销仅 pending_pickup', () => {
  assert.equal(rules.isVerifyPickupAllowedStatus('pending_pickup'), true)
  assert.equal(rules.isVerifyPickupAllowedStatus('pending_prepare'), false)
})

test('备货完成仅 pending_prepare', () => {
  assert.equal(rules.isMerchantStockReadyAllowedStatus('pending_prepare'), true)
  assert.equal(rules.isMerchantStockReadyAllowedStatus('pending_pickup'), false)
})

test('模拟支付确认仅 unpaid', () => {
  assert.equal(rules.isConfirmMockPaymentAllowedStatus('unpaid'), true)
  assert.equal(rules.isConfirmMockPaymentAllowedStatus('pending_prepare'), false)
})
