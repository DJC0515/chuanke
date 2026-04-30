/**
 * 退款状态机单元测试
 * 测试退款状态转换规则的正确性
 */

const assert = require('assert')
const {
  isRefundApplyAllowedStatus,
  isRefundReviewAllowedStatus,
  isRefundExecuteAllowedStatus,
  isRefundProcessing,
  isRefundFinal,
  getRefundStatusText
} = require('./refundStateRules')

console.log('开始测试退款状态机规则...\n')

// 测试1: 申请退款状态校验
console.log('测试1: 申请退款状态校验')
assert.strictEqual(isRefundApplyAllowedStatus('paid'), true, '已支付订单应该可以申请退款')
assert.strictEqual(isRefundApplyAllowedStatus('partial_refunded'), true, '部分退款订单应该可以继续申请退款')
assert.strictEqual(isRefundApplyAllowedStatus('unpaid'), false, '未支付订单不应该可以申请退款')
assert.strictEqual(isRefundApplyAllowedStatus('refunded'), false, '已退款订单不应该可以申请退款')
assert.strictEqual(isRefundApplyAllowedStatus(''), false, '空状态不应该可以申请退款')
console.log('✅ 测试1通过\n')

// 测试2: 审核退款状态校验
console.log('测试2: 审核退款状态校验')
assert.strictEqual(isRefundReviewAllowedStatus('pending_review'), true, '待审核状态应该可以审核')
assert.strictEqual(isRefundReviewAllowedStatus('approved'), false, '已审核通过状态不应该再次审核')
assert.strictEqual(isRefundReviewAllowedStatus('rejected'), false, '已驳回状态不应该再次审核')
assert.strictEqual(isRefundReviewAllowedStatus('none'), false, '无退款状态不应该可以审核')
console.log('✅ 测试2通过\n')

// 测试3: 执行退款状态校验
console.log('测试3: 执行退款状态校验')
assert.strictEqual(isRefundExecuteAllowedStatus('approved'), true, '审核通过状态应该可以执行退款')
assert.strictEqual(isRefundExecuteAllowedStatus('pending_review'), false, '待审核状态不应该可以执行退款')
assert.strictEqual(isRefundExecuteAllowedStatus('rejected'), false, '已驳回状态不应该可以执行退款')
assert.strictEqual(isRefundExecuteAllowedStatus(''), false, '空状态不应该可以执行退款')
console.log('✅ 测试3通过\n')

// 测试4: 退款处理中状态
console.log('测试4: 退款处理中状态')
assert.strictEqual(isRefundProcessing('refund_processing'), true, '退款处理中应该返回true')
assert.strictEqual(isRefundProcessing('refund_approved'), true, '退款已审核应该返回true')
assert.strictEqual(isRefundProcessing('pending_review'), false, '待审核不应该返回true')
console.log('✅ 测试4通过\n')

// 测试5: 退款终态
console.log('测试5: 退款终态')
assert.strictEqual(isRefundFinal('refunded'), true, '已退款应该是终态')
assert.strictEqual(isRefundFinal('rejected'), true, '已驳回应该是终态')
assert.strictEqual(isRefundFinal('pending_review'), false, '待审核不应该是终态')
assert.strictEqual(isRefundFinal('approved'), false, '审核通过不应该是终态')
console.log('✅ 测试5通过\n')

// 测试6: 状态文本映射
console.log('测试6: 状态文本映射')
assert.strictEqual(getRefundStatusText('none'), '无退款')
assert.strictEqual(getRefundStatusText('pending_review'), '待审核')
assert.strictEqual(getRefundStatusText('approved'), '审核通过')
assert.strictEqual(getRefundStatusText('rejected'), '已驳回')
assert.strictEqual(getRefundStatusText('processing'), '处理中')
assert.strictEqual(getRefundStatusText('success'), '退款成功')
assert.strictEqual(getRefundStatusText('partial_success'), '部分退款成功')
assert.strictEqual(getRefundStatusText('failed'), '退款失败')
assert.strictEqual(getRefundStatusText(''), '无退款')  // 空字符串视为无退款
assert.strictEqual(getRefundStatusText('invalid_status'), '未知状态')  // 无效状态返回未知
console.log('✅ 测试6通过\n')

console.log(' 所有测试通过！')
