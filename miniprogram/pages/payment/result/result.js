const { safeDecodeURIComponent } = require('../../../utils/safe-string')

function normalizeText(value, fallback = '') {
  const text = String(value || '').trim()
  return text || fallback
}

function formatNow() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}

Page({
  data: {
    status: 'success',
    bizType: 'order',
    orderId: '',
    bookingId: '',
    amountText: '0.00',
    noText: '',
    itemName: '',
    paymentMethodText: '微信支付',
    createTimeText: '',
    retryPath: '',
    reasonText: '支付超时，请重试',
    solutionList: [
      '请检查微信支付余额或银行卡状态。',
      '网络不稳定，请切换 Wi-Fi 或移动网络后重试。',
      '返回订单页面重新提交。'
    ]
  },

  onLoad(options) {
    const status = normalizeText(options.status, 'success') === 'fail' ? 'fail' : 'success'
    const bizType = normalizeText(options.bizType, 'order') === 'booking' ? 'booking' : 'order'
    const amountText = normalizeText(options.amount, '0.00')
    const noText = normalizeText(options.no, '')
    const itemName = safeDecodeURIComponent(normalizeText(options.itemName, ''))
    const paymentMethodText = safeDecodeURIComponent(normalizeText(options.paymentMethodText, '微信支付'))
    const createTimeText = safeDecodeURIComponent(normalizeText(options.createTimeText, formatNow()))
    const retryPath = safeDecodeURIComponent(normalizeText(options.retryPath, ''))
    const reasonText = safeDecodeURIComponent(normalizeText(options.reasonText, '支付超时，请重试'))
    const orderId = normalizeText(options.orderId, '')
    const bookingId = normalizeText(options.bookingId, '')
    this.setData({
      status,
      bizType,
      orderId,
      bookingId,
      amountText,
      noText,
      itemName,
      paymentMethodText,
      createTimeText,
      retryPath,
      reasonText,
      solutionList: bizType === 'booking'
        ? [
            '请检查微信支付余额或银行卡状态。',
            '网络不稳定，请切换 Wi-Fi 或移动网络后重试。',
            '返回预约页面重新提交。'
          ]
        : this.data.solutionList
    })
    wx.setNavigationBarTitle({ title: status === 'fail' ? '支付失败' : '支付成功' })
  },

  onPrimaryTap() {
    if (this.data.status === 'fail') {
      if (this.data.retryPath) {
        wx.redirectTo({ url: this.data.retryPath })
        return
      }
      wx.navigateBack({ delta: 1 })
      return
    }
    // 优先进入本条订单/预约详情；无 id 时退回列表（兼容旧链接）
    if (this.data.bizType === 'booking' && this.data.bookingId) {
      wx.redirectTo({ url: `/pages/booking/detail/detail?id=${encodeURIComponent(this.data.bookingId)}` })
      return
    }
    if (this.data.bizType === 'order' && this.data.orderId) {
      wx.redirectTo({ url: `/pages/order/detail/detail?id=${encodeURIComponent(this.data.orderId)}` })
      return
    }
    wx.redirectTo({ url: '/pages/order/list/list' })
  },

  onSecondaryTap() {
    if (this.data.status === 'fail') {
      wx.navigateBack({ delta: 1 })
      return
    }
    wx.switchTab({ url: '/pages/index/index' })
  }
})
