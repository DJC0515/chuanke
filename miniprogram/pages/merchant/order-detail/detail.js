const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { guardRole } = require('../../../utils/role-guard')
const { markDirty, consumeDirty } = require('../../../utils/cache-dirty')
const { getMerchantStatusConfig } = require('../../../utils/refund-status')

const STATUS_TEXT_MAP = {
  pending_prepare: '待备货',
  pending_pickup: '待自提',
  completed: '已完成',
  cancelled: '已取消',
  refunded: '已退款',
  unpaid: '待支付'
}

const STATUS_CLASS_MAP = {
  unpaid: 'status-unpaid',
  pending_prepare: 'status-prepare',
  pending_pickup: 'status-pending',
  completed: 'status-completed',
  cancelled: 'status-cancelled',
  refunded: 'status-refunded'
}

const REFUND_APPLY_STATUS_TEXT_MAP = {
  pending_review: '待审核',
  approved: '已审核通过',
  rejected: '已驳回',
  processing: '退款处理中',
  partial_success: '部分退款成功',
  success: '退款成功',
  failed: '退款失败'
}

Page({
  data: {
    merchantId: '',
    orderId: '',
    detail: null,
    navigating: false,
    loadingDetail: false,
    loadFailed: false,
    markingStock: false,
    refunding: false,
    reviewingRefund: false,
    executingRefund: false
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    if (this.data.navigating) { this.setData({ navigating: false }) }
    // 每次回到此页都强制刷新
    this.loadDetail()
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const merchantId = String(options.merchantId || '').trim()
    const orderId = String(options.id || '').trim()
    if (!merchantId || !orderId) {
      wx.showToast({ title: '参数缺失', icon: 'none' })
      return
    }
    this.setData({ merchantId, orderId })
    this.loadDetail()
  },

  async loadDetail() {
    this.setData({ loadingDetail: true, loadFailed: false })
    try {
      const res = await call('order', {
        action: 'getMerchantOrderDetail',
        merchantId: this.data.merchantId,
        orderId: this.data.orderId
      }, { loading: true, loadingText: '加载中...' })

      if (res && res.code === 0) {
        const raw = res.data || {}
        const rawItems = Array.isArray(raw.items) ? raw.items : []
        const firstItem = rawItems[0] || {}
        const rawBuyer = raw.buyer || {}
        const rawLogs = Array.isArray(raw.operationLogs) ? raw.operationLogs : []
        const ps = String(raw.paymentStatus || '')
        const st = String(raw.status || '')
        const pm = String(raw.paymentMethod || 'wechat')
        // 与云函数退款规则保持一致（仅待备货/待自提 + 已支付/部分退款 + 微信支付）
        const canMerchantRefund =
          ['paid', 'partial_refunded'].includes(ps) && ['pending_prepare', 'pending_pickup'].includes(st) && pm === 'wechat'
        const refundApplyStatus = String(raw.refundApplyStatus || '')
        const canReviewRefund = refundApplyStatus === 'pending_review'
        const canExecuteRefund = refundApplyStatus === 'approved'
        this.setData({
          detail: {
            ...raw,
            items: rawItems,
            buyer: rawBuyer,
            operationLogs: rawLogs,
            itemName: String(firstItem.name || '未知商品'),
            buyerMasked: String(rawBuyer.openidMasked || '-'),
            statusText: STATUS_TEXT_MAP[raw.status] || raw.status || '未知状态',
            statusClass: STATUS_CLASS_MAP[raw.status] || 'status-default',
            totalText: fenToYuan(raw.totalAmount || 0),
            deliveryFeeText: fenToYuan(raw.deliveryFee || 0),
            paymentMethodText: '微信支付',
            paymentStatusText:
              raw.paymentStatus === 'paid'
                ? '已支付'
                : (raw.paymentStatus === 'refund_processing'
                    ? '退款处理中'
                    : (raw.paymentStatus === 'refunded'
                        ? '已退款'
                        : (raw.paymentStatus === 'partial_refunded' ? '部分退款' : '未支付'))),
            refundApplyStatusText: getMerchantStatusConfig(refundApplyStatus)?.statusLabel || REFUND_APPLY_STATUS_TEXT_MAP[refundApplyStatus] || '',
            refundRequestedAmountText: Number(raw.refundRequestedAmount || 0) > 0 ? fenToYuan(raw.refundRequestedAmount || 0) : '',
            refundDeductionFeeText: Number(raw.refundDeductionFee || 0) > 0 ? fenToYuan(raw.refundDeductionFee || 0) : '',
            refundAmountText: Number(raw.refundAmount || 0) > 0 ? fenToYuan(raw.refundAmount || 0) : '',
            canMerchantRefund,
            canReviewRefund,
            canExecuteRefund,
            // 确保核销检查时有这些字段
            refundApplyStatus: refundApplyStatus,
            paymentStatus: ps
          },
          loadFailed: false
        })
      } else {
        this.setData({ detail: null, loadFailed: true })
      }
    } catch (error) {
      this.setData({ detail: null, loadFailed: true })
    } finally {
      this.setData({ loadingDetail: false })
    }
  },

  onRetryTap() {
    if (!this.data.merchantId || !this.data.orderId || this.data.loadingDetail) return
    this.loadDetail()
  },

  async onMarkStockReadyTap() {
    if (this.data.markingStock) return
    const detail = this.data.detail
    if (!detail || detail.status !== 'pending_prepare') return
    this.setData({ markingStock: true })
    try {
      const res = await call('order', {
        action: 'merchantMarkStockReady',
        orderId: this.data.orderId,
        merchantId: this.data.merchantId
      }, { loading: true, loadingText: '提交中...' })
      if (res && res.code === 0) {
        wx.showToast({ title: '备货完成', icon: 'success' })
        this.loadDetail()
      }
    } finally {
      this.setData({ markingStock: false })
    }
  },

  onVerifyTap() {
    if (this.data.navigating) return
    const detail = this.data.detail
    if (!detail || detail.status !== 'pending_pickup') return
    
    // 检查退款状态，已退款的订单不能核销
    const refundStatus = String(detail.refundApplyStatus || '')
    const paymentStatus = String(detail.paymentStatus || '')
    
    if (['approved', 'processing', 'success', 'partial_success'].includes(refundStatus)) {
      wx.showToast({ title: '该订单已退款，无法核销', icon: 'none' })
      return
    }
    
    if (['refund_processing', 'refunded', 'partial_refunded'].includes(paymentStatus)) {
      wx.showToast({ title: '该订单已退款，无法核销', icon: 'none' })
      return
    }
    
    this.setData({ navigating: true })
    wx.navigateTo({
      url: `/pages/merchant/verify-order/verify-order?merchantId=${this.data.merchantId}&pickupCode=${detail.pickupCode}`,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
  },

  onCopyPickupCodeTap() {
    const detail = this.data.detail
    const pickupCode = String((detail && detail.pickupCode) || '')
    if (!pickupCode) {
      wx.showToast({ title: '当前订单无核销码', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: pickupCode,
      success: () => {
        wx.showToast({ title: '核销码已复制', icon: 'success' })
      }
    })
  },

  onRefundTap() {
    const detail = this.data.detail
    if (!detail || this.data.refunding) return
    if (!detail.canMerchantRefund) {
      wx.showToast({ title: '当前订单不可发起退款', icon: 'none' })
      return
    }
    wx.showModal({
      title: '订单退款',
      editable: true,
      placeholderText: '请输入退款原因',
      success: async (res) => {
        const reason = String(res.content || '').trim()
        if (!res.confirm) return
        if (!reason) {
          wx.showToast({ title: '请填写退款原因', icon: 'none' })
          return
        }
        this.setData({ refunding: true })
        try {
          const resp = await call('order', {
            action: 'refund',
            merchantId: this.data.merchantId,
            orderId: this.data.orderId,
            reason
          }, { loading: true, loadingText: '退款中...' })
          if (resp && resp.code === 0) {
            wx.showToast({ title: '退款处理中', icon: 'none' })
            markDirty('merchant:dashboard', { merchantId: String(this.data.merchantId || '').trim() })
            this.loadDetail()
          }
        } finally {
          this.setData({ refunding: false })
        }
      }
    })
  }
  ,

  async onApproveRefundTap() {
    const detail = this.data.detail
    if (!detail || this.data.reviewingRefund || !detail.canReviewRefund) return
    this.setData({ reviewingRefund: true })
    try {
      const res = await call('order', {
        action: 'merchantReviewRefund',
        merchantId: this.data.merchantId,
        orderId: this.data.orderId,
        decision: 'approve'
      }, { loading: true, loadingText: '审核通过中...' })
      if (res && res.code === 0) {
        wx.showToast({ title: '已审核通过', icon: 'success' })
        this.loadDetail()
      }
    } finally {
      this.setData({ reviewingRefund: false })
    }
  },

  onRejectRefundTap() {
    const detail = this.data.detail
    if (!detail || this.data.reviewingRefund || !detail.canReviewRefund) return
    wx.showModal({
      title: '驳回退款申请',
      editable: true,
      placeholderText: '请输入驳回原因',
      success: async (res) => {
        const reviewReason = String(res.content || '').trim()
        if (!res.confirm) return
        if (!reviewReason) {
          wx.showToast({ title: '请填写驳回原因', icon: 'none' })
          return
        }
        this.setData({ reviewingRefund: true })
        try {
          const resp = await call('order', {
            action: 'merchantReviewRefund',
            merchantId: this.data.merchantId,
            orderId: this.data.orderId,
            decision: 'reject',
            reviewReason
          }, { loading: true, loadingText: '提交中...' })
          if (resp && resp.code === 0) {
            wx.showToast({ title: '已驳回', icon: 'success' })
            this.loadDetail()
          }
        } finally {
          this.setData({ reviewingRefund: false })
        }
      }
    })
  },

  async onExecuteRefundTap() {
    const detail = this.data.detail
    if (!detail || this.data.executingRefund || !detail.canExecuteRefund) return
    this.setData({ executingRefund: true })
    try {
      const res = await call('order', {
        action: 'executeRefund',
        merchantId: this.data.merchantId,
        orderId: this.data.orderId
      }, { loading: true, loadingText: '退款执行中...' })
      if (res && res.code === 0) {
        wx.showToast({ title: '已发起退款', icon: 'success' })
        markDirty('merchant:dashboard', { merchantId: String(this.data.merchantId || '').trim() })
        this.loadDetail()
      }
    } finally {
      this.setData({ executingRefund: false })
    }
  }
})
