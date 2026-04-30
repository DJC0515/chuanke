const { call } = require('../../../../utils/request')
const { guardRole } = require('../../../../utils/role-guard')
const { fenToYuan } = require('../../../../utils/price')
const { REFUND_STATUS, getAdminStatusConfig } = require('../../../../utils/refund-status')

function formatTime(raw) {
  const s = String(raw || '').replace('T', ' ').slice(0, 19)
  return s || '-'
}

Page({
  data: {
    orderId: '',
    order: null,
    loading: true,
    loadFailed: false,
    arbitrating: false
  },

  onLoad(options) {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    const orderId = String(options.orderId || '').trim()
    if (!orderId) { wx.showToast({ title: '参数缺失', icon: 'none' }); return }
    this.setData({ orderId })
    this.loadOrder()
  },

  onShow() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    this.loadOrder()
  },

  async loadOrder() {
    this.setData({ loading: true, loadFailed: false })
    try {
      const res = await call('refund', {
        action: 'getRefundStatus',
        orderId: this.data.orderId
      })
      if (res && res.code === 0) {
        const raw = res.data || {}
        const config = getAdminStatusConfig(raw.refundApplyStatus)
        const now = Date.now()
        const deadlineMs = raw.refundArbitrationDeadline ? new Date(raw.refundArbitrationDeadline).getTime() : 0
        const hoursRemaining = deadlineMs ? Math.max(0, (deadlineMs - now) / 3600000) : null
        const isUrgent = hoursRemaining != null && hoursRemaining < 2

        this.setData({
          order: {
            ...raw,
            statusConfig: config,
            isUrgent,
            isPending: raw.refundApplyStatus === REFUND_STATUS.PLATFORM_ARBITRATION,
            hoursRemaining: hoursRemaining != null ? hoursRemaining.toFixed(1) : '--',
            refundAmountText: Number(raw.refundRequestedAmount || 0) > 0 ? fenToYuan(raw.refundRequestedAmount || 0) : '',
            refundReasonText: raw.refundReason || '-',
            applyTimeText: formatTime(raw.refundApplyTime),
            arbitrationTimeText: formatTime(raw.refundArbitrationTime),
            deadlineText: raw.refundArbitrationDeadline ? formatTime(raw.refundArbitrationDeadline) : '',
            arbitrationReasonText: raw.refundArbitrationReason || '-',
            resultText: raw.refundArbitrationResult === 'approve_user' ? '支持买家退款'
              : (raw.refundArbitrationResult === 'approve_merchant' ? '驳回买家申请' : '')
          },
          loading: false
        })
      } else {
        this.setData({ loading: false, loadFailed: true })
      }
    } catch (e) {
      this.setData({ loading: false, loadFailed: true })
    }
  },

  async onApproveUserTap() {
    await this.doArbitrate('approve_user')
  },

  async onApproveMerchantTap() {
    await this.doArbitrate('approve_merchant')
  },

  async doArbitrate(decision) {
    if (this.data.arbitrating) return
    const label = decision === 'approve_user' ? '支持买家退款' : '驳回买家申请'
    wx.showModal({
      title: '确认仲裁',
      content: `确定${label}？`,
      success: async (res) => {
        if (!res.confirm) return
        this.setData({ arbitrating: true })
        try {
          const resp = await call('refund', {
            action: 'adminArbitrate',
            orderId: this.data.orderId,
            decision
          }, { loading: true, loadingText: '提交中...' })
          if (resp && resp.code === 0) {
            wx.showToast({ title: '仲裁已完成', icon: 'success' })
            this.loadOrder()
          } else {
            wx.showToast({ title: resp?.message || '操作失败', icon: 'none' })
          }
        } finally { this.setData({ arbitrating: false }) }
      }
    })
  },

  onRetryTap() { this.loadOrder() }
})
