const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { guardRole } = require('../../../utils/role-guard')
const { markDirty } = require('../../../utils/cache-dirty')

const STATUS_TEXT_MAP = {
  unpaid: '待支付',
  pending_confirm: '待确认',
  confirmed: '已确认',
  pending_completion: '待买家确认',
  completed: '已完成',
  cancelled: '已取消',
  refunded: '已退款'
}

const STATUS_CLASS_MAP = {
  unpaid: 'status-unpaid',
  pending_confirm: 'status-pending',
  confirmed: 'status-confirmed',
  pending_completion: 'status-pending',
  completed: 'status-completed',
  cancelled: 'status-cancelled',
  refunded: 'status-refunded'
}

Page({
  data: {
    merchantId: '',
    bookingId: '',
    detail: null,
    loadingDetail: false,
    loadFailed: false,
    refunding: false,
    actionSubmitting: false
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const merchantId = options.merchantId || ''
    const bookingId = options.id || ''
    if (!merchantId || !bookingId) {
      wx.showToast({ title: '参数缺失', icon: 'none' })
      return
    }
    this.setData({ merchantId, bookingId })
    this.loadDetail()
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    this.loadDetail()
  },

  async loadDetail() {
    this.setData({ loadingDetail: true, loadFailed: false })
    try {
      const res = await call('booking', {
        action: 'getMerchantBookingDetail',
        merchantId: this.data.merchantId,
        bookingId: this.data.bookingId
      }, { loading: true, loadingText: '加载中...' })

      if (res && res.code === 0) {
        const raw = res.data || {}
        const slot = raw.bookingSlot || {}
        const rawBuyer = raw.buyer || {}
        const rawLogs = Array.isArray(raw.operationLogs) ? raw.operationLogs : []
        const ps = String(raw.paymentStatus || '')
        const st = String(raw.status || '')
        const pm = String(raw.paymentMethod || 'wechat')
        const canMerchantRefund =
          ps === 'paid' && !['cancelled', 'refunded'].includes(st) && pm === 'wechat'
        this.setData({
          detail: {
            ...raw,
            bookingSlot: slot,
            buyer: rawBuyer,
            operationLogs: rawLogs,
            buyerMasked: String(rawBuyer.openidMasked || '-'),
            bookingSlotText: `${String(slot.start || '--:--')}-${String(slot.end || '--:--')}`,
            serviceName: String(raw.serviceName || '未知服务'),
            statusText: STATUS_TEXT_MAP[raw.status] || raw.status || '未知状态',
            statusClass: STATUS_CLASS_MAP[raw.status] || 'status-default',
            priceText: fenToYuan(raw.price || 0),
            paymentMethodText: '微信支付',
            paymentStatusText: raw.paymentStatus === 'paid' ? '已支付' : (raw.paymentStatus === 'refund_processing' ? '退款处理中' : (raw.paymentStatus === 'refunded' ? '已退款' : '未支付')),
            canMerchantRefund,
            canConfirm: st === 'pending_confirm',
            canReject: st === 'pending_confirm',
            canComplete: st === 'confirmed'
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
    if (!this.data.merchantId || !this.data.bookingId || this.data.loadingDetail) return
    this.loadDetail()
  },

  onCopyBookingNoTap() {
    const detail = this.data.detail
    const bookingNo = String((detail && detail.bookingNo) || '')
    if (!bookingNo) {
      wx.showToast({ title: '当前预约无编号', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: bookingNo,
      success: () => {
        wx.showToast({ title: '预约编号已复制', icon: 'success' })
      }
    })
  },

  /** 确认预约 */
  async onConfirmTap() {
    if (this.data.actionSubmitting) return
    wx.showModal({
      title: '确认预约',
      content: '确认后预约将进入「已确认」状态，是否继续？',
      confirmText: '确认',
      cancelText: '取消',
      success: async (res) => {
        if (!res.confirm) return
        this.setData({ actionSubmitting: true })
        try {
          await this.updateBooking('confirm')
        } finally {
          this.setData({ actionSubmitting: false })
        }
      }
    })
  },

  /** 拒绝预约 */
  onRejectTap() {
    if (this.data.actionSubmitting) return
    wx.showModal({
      title: '拒绝预约',
      editable: true,
      placeholderText: '请输入拒绝原因（必填）',
      success: async (res) => {
        const reason = String(res.content || '').trim()
        if (!res.confirm) return
        if (!reason) {
          wx.showToast({ title: '请填写拒绝原因', icon: 'none' })
          return
        }
        this.setData({ actionSubmitting: true })
        try {
          await this.updateBooking('reject', { reason })
        } finally {
          this.setData({ actionSubmitting: false })
        }
      }
    })
  },

  /** 标记完成 */
  async onCompleteTap() {
    if (this.data.actionSubmitting) return
    wx.showModal({
      title: '通知买家确认完成',
      content: '将通知买家确认服务是否已完成，买家确认后订单才会标记为完成。是否继续？',
      confirmText: '确认',
      cancelText: '取消',
      success: async (res) => {
        if (!res.confirm) return
        this.setData({ actionSubmitting: true })
        try {
          await this.updateBooking('complete')
        } finally {
          this.setData({ actionSubmitting: false })
        }
      }
    })
  },

  async updateBooking(action, extraData = {}) {
    try {
      const res = await call('booking', {
        action,
        bookingId: this.data.bookingId,
        merchantId: this.data.merchantId,
        ...extraData
      }, { loading: true, loadingText: '处理中...' })
      if (res && res.code === 0) {
        wx.showToast({ title: '操作成功', icon: 'success' })
        markDirty('merchant:dashboard', { merchantId: String(this.data.merchantId || '').trim() })
        markDirty('merchant:booking:list', { merchantId: String(this.data.merchantId || '').trim(), status: 'all' })
        this.loadDetail()
      } else {
        wx.showToast({ title: (res && res.message) || '操作失败', icon: 'none' })
      }
    } catch (e) {
      wx.showToast({ title: (e && e.message) || '网络异常', icon: 'none' })
    }
  },

  onRefundTap() {
    const detail = this.data.detail
    if (!detail || this.data.refunding) return
    if (!detail.canMerchantRefund) {
      wx.showToast({ title: '当前预约不可发起退款', icon: 'none' })
      return
    }
    wx.showModal({
      title: '预约退款',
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
          const resp = await call('booking', {
            action: 'refund',
            merchantId: this.data.merchantId,
            bookingId: this.data.bookingId,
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
})
