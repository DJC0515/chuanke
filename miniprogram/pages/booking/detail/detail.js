const { call } = require('../../../utils/request')
const { handleCancelApiResult } = require('../../../utils/cancelBizFeedback')
const { fenToYuan } = require('../../../utils/price')
const { isUserManagingMerchant } = require('../../../utils/merchant-context')
const { ensureOpenidOrLogin } = require('../../../utils/app-session')

const STATUS_TEXT_MAP = {
  unpaid: '待支付',
  pending_confirm: '待确认',
  confirmed: '待服务',
  pending_completion: '待确认完成',
  completed: '已完成',
  cancelled: '已取消',
  refunded: '已退款'
}

const STATUS_CLASS_MAP = {
  unpaid: 'status-unpaid',
  pending_confirm: 'status-pending',
  confirmed: 'status-confirmed',
  completed: 'status-completed',
  cancelled: 'status-cancelled',
  refunded: 'status-refunded'
}

/** 解析服务端时间为本地毫秒时间戳 */
function parseServerTimeMs(raw) {
  if (raw == null || raw === '') return NaN
  const s = String(raw).trim()
  if (!s) return NaN
  let ms = Date.parse(s)
  if (Number.isFinite(ms)) return ms
  ms = Date.parse(s.replace(/-/g, '/'))
  if (Number.isFinite(ms)) return ms
  return NaN
}

/** 展示为 YYYY-MM-DD HH:mm（本地时区） */
function formatDateTime(raw) {
  const text = String(raw || '').trim()
  if (!text) return '-'
  const ts = parseServerTimeMs(raw)
  if (!Number.isFinite(ts)) return text
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}

