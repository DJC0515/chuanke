const { call } = require('../../../../utils/request')
const { guardRole } = require('../../../../utils/role-guard')
const { fenToYuan } = require('../../../../utils/price')
const { resolveMerchantId } = require('../../../../utils/app-session')
const { markDirty } = require('../../../../utils/cache-dirty')
const { getMerchantStatusConfig, REFUND_STATUS } = require('../../../../utils/refund-status')

function formatDateTime(raw) {
  const s = String(raw || '').replace('T', ' ').slice(0, 19)
  return s || '-'
}

function maskPhone(phone) {
  const p = String(phone || '')
  if (!p) return '-'
  return p.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2')
}

Page({
  data: {
    merchantId: '',
    orderId: '',
    order: null,
    loading: true,
    loadFailed: false,
    submitting: false,
    refundAmountMode: 'full',
    rejectReason: '',
    partialAmountText: '',
    countdownText: ''
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const merchantId = resolveMerchantId(getApp(), options.merchantId)
    const orderId = String(options.id || '').trim()
    if (!merchantId || !orderId) { wx.showToast({ title: '参数缺失', icon: 'none' }); return }
    this.setData({ merchantId, orderId })
    this.loadOrder()
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    this.loadOrder()
  },

  onUnload() { if (this._timer) clearInterval(this._timer) },

  async loadOrder() {
    this.setData({ loading: true, loadFailed: false })
    try {
      const res = await call('order', {
        action: 'getMerchantOrderDetail',
        merchantId: this.data.merchantId,
        orderId: this.data.orderId
      }, { loading: true, loadingText: '加载中...' })
      if (res && res.code === 0) {
        const raw = res.data || {}
        const items = Array.isArray(raw.items) ? raw.items : []
        const refundApplyStatus = String(raw.refundApplyStatus || '')
        const config = getMerchantStatusConfig(refundApplyStatus)
        const order = {
          ...raw,
          items: items.map(it => ({
            name: it.name || '商品',
            quantity: it.quantity || 1,
            priceText: fenToYuan(it.price || 0),
            subtotalText: fenToYuan((it.price || 0) * (it.quantity || 1))
          })),
          statusLabel: config ? config.statusLabel : '待处理',
          isPending: refundApplyStatus === REFUND_STATUS.PENDING_REVIEW,
          isApproved: refundApplyStatus === REFUND_STATUS.APPROVED,
          isRejected: refundApplyStatus === REFUND_STATUS.REJECTED,
          totalText: fenToYuan(raw.totalAmount || 0),
          refundAmountText: Number(raw.refundRequestedAmount || 0) > 0 ? fenToYuan(raw.refundRequestedAmount || 0) : '',
          refundReason: raw.refundReason || '-',
          applyTimeText: formatDateTime(raw.refundApplyTime),
          reviewTimeText: formatDateTime(raw.refundReviewTime),
          rejectReason: raw.refundFailReason || raw.refundReviewRemark || '',
          buyerMaskedName: String(raw.buyerNickName || '买家').substring(0, 1) + '**',
          buyerMaskedPhone: maskPhone(raw.buyerPhone || ''),
          countdownText: '',
          config
        }
        this.setData({ order, loading: false })
        if (order.isPending && config && config.timeLimitHours) {
          this.startCountdown(raw.refundApplyTime, config.timeLimitHours)
        }
      } else {
        this.setData({ loading: false, loadFailed: true })
      }
    } catch (e) { this.setData({ loading: false, loadFailed: true }) }
  },

  startCountdown(applyTime, hours) {
    if (this._timer) clearInterval(this._timer)
    const applyMs = applyTime ? new Date(applyTime).getTime() : Date.now()
    const deadlineMs = applyMs + hours * 3600000
    this._timer = setInterval(() => {
      const remaining = Math.max(0, deadlineMs - Date.now())
      if (remaining <= 0) { this.setData({ 'order.countdownText': '已超时' }); clearInterval(this._timer); return }
      const h = Math.floor(remaining / 3600000)
      const m = Math.floor((remaining % 3600000) / 60000)
      const s = Math.floor((remaining % 60000) / 1000)
      this.setData({ 'order.countdownText': `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` })
    }, 1000)
  },

  onAmountModeChange(e) { this.setData({ refundAmountMode: e.currentTarget.dataset.mode }) },
  onRejectReasonInput(e) { this.setData({ rejectReason: e.detail.value }) },
  onPartialAmountInput(e) { this.setData({ partialAmountText: e.detail.value }) },

  async onSubmit() {
    const order = this.data.order
    if (!order || this.data.submitting) return
    const mode = this.data.refundAmountMode
    if (mode === 'reject') {
      const reason = this.data.rejectReason.trim()
      if (!reason) { wx.showToast({ title: '请填写处理意见', icon: 'none' }); return }
      this.setData({ submitting: true })
      try {
        const res = await call('order', {
          action: 'merchantReviewRefund', merchantId: this.data.merchantId,
          orderId: this.data.orderId, decision: 'reject', reviewReason: reason
        }, { loading: true, loadingText: '提交中...' })
        if (res && res.code === 0) {
          wx.showToast({ title: '已驳回', icon: 'success' })
          markDirty('merchant:dashboard', { merchantId: this.data.merchantId })
          markDirty('merchant:order:list', { merchantId: this.data.merchantId, kind: 'product', status: 'all' })
          wx.navigateBack()
        }
      } finally { this.setData({ submitting: false }) }
      return
    }

    const requestedAmountFen = Number(order.refundRequestedAmount || 0)
    let refundAmountFen = requestedAmountFen

    if (mode === 'partial') {
      const text = String(this.data.partialAmountText || '').trim()
      if (!text || !/^\d+(\.\d{1,2})?$/.test(text)) {
        wx.showToast({ title: '请输入正确的部分退款金额', icon: 'none' })
        return
      }
      refundAmountFen = Math.round(Number(text) * 100)
      if (refundAmountFen <= 0 || refundAmountFen > requestedAmountFen) {
        wx.showToast({ title: `退款金额需在 0.01~${fenToYuan(requestedAmountFen)} 之间`, icon: 'none' })
        return
      }
    }

    wx.showModal({
      title: mode === 'full' ? '同意全额退款' : '同意部分退款',
      content: mode === 'full'
        ? `确认同意全额退款 ¥${order.refundAmountText}？订单将被取消并原路退款。`
        : `确认同意部分退款 ¥${fenToYuan(refundAmountFen)}？将原路退回该金额。`,
      confirmText: '确认', cancelText: '取消',
      success: async (res) => {
        if (!res.confirm) return
        this.setData({ submitting: true })
        try {
          const resp = await call('order', {
            action: 'merchantReviewRefund', merchantId: this.data.merchantId,
            orderId: this.data.orderId, decision: 'approve',
            refundAmountFen: refundAmountFen
          }, { loading: true, loadingText: '处理中...' })
          if (resp && resp.code === 0) {
            const msg = resp.data && resp.data.isPartial
              ? `已同意部分退款 ${fenToYuan(refundAmountFen)}元`
              : '已同意退款，订单已取消'
            wx.showToast({ title: msg, icon: 'success' })
            markDirty('merchant:dashboard', { merchantId: this.data.merchantId })
            markDirty('merchant:order:list', { merchantId: this.data.merchantId, kind: 'product', status: 'all' })
            wx.navigateBack()
          }
        } finally { this.setData({ submitting: false }) }
      }
    })
  },

  onRetryTap() { this.loadOrder() }
})
