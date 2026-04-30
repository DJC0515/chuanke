/**
 * 订单状态校验（纯函数，供云函数与单元测试共用）
 * 与 order/index.js 中业务规则保持一致
 */

/** 用户可主动取消的状态 */
const USER_CANCELABLE_STATUSES = ['unpaid', 'pending_pickup', 'pending_prepare']

/** 用户可以申请退款的状态（需要已支付） */
const REFUND_APPLY_STATUSES = ['paid', 'partial_refunded']

/** 商户可以审核退款的状态 */
const REFUND_REVIEW_STATUSES = ['pending_review']

/** 商户可以执行退款的状态 */
const REFUND_EXECUTE_STATUSES = ['approved']

function isUserCancelableStatus(status) {
  return USER_CANCELABLE_STATUSES.includes(String(status || ''))
}

/** 商户核销自提：仅待自提 */
function isVerifyPickupAllowedStatus(status) {
  return String(status || '') === 'pending_pickup'
}

/** 商户备货完成：仅待备货 */
function isMerchantStockReadyAllowedStatus(status) {
  return String(status || '') === 'pending_prepare'
}

/** 模拟支付确认：仅未支付 */
function isConfirmMockPaymentAllowedStatus(status) {
  return String(status || '') === 'unpaid'
}

/** 用户可以申请退款 */
function isRefundApplyAllowedStatus(paymentStatus) {
  return REFUND_APPLY_STATUSES.includes(String(paymentStatus || ''))
}

/** 商户可以审核退款 */
function isRefundReviewAllowedStatus(refundApplyStatus) {
  return REFUND_REVIEW_STATUSES.includes(String(refundApplyStatus || ''))
}

/** 商户可以执行退款 */
function isRefundExecuteAllowedStatus(refundApplyStatus) {
  return REFUND_EXECUTE_STATUSES.includes(String(refundApplyStatus || ''))
}

module.exports = {
  USER_CANCELABLE_STATUSES,
  REFUND_APPLY_STATUSES,
  REFUND_REVIEW_STATUSES,
  REFUND_EXECUTE_STATUSES,
  isUserCancelableStatus,
  isVerifyPickupAllowedStatus,
  isMerchantStockReadyAllowedStatus,
  isConfirmMockPaymentAllowedStatus,
  isRefundApplyAllowedStatus,
  isRefundReviewAllowedStatus,
  isRefundExecuteAllowedStatus
}
