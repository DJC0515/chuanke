/**
 * 退款状态机规则（企业级标准）
 * 参考：1.md 退款状态机设计
 */

const REFUND_STATUS = {
  NONE: '',
  PENDING_REVIEW: 'pending_review',
  MERCHANT_PROCESSING: 'merchant_processing',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  PLATFORM_ARBITRATION: 'platform_arbitration',
  PLATFORM_APPROVED: 'platform_approved',
  PLATFORM_REJECTED: 'platform_rejected',
  PROCESSING: 'processing',
  SUCCESS: 'success',
  PARTIAL_SUCCESS: 'partial_success',
  FAILED: 'failed',
  USER_CANCELLED: 'user_cancelled',
  CLOSED: 'closed'
}

const REFUND_APPLY_STATUSES = ['paid', 'partial_refunded']
const REFUND_REVIEW_STATUSES = ['pending_review']
const REFUND_EXECUTE_STATUSES = ['approved']
const REFUND_PROCESSING_STATUSES = ['refund_processing', 'refund_approved', 'processing']
const REFUND_FINAL_STATUSES = ['refunded', 'rejected', 'platform_rejected', 'success', 'partial_success', 'failed', 'user_cancelled', 'closed']

/**
 * 状态转换规则：{ current: [allowedNext] }
 */
const STATE_TRANSITIONS = {
  [REFUND_STATUS.NONE]: [REFUND_STATUS.PENDING_REVIEW],
  [REFUND_STATUS.PENDING_REVIEW]: [REFUND_STATUS.MERCHANT_PROCESSING, REFUND_STATUS.APPROVED, REFUND_STATUS.REJECTED, REFUND_STATUS.USER_CANCELLED, REFUND_STATUS.PLATFORM_ARBITRATION],
  [REFUND_STATUS.MERCHANT_PROCESSING]: [REFUND_STATUS.APPROVED, REFUND_STATUS.REJECTED],
  [REFUND_STATUS.APPROVED]: [REFUND_STATUS.PROCESSING, REFUND_STATUS.USER_CANCELLED],
  [REFUND_STATUS.REJECTED]: [REFUND_STATUS.PENDING_REVIEW, REFUND_STATUS.PLATFORM_ARBITRATION],
  [REFUND_STATUS.PLATFORM_ARBITRATION]: [REFUND_STATUS.PLATFORM_APPROVED, REFUND_STATUS.PLATFORM_REJECTED],
  [REFUND_STATUS.PLATFORM_APPROVED]: [REFUND_STATUS.PROCESSING],
  [REFUND_STATUS.PLATFORM_REJECTED]: [REFUND_STATUS.CLOSED],
  [REFUND_STATUS.PROCESSING]: [REFUND_STATUS.SUCCESS, REFUND_STATUS.PARTIAL_SUCCESS, REFUND_STATUS.FAILED],
  [REFUND_STATUS.SUCCESS]: [],
  [REFUND_STATUS.PARTIAL_SUCCESS]: [],
  [REFUND_STATUS.FAILED]: [REFUND_STATUS.PENDING_REVIEW],
  [REFUND_STATUS.USER_CANCELLED]: [REFUND_STATUS.PENDING_REVIEW],
  [REFUND_STATUS.CLOSED]: []
}

function isRefundApplyAllowedStatus(paymentStatus) {
  return REFUND_APPLY_STATUSES.includes(String(paymentStatus || ''))
}

function isRefundReviewAllowedStatus(refundApplyStatus) {
  return REFUND_REVIEW_STATUSES.includes(String(refundApplyStatus || ''))
}

function isRefundExecuteAllowedStatus(refundApplyStatus) {
  return REFUND_EXECUTE_STATUSES.includes(String(refundApplyStatus || ''))
}

function isRefundProcessing(refundApplyStatus) {
  return REFUND_PROCESSING_STATUSES.includes(String(refundApplyStatus || ''))
}

function isRefundFinal(refundApplyStatus) {
  return REFUND_FINAL_STATUSES.includes(String(refundApplyStatus || ''))
}

function canTransitionTo(currentStatus, nextStatus) {
  const allowed = STATE_TRANSITIONS[currentStatus] || []
  return allowed.includes(nextStatus)
}

function getRefundStatusText(refundApplyStatus) {
  const statusMap = {
    '': '无退款',
    [REFUND_STATUS.PENDING_REVIEW]: '待审核',
    [REFUND_STATUS.MERCHANT_PROCESSING]: '商家处理中',
    [REFUND_STATUS.APPROVED]: '审核通过',
    [REFUND_STATUS.REJECTED]: '已驳回',
    [REFUND_STATUS.PLATFORM_ARBITRATION]: '平台仲裁中',
    [REFUND_STATUS.PLATFORM_APPROVED]: '平台支持退款',
    [REFUND_STATUS.PLATFORM_REJECTED]: '平台驳回',
    [REFUND_STATUS.PROCESSING]: '处理中',
    [REFUND_STATUS.SUCCESS]: '退款成功',
    [REFUND_STATUS.PARTIAL_SUCCESS]: '部分退款成功',
    [REFUND_STATUS.FAILED]: '退款失败',
    [REFUND_STATUS.USER_CANCELLED]: '用户已撤销',
    [REFUND_STATUS.CLOSED]: '已关闭'
  }
  const status = String(refundApplyStatus || '').trim()
  return statusMap[status] || (status === '' ? '无退款' : '未知状态')
}

module.exports = {
  REFUND_STATUS,
  REFUND_APPLY_STATUSES,
  REFUND_REVIEW_STATUSES,
  REFUND_EXECUTE_STATUSES,
  REFUND_PROCESSING_STATUSES,
  REFUND_FINAL_STATUSES,
  STATE_TRANSITIONS,
  isRefundApplyAllowedStatus,
  isRefundReviewAllowedStatus,
  isRefundExecuteAllowedStatus,
  isRefundProcessing,
  isRefundFinal,
  canTransitionTo,
  getRefundStatusText
}
