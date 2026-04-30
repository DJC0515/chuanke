/**
 * 退款状态统一管理模块（企业级标准，严格对齐 1.md）
 * 三端（用户/商户/管理端）共用状态映射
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

function isRefundInProgress(status) {
  return [REFUND_STATUS.PENDING_REVIEW, REFUND_STATUS.MERCHANT_PROCESSING,
    REFUND_STATUS.APPROVED, REFUND_STATUS.PLATFORM_ARBITRATION, REFUND_STATUS.PROCESSING].includes(status)
}
function isRefundFinal(status) {
  return [REFUND_STATUS.REJECTED, REFUND_STATUS.PLATFORM_REJECTED,
    REFUND_STATUS.SUCCESS, REFUND_STATUS.PARTIAL_SUCCESS,
    REFUND_STATUS.FAILED, REFUND_STATUS.USER_CANCELLED, REFUND_STATUS.CLOSED].includes(status)
}
function isRefundSuccess(status) {
  return [REFUND_STATUS.SUCCESS, REFUND_STATUS.PARTIAL_SUCCESS].includes(status)
}

// ============ 用户端详情页状态映射（严格对齐 1.md） ============
const USER_STATUS_CONFIG = {
  [REFUND_STATUS.PENDING_REVIEW]: {
    label: '退款申请中', color: '#FF9500', pillClass: 'pill--refund-applied',
    primaryBtn: { text: '撤销申请', action: 'withdrawRefund' },
    secondaryBtn: { text: '联系客服', action: 'contactService' },
    tipText: '商家将在24小时内处理您的申请', timelineStep: 1
  },
  [REFUND_STATUS.MERCHANT_PROCESSING]: {
    label: '商家处理中', color: '#FF9500', pillClass: 'pill--refund-processing',
    primaryBtn: { text: '催促处理', action: 'urgeRefund' },
    secondaryBtn: { text: '联系客服', action: 'contactService' },
    tipText: '商家正在处理您的退款申请', timelineStep: 2
  },
  [REFUND_STATUS.APPROVED]: {
    label: '退款同意待处理', color: '#34C759', pillClass: 'pill--refund-approved',
    primaryBtn: { text: '查看进度', action: 'viewProgress' },
    secondaryBtn: { text: '联系商家', action: 'contactMerchant' },
    tipText: '商家已同意退款，正在处理中', timelineStep: 3
  },
  [REFUND_STATUS.PROCESSING]: {
    label: '退款处理中', color: '#34C759', pillClass: 'pill--refund-executing',
    primaryBtn: { text: '查看进度', action: 'viewProgress' },
    secondaryBtn: null,
    tipText: '退款正在处理，预计1-3个工作日到账', timelineStep: 4
  },
  [REFUND_STATUS.SUCCESS]: {
    label: '退款成功', color: '#34C759', pillClass: 'pill--refund-success',
    primaryBtn: { text: '查看详情', action: 'viewDetail' },
    secondaryBtn: { text: '重新购买', action: 'reorder' },
    tipText: '退款已成功，金额已退回', timelineStep: 5
  },
  [REFUND_STATUS.PARTIAL_SUCCESS]: {
    label: '部分退款成功', color: '#34C759', pillClass: 'pill--refund-success',
    primaryBtn: { text: '查看详情', action: 'viewDetail' },
    secondaryBtn: { text: '重新购买', action: 'reorder' },
    tipText: '部分退款已完成', timelineStep: 5
  },
  [REFUND_STATUS.REJECTED]: {
    label: '退款被拒绝', color: '#FF3B30', pillClass: 'pill--refund-rejected',
    primaryBtn: { text: '申请平台介入', action: 'escalateToPlatform' },
    secondaryBtn: { text: '联系商家', action: 'contactMerchant' },
    tipText: '商家拒绝了您的退款申请', timelineStep: 3
  },
  [REFUND_STATUS.PLATFORM_ARBITRATION]: {
    label: '平台处理中', color: '#FF9500', pillClass: 'pill--refund-arbitration',
    primaryBtn: { text: '查看进度', action: 'viewProgress' },
    secondaryBtn: { text: '补充凭证', action: 'addEvidence' },
    tipText: '平台客服正在处理您的争议', timelineStep: 4
  },
  [REFUND_STATUS.FAILED]: {
    label: '退款失败', color: '#FF3B30', pillClass: 'pill--refund-failed',
    primaryBtn: { text: '重新申请', action: 'reapplyRefund' },
    secondaryBtn: { text: '联系客服', action: 'contactService' },
    tipText: '退款失败，请重新尝试或联系客服', timelineStep: 5
  },
  [REFUND_STATUS.USER_CANCELLED]: {
    label: '已撤销', color: '#8E8E93', pillClass: 'pill--refund-cancelled',
    primaryBtn: { text: '重新申请', action: 'reapplyRefund' },
    secondaryBtn: { text: '查看记录', action: 'viewRecord' },
    tipText: '您已撤销退款申请', timelineStep: 0
  },
  [REFUND_STATUS.CLOSED]: {
    label: '已关闭', color: '#8E8E93', pillClass: 'pill--refund-closed',
    primaryBtn: null, secondaryBtn: null, tipText: '', timelineStep: 0
  }
}

// ============ 用户端列表页短标签（严格对齐 1.md） ============
const USER_LIST_STATUS_LABEL = {
  [REFUND_STATUS.PENDING_REVIEW]: '退款申请中',
  [REFUND_STATUS.MERCHANT_PROCESSING]: '处理中',
  [REFUND_STATUS.APPROVED]: '退款中',
  [REFUND_STATUS.PROCESSING]: '退款中',
  [REFUND_STATUS.SUCCESS]: '已退款',
  [REFUND_STATUS.PARTIAL_SUCCESS]: '已退款',
  [REFUND_STATUS.REJECTED]: '被拒绝',
  [REFUND_STATUS.PLATFORM_ARBITRATION]: '仲裁中',
  [REFUND_STATUS.FAILED]: '退款失败',
  [REFUND_STATUS.USER_CANCELLED]: '已撤销'
}

const USER_LIST_STATUS_COLOR = {
  [REFUND_STATUS.PENDING_REVIEW]: '#FF9500',
  [REFUND_STATUS.MERCHANT_PROCESSING]: '#FF9500',
  [REFUND_STATUS.APPROVED]: '#34C759',
  [REFUND_STATUS.PROCESSING]: '#34C759',
  [REFUND_STATUS.SUCCESS]: '#8E8E93',
  [REFUND_STATUS.PARTIAL_SUCCESS]: '#8E8E93',
  [REFUND_STATUS.REJECTED]: '#FF3B30',
  [REFUND_STATUS.PLATFORM_ARBITRATION]: '#FF9500',
  [REFUND_STATUS.FAILED]: '#FF3B30',
  [REFUND_STATUS.USER_CANCELLED]: '#8E8E93'
}

// ============ 商户端状态映射 ============
const MERCHANT_STATUS_CONFIG = {
  [REFUND_STATUS.PENDING_REVIEW]: {
    badge: '新申请', badgeColor: '#FF3B30', highlight: true, timeLimitHours: 24, showTimer: true,
    actions: ['approve', 'reject'], statusLabel: '待处理'
  },
  [REFUND_STATUS.MERCHANT_PROCESSING]: {
    badge: '处理中', badgeColor: '#FF9500', highlight: false, timeLimitHours: 24, showTimer: true,
    actions: [], statusLabel: '处理中'
  },
  [REFUND_STATUS.APPROVED]: {
    badge: '已同意', badgeColor: '#34C759', highlight: false, showTimer: false,
    actions: [], statusLabel: '已同意退款'
  },
  [REFUND_STATUS.REJECTED]: {
    badge: '已拒绝', badgeColor: '#8E8E93', highlight: false, showTimer: false,
    actions: [], statusLabel: '已驳回'
  },
  [REFUND_STATUS.PLATFORM_ARBITRATION]: {
    badge: '平台介入', badgeColor: '#FF3B30', highlight: true, showTimer: false,
    actions: [], statusLabel: '仲裁中'
  },
  [REFUND_STATUS.PROCESSING]: {
    badge: '退款中', badgeColor: '#34C759', highlight: false, showTimer: false,
    actions: [], statusLabel: '退款处理中'
  },
  [REFUND_STATUS.SUCCESS]: {
    badge: '已退款', badgeColor: '#8E8E93', highlight: false, showTimer: false,
    actions: [], statusLabel: '已退款'
  },
  [REFUND_STATUS.FAILED]: {
    badge: '退款失败', badgeColor: '#FF3B30', highlight: false, showTimer: false,
    actions: [], statusLabel: '退款失败'
  },
  [REFUND_STATUS.USER_CANCELLED]: {
    badge: '用户撤销', badgeColor: '#8E8E93', highlight: false, showTimer: false,
    actions: [], statusLabel: '已撤销'
  }
}

// ============ 管理端状态映射 ============
const ADMIN_STATUS_CONFIG = {
  [REFUND_STATUS.PLATFORM_ARBITRATION]: {
    badge: '待仲裁', badgeColor: '#FF3B30', priority: 'high', timeLimitHours: 4, showTimer: true,
    actions: ['approveUser', 'approveMerchant', 'requestEvidence']
  },
  [REFUND_STATUS.PLATFORM_APPROVED]: {
    badge: '已支持用户', badgeColor: '#34C759', priority: 'normal', showTimer: false, actions: []
  },
  [REFUND_STATUS.PLATFORM_REJECTED]: {
    badge: '已驳回', badgeColor: '#8E8E93', priority: 'normal', showTimer: false, actions: []
  },
  [REFUND_STATUS.PENDING_REVIEW]: {
    badge: '商户审核中', badgeColor: '#FF9500', priority: 'normal', showTimer: false, actions: []
  },
  [REFUND_STATUS.REJECTED]: {
    badge: '商户已拒绝', badgeColor: '#FF3B30', priority: 'normal', showTimer: false, actions: []
  },
  [REFUND_STATUS.SUCCESS]: {
    badge: '已退款', badgeColor: '#8E8E93', priority: 'done', showTimer: false, actions: []
  }
}

function getUserStatusConfig(refundApplyStatus) { return USER_STATUS_CONFIG[refundApplyStatus] || null }
function getMerchantStatusConfig(refundApplyStatus) { return MERCHANT_STATUS_CONFIG[refundApplyStatus] || null }
function getAdminStatusConfig(refundApplyStatus) { return ADMIN_STATUS_CONFIG[refundApplyStatus] || null }
function getUserStatusLabel(refundApplyStatus) {
  const config = USER_STATUS_CONFIG[refundApplyStatus]; return config ? config.label : ''
}
function getUserListStatusLabel(refundApplyStatus) { return USER_LIST_STATUS_LABEL[refundApplyStatus] || '' }
function getUserListStatusColor(refundApplyStatus) { return USER_LIST_STATUS_COLOR[refundApplyStatus] || '#8E8E93' }
function getUserStatusColor(refundApplyStatus) {
  const config = USER_STATUS_CONFIG[refundApplyStatus]; return config ? config.color : '#8E8E93'
}
function getUserStatusPillClass(refundApplyStatus) {
  const config = USER_STATUS_CONFIG[refundApplyStatus]; return config ? config.pillClass : 'pill--default'
}
function getAdminStatusLabel(refundApplyStatus, hoursRemaining) {
  const config = ADMIN_STATUS_CONFIG[refundApplyStatus]
  if (!config) return refundApplyStatus || '未知'
  if (refundApplyStatus === REFUND_STATUS.PLATFORM_ARBITRATION && hoursRemaining != null && hoursRemaining < 2) return '紧急（即将超时）'
  return config.badge
}

module.exports = {
  REFUND_STATUS,
  isRefundInProgress, isRefundFinal, isRefundSuccess,
  USER_STATUS_CONFIG, MERCHANT_STATUS_CONFIG, ADMIN_STATUS_CONFIG,
  getUserStatusConfig, getMerchantStatusConfig, getAdminStatusConfig,
  getUserStatusLabel, getUserListStatusLabel, getUserListStatusColor,
  getUserStatusColor, getUserStatusPillClass, getAdminStatusLabel
}