Page({
  data: {
    detail: null,
    bookingId: '',
    submitting: false,
    paySubmitting: false,
    confirmingCompletion: false,
    loadingDetail: false,
    loadFailed: false,
    cancelDialogVisible: false,
    copyLabel: '复制编号',
    copyTimer: null
  },

  onUnload() {
    if (this.data.copyTimer) {
      clearTimeout(this.data.copyTimer)
    }
  },

  onLoad(options) {
    const bookingId = options.id || ''
    if (!bookingId) {
      wx.showToast({ title: '预约ID缺失', icon: 'none' })
      return
    }
    this.setData({ bookingId })
    this.loadDetail(bookingId)
  },

  onShow() {
    const bookingId = this.data.bookingId
    if (bookingId) this.loadDetail(bookingId)
  },

  async loadDetail(bookingId) {
    this.setData({ loadingDetail: true, loadFailed: false })
    try {
      const res = await call('booking', { action: 'getDetail', bookingId }, { loading: true, loadingText: '加载详情中...' })
      if (res && res.code === 0) {
        const raw = res.data || {}
        const slot = raw.bookingSlot || {}
        const remarkStr = String(raw.remark || '').trim()
        const ps = raw.paymentStatus || 'unpaid'
        const st = raw.status || ''
        const paymentMethodText = '微信支付'
        let paymentBracket = '未支付'
        let paymentLineClass = 'pay-line--unpaid'
        if (ps === 'paid') {
          paymentBracket = '已支付'
          paymentLineClass = 'pay-line--paid'
        } else if (ps === 'refund_processing') {
          paymentBracket = '退款处理中'
          paymentLineClass = 'pay-line--refund'
        } else if (ps === 'refunded') {
          paymentBracket = '已退款'
          paymentLineClass = 'pay-line--refund'
        }

        const canCancel = ['unpaid', 'pending_confirm'].includes(st)
        const merchantId = String(raw.merchantId || '').trim()

        this.setData({
          detail: {
            ...raw,
            bookingSlot: slot,
            bookingSlotText: `${String(slot.start || '--')}-${String(slot.end || '--')}`,
            serviceName: String(raw.serviceName || '未知服务'),
            merchantName: String(raw.merchantName || '未知店铺'),
            merchantId,
            priceText: fenToYuan(raw.price || 0),
            statusText: STATUS_TEXT_MAP[st] || st || '未知状态',
            statusClass: STATUS_CLASS_MAP[st] || 'status-default',
            canCancel,
            paymentMethodText,
            paymentStatusText: ps === 'paid' ? '已支付' : (ps === 'refund_processing' ? '退款处理中' : (ps === 'refunded' ? '已退款' : '未支付')),
            paymentLineText: `${paymentMethodText}（${paymentBracket}）`,
            paymentLineClass,
            showRemarkRow: !!remarkStr,
            remarkDisplay: remarkStr || '-',
            createTimeText: formatDateTime(raw.createTime),
            updateTimeText: formatDateTime(raw.updateTime),
            cancelTimeText: raw.cancelTime ? formatDateTime(raw.cancelTime) : '',
            merchantConfirmTimeText: raw.merchantConfirmTime ? formatDateTime(raw.merchantConfirmTime) : '',
            completeTimeText: raw.completeTime ? formatDateTime(raw.completeTime) : '',
            timeline: this.buildTimeline(raw),
            showPayBtn: st === 'unpaid' && raw.paymentMethod === 'wechat',
            showCancelBtn: canCancel,
            showContactBtn: st === 'confirmed' || st === 'pending_confirm',
            showRebookBtn: st === 'completed' || st === 'cancelled',
            showConfirmCompletionBtn: st === 'pending_completion'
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
    const bookingId = this.data.bookingId
    if (!bookingId || this.data.loadingDetail) return
    this.loadDetail(bookingId)
  },

  /**
   * 状态时间线：done=已完成，current=当前进度（绿色强调），todo=未发生（置灰）
   */
  buildTimeline(detail) {
    const fmt = (t) => (t ? formatDateTime(t) : '')
    const st = detail.status || ''

    if (st === 'cancelled') {
      return [
        { phase: 'done', title: '预约创建', timeText: fmt(detail.createTime) },
        { phase: 'done', title: '预约已取消', timeText: detail.cancelTime ? fmt(detail.cancelTime) : '-' }
      ]
    }

    if (st === 'unpaid') {
      return [
        { phase: 'done', title: '预约创建', timeText: fmt(detail.createTime) },
        { phase: 'current', title: '待支付', timeText: '请尽快完成支付' },
        { phase: 'todo', title: '待店铺确认', timeText: '待处理' },
        { phase: 'todo', title: '服务已完成', timeText: '待处理' }
      ]
    }

    if (st === 'pending_confirm') {
      return [
        { phase: 'done', title: '预约创建', timeText: fmt(detail.createTime) },
        { phase: 'done', title: '已支付', timeText: fmt(detail.updateTime) },
        { phase: 'current', title: '待店铺确认', timeText: '等待店铺处理' },
        { phase: 'todo', title: '服务已完成', timeText: '待处理' }
      ]
    }

    if (st === 'confirmed') {
      return [
        { phase: 'done', title: '预约创建', timeText: fmt(detail.createTime) },
        { phase: 'done', title: '店铺已确认', timeText: detail.merchantConfirmTime ? fmt(detail.merchantConfirmTime) : '-' },
        { phase: 'current', title: '待服务', timeText: '请按预约时间到店' },
        { phase: 'todo', title: '服务已完成', timeText: '待处理' }
      ]
    }

    if (st === 'completed') {
      return [
        { phase: 'done', title: '预约创建', timeText: fmt(detail.createTime) },
        { phase: 'done', title: '店铺已确认', timeText: detail.merchantConfirmTime ? fmt(detail.merchantConfirmTime) : '-' },
        { phase: 'done', title: '服务已完成', timeText: detail.completeTime ? fmt(detail.completeTime) : '-' }
      ]
    }

    return [
      { phase: 'done', title: '预约创建', timeText: fmt(detail.createTime) }
    ]
  },

  onMerchantTap() {
    const d = this.data.detail
    if (!d || !d.merchantId) {
      wx.showToast({ title: '暂无店铺信息', icon: 'none' })
      return
    }
    const name = encodeURIComponent(String(d.merchantName || '店铺主页'))
    wx.navigateTo({
      url: `/pages/shop/detail/detail?merchantId=${d.merchantId}&merchantName=${name}`
    })
  },

  /** 联系店铺：进入与该店私信，非小程序平台客服 */
  async onContactTap() {
    const d = this.data.detail
    if (!d) return
    const merchantId = String(d.merchantId || '').trim()
    if (!merchantId) {
      wx.showToast({ title: '暂无店铺信息', icon: 'none' })
      return
    }
    const app = getApp()
    if (isUserManagingMerchant(app, merchantId)) {
      wx.showToast({
        title: '这是您管理的店铺，请用买家账号联系；无法与自己私聊',
        icon: 'none',
        duration: 3200
      })
      return
    }
    const ok = await ensureOpenidOrLogin(app)
    if (!ok) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      return
    }
    const shopLabel = String(d.merchantName || '').trim()
    let chatUrl = `/pages/message/chat/chat?merchantId=${encodeURIComponent(merchantId)}`
    if (shopLabel) chatUrl += `&merchantName=${encodeURIComponent(shopLabel)}`
    wx.navigateTo({ url: chatUrl })
  },

  onRebookTap() {
    const sid = String((this.data.detail && this.data.detail.serviceId) || '')
    if (!sid) {
      wx.showToast({ title: '缺少服务信息', icon: 'none' })
      return
    }
    wx.navigateTo({ url: `/pages/service/detail/detail?id=${sid}` })
  },

  async onPayTap() {
    if (this.data.paySubmitting) return
    const bookingId = this.data.bookingId
    const d = this.data.detail
    if (!bookingId || !d || d.status !== 'unpaid') return
    this.setData({ paySubmitting: true })
    try {
      const res = await call('booking', {
        action: 'confirmMockPayment',
        bookingId: d._id
      }, { loading: true, loadingText: '支付处理中...' })
      if (res && res.code === 0) {
        wx.showToast({ title: '支付成功', icon: 'success' })
        this.loadDetail(bookingId)
      } else {
        wx.showToast({ title: (res && res.message) || '支付失败', icon: 'none' })
      }
    } catch (e) {
      wx.showToast({ title: (e && e.message) || '网络异常', icon: 'none' })
    } finally {
      this.setData({ paySubmitting: false })
    }
  },

  onCancelTap() {
    const bookingId = this.data.bookingId
    if (!bookingId || this.data.submitting) return
    this.setData({ cancelDialogVisible: true })
  },

  onCancelDialogConfirm() {
    this.setData({ cancelDialogVisible: false })
    this.performCancelBooking()
  },

  onCancelDialogCancel() {
    this.setData({ cancelDialogVisible: false })
  },

  onCancelDialogClose(e) {
    const action = e.detail
    if (action !== 'confirm') {
      this.onCancelDialogCancel()
    }
  },

  async performCancelBooking() {
    const bookingId = this.data.bookingId
    if (!bookingId || this.data.submitting) return
    this.setData({ submitting: true })
    try {
      const cancelRes = await call('booking', {
        action: 'cancel',
        bookingId,
        reason: '用户取消'
      }, { loading: true, loadingText: '取消预约中...', showError: false })

      handleCancelApiResult(cancelRes, {
        okToast: '预约已取消',
        onOk: () => this.loadDetail(bookingId),
        refundFailTitle: '暂时无法取消预约',
        refundFailFallback: '退款未能完成，预约仍保持原状态。请稍后再试或联系客服。'
      })
    } finally {
      this.setData({ submitting: false })
    }
  },

  /** 买家确认服务完成 */
  async onConfirmCompletionTap() {
    const bookingId = this.data.bookingId
    if (!bookingId || this.data.confirmingCompletion) return
    wx.showModal({
      title: '确认服务完成',
      content: '确认本次服务已完成？确认后订单将变为已完成状态。',
      confirmText: '确认完成',
      cancelText: '再等等',
      success: async (res) => {
        if (!res.confirm) return
        this.setData({ confirmingCompletion: true })
        try {
          const resp = await call('booking', { action: 'confirmCompletion', bookingId }, { loading: true, loadingText: '确认中...' })
          if (resp && resp.code === 0) {
            wx.showToast({ title: '服务已完成', icon: 'success' })
            this.loadDetail(bookingId)
          } else {
            wx.showToast({ title: (resp && resp.message) || '操作失败', icon: 'none' })
          }
        } catch (e) {
          wx.showToast({ title: '网络异常', icon: 'none' })
        } finally {
          this.setData({ confirmingCompletion: false })
        }
      }
    })
  },

  onCopyBookingNoTap() {
    const detail = this.data.detail
    const bookingNo = String((detail && detail.bookingNo) || '')
    if (!bookingNo) {
      wx.showToast({ title: '当前预约无编号', icon: 'none' })
      return
    }
    if (this.data.copyTimer) {
      clearTimeout(this.data.copyTimer)
    }
    wx.setClipboardData({
      data: bookingNo,
      success: () => {
        wx.showToast({ title: '已复制', icon: 'success' })
        this.setData({ copyLabel: '已复制' })
        const t = setTimeout(() => {
          this.setData({ copyLabel: '复制编号', copyTimer: null })
        }, 2000)
        this.setData({ copyTimer: t })
      }
    })
  }
})
