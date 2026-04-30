const { call } = require('../../../utils/request')
const { handleCancelApiResult } = require('../../../utils/cancelBizFeedback')
const { fenToYuan } = require('../../../utils/price')
const { isUserManagingMerchant } = require('../../../utils/merchant-context')
const { ensureOpenidOrLogin } = require('../../../utils/app-session')
const { markDirty, consumeDirty } = require('../../../utils/cache-dirty')
const { getUserStatusConfig, getUserStatusLabel, getUserStatusColor, REFUND_STATUS } = require('../../../utils/refund-status')

const STATUS_TEXT_MAP = {
  unpaid: '待支付',
  pending_prepare: '待备货',
  pending_pickup: '待自提',
  completed: '已完成',
  cancelled: '已取消',
  refunded: '已退款'
}

const STATUS_CLASS_MAP = {
  unpaid: 'status-unpaid',
  pending_prepare: 'status-prepare',
  pending_pickup: 'status-pending',
  completed: 'status-completed',
  cancelled: 'status-cancelled',
  refunded: 'status-refunded'
}

const QR_STATUS_MAP = {
  pending_prepare: { text: '商户备货完成后可核销', className: 'qr-status--inactive' },
  pending_pickup: { text: '当前可核销', className: 'qr-status--active' },
  completed: { text: '订单已核销，二维码已失效', className: 'qr-status--inactive' },
  cancelled: { text: '订单已取消，二维码已失效', className: 'qr-status--inactive' },
  refunded: { text: '订单已退款，二维码已失效', className: 'qr-status--inactive' },
  unpaid: { text: '订单未完成履约，暂不可核销', className: 'qr-status--inactive' }
}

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
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`
}

function formatShortDateTime(raw) {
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

function toFenByYuanText(text) {
  const raw = String(text || '').trim()
  if (!raw) return NaN
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN
  return Math.round(Number(raw) * 100)
}

function askInputModal({ title, placeholderText }) {
  return new Promise((resolve) => {
    wx.showModal({
      title: String(title || ''),
      editable: true,
      placeholderText: String(placeholderText || ''),
      success: (res) => {
        if (!res.confirm) { resolve(null); return }
        resolve(String(res.content || '').trim())
      },
      fail: () => resolve(null)
    })
  })
}

function resolveStepIndex(status) {
  if (status === 'completed') return 3
  if (status === 'pending_pickup') return 2
  if (status === 'pending_prepare') return 1
  if (status === 'unpaid') return 0
  if (status === 'cancelled' || status === 'refunded') return 0
  return 0
}

Page({
  data: {
    orderId: '',
    detail: null,
    submitting: false,
    loadingDetail: false,
    loadFailed: false,
    cancelDialogVisible: false,
    refunding: false,
    stepLabels: ['下单', '备货完成', '待自提', '完成'],
    refundTimeline: [],
    refundCountdown: ''
  },

  onLoad(options) {
    const orderId = options.id || ''
    if (!orderId) {
      wx.showToast({ title: '订单ID缺失', icon: 'none' })
      return
    }
    this.setData({ orderId })
    this.loadDetail(orderId)
  },

  onShow() {
    const orderId = this.data.orderId
    if (!orderId) return
    // 每次回到此页都强制刷新
    this.loadDetail(orderId)
  },

  async loadDetail(orderId) {
    this.setData({ loadingDetail: true, loadFailed: false })
    try {
      const res = await call('order', { action: 'getDetail', orderId }, { loading: true, loadingText: '加载中...' })
      if (res && res.code === 0) {
        const raw = res.data || {}
        const rawItems = Array.isArray(raw.items) ? raw.items : []
        const firstItem = rawItems[0] || {}
        const rawBuyer = raw.buyer || {}
        const rawLogs = Array.isArray(raw.operationLogs) ? raw.operationLogs : []
        const itemCount = Number(firstItem.quantity || firstItem.count || 1) || 1
        const refundedAmount = Array.isArray(raw.partialRefunds)
          ? raw.partialRefunds.reduce((sum, row) => {
            const status = String(row && row.status || '').toLowerCase()
            if (['failed', 'cancelled', 'rejected'].includes(status)) return sum
            return sum + Number(row && row.refundAmount || 0)
          }, 0)
          : 0
        const totalAmount = Number(raw.totalAmount || 0)
        const remainingRefundAmount = Math.max(0, totalAmount - refundedAmount)
        const refundApplyStatus = String(raw.refundApplyStatus || '').trim()
        const statusConfig = getUserStatusConfig(refundApplyStatus)

        const canApplyRefund =
          ['paid', 'partial_refunded'].includes(String(raw.paymentStatus || '')) &&
          ['pending_prepare', 'pending_pickup'].includes(String(raw.status || '')) &&
          remainingRefundAmount > 0 &&
          (refundApplyStatus === '' || refundApplyStatus === REFUND_STATUS.REJECTED ||
           refundApplyStatus === REFUND_STATUS.FAILED || refundApplyStatus === REFUND_STATUS.USER_CANCELLED)
        const isDirectRefund = canApplyRefund && String(raw.status || '') === 'pending_prepare'

        const firstItemTotalAmount = Number(firstItem.totalAmount || firstItem.amount || 0)
        const firstItemPrice = firstItemTotalAmount > 0
          ? fenToYuan(firstItemTotalAmount)
          : fenToYuan(Math.round((Number(raw.totalAmount || 0) - Number(raw.deliveryFee || 0)) / itemCount))
        const itemSubtotalText = fenToYuan(Math.max(Number(raw.totalAmount || 0) - Number(raw.deliveryFee || 0), 0))
        const stepActiveIndex = resolveStepIndex(raw.status)
        const stepAllDone = raw.status === 'completed'

        const statusLabel = statusConfig ? statusConfig.label : (STATUS_TEXT_MAP[raw.status] || raw.status || '未知状态')
        const statusColor = statusConfig ? statusConfig.color : '#9098a3'
        const statusPillClass = statusConfig ? statusConfig.pillClass : 'status-default'
        const primaryBtn = statusConfig ? statusConfig.primaryBtn : null
        const secondaryBtn = statusConfig ? statusConfig.secondaryBtn : null
        const tipText = statusConfig ? statusConfig.tipText : ''
        const statusText = STATUS_TEXT_MAP[raw.status] || raw.status || '未知状态'

        const refundTimeline = buildRefundTimeline(raw, refundApplyStatus)

        this.setData({
          detail: {
            ...raw,
            items: rawItems,
            buyer: rawBuyer,
            operationLogs: rawLogs,
            itemName: String(firstItem.name || '未知商品'),
            itemImage: String(firstItem.image || firstItem.coverImage || 'https://dummyimage.com/200x200/f1f2f5/a1a9b5&text=goods'),
            itemSkuText: String(firstItem.skuText || firstItem.specText || firstItem.spec || '标准款'),
            itemCount,
            itemPriceText: firstItemPrice,
            itemSubtotalText,
            buyerMasked: String(rawBuyer.openidMasked || '-'),
            statusLabel: statusLabel,
            statusColor: statusColor,
            statusPillClass: statusPillClass,
            statusText: statusText,
            primaryBtn: primaryBtn,
            secondaryBtn: secondaryBtn,
            tipText: tipText,
            canCancel: !refundApplyStatus && ['unpaid', 'pending_pickup', 'pending_prepare'].includes(raw.status),
            totalText: fenToYuan(raw.totalAmount || 0),
            deliveryFeeText: fenToYuan(raw.deliveryFee || 0),
            deliveryTypeText: raw.deliveryType === 'delivery' ? '校内配送' : '到店自提',
            paymentMethodText: '微信支付',
            paymentStatusText: String(raw.paymentStatus || ''),
            createTimeText: formatDateTime(raw.createTime),
            updateTimeText: formatDateTime(raw.updateTime),
            expectedPickupTimeText: formatShortDateTime(raw.expectedPickupTime || raw.estimatedPickupTime || raw.updateTime || raw.createTime),
            pickupTimeText: raw.pickupTime ? formatDateTime(raw.pickupTime) : '',
            statusTagText: statusLabel,
            statusClass: STATUS_CLASS_MAP[raw.status] || 'status-default',
            refundReason: raw.refundReason || '',
            stepActiveIndex: refundApplyStatus ? 0 : stepActiveIndex,
            stepAllDone: refundApplyStatus ? false : stepAllDone,
            qrStatusText: (QR_STATUS_MAP[raw.status] || { text: '暂不可核销' }).text,
            qrStatusClass: (QR_STATUS_MAP[raw.status] || { className: 'qr-status--inactive' }).className,
            canApplyRefund,
            isDirectRefund,
            refundApplyStatus,
            refundedAmountText: fenToYuan(refundedAmount),
            remainingRefundAmountFen: remainingRefundAmount,
            remainingRefundAmountText: fenToYuan(remainingRefundAmount),
            refundRequestedAmountText: Number(raw.refundRequestedAmount || 0) > 0 ? fenToYuan(raw.refundRequestedAmount || 0) : '',
            refundAmountText: Number(raw.refundAmount || 0) > 0 ? fenToYuan(raw.refundAmount || 0) : '',
            refundDeductionFeeText: Number(raw.refundDeductionFee || 0) > 0 ? fenToYuan(raw.refundDeductionFee || 0) : '',
            refundApplyTimeText: raw.refundApplyTime ? formatDateTime(raw.refundApplyTime) : '',
            refundReviewTimeText: raw.refundReviewTime ? formatDateTime(raw.refundReviewTime) : '',
            refundReviewRemark: String(raw.refundReviewRemark || '').trim(),
            refundFailReason: String(raw.refundFailReason || '').trim(),
            refundArbitrationTimeText: raw.refundArbitrationTime ? formatDateTime(raw.refundArbitrationTime) : '',
            refundArbitrationDeadline: raw.refundArbitrationDeadline,
            refundArbitrationReason: String(raw.refundArbitrationReason || '').trim(),
            refundArbitrationResult: String(raw.refundArbitrationResult || '').trim(),
            showPrepareButton: !refundApplyStatus && raw.status === 'pending_prepare',
            refundTimeline: refundTimeline,
            refundCountdown: ''
          },
          loadFailed: false
        })
        // 更新倒计时
        this.updateRefundCountdown()
      } else {
        this.setData({ detail: null, loadFailed: true })
      }
    } catch (error) {
      this.setData({ detail: null, loadFailed: true })
    } finally {
      this.setData({ loadingDetail: false })
    }
  },

  updateRefundCountdown() {
    if (this._countdownTimer) clearInterval(this._countdownTimer)
    const detail = this.data.detail
    if (!detail || !detail.refundArbitrationDeadline) return
    const deadline = parseServerTimeMs(detail.refundArbitrationDeadline)
    if (!Number.isFinite(deadline)) return

    this._countdownTimer = setInterval(() => {
      const now = Date.now()
      const remaining = Math.max(0, deadline - now)
      if (remaining <= 0) {
        this.setData({ 'detail.refundCountdown': '已超时' })
        if (this._countdownTimer) clearInterval(this._countdownTimer)
        return
      }
      const h = Math.floor(remaining / 3600000)
      const m = Math.floor((remaining % 3600000) / 60000)
      const s = Math.floor((remaining % 60000) / 1000)
      this.setData({
        'detail.refundCountdown': `${h}时${String(m).padStart(2, '0')}分${String(s).padStart(2, '0')}秒`
      })
    }, 1000)
  },

  onUnload() {
    if (this._countdownTimer) clearInterval(this._countdownTimer)
  },

  onRetryTap() {
    const orderId = this.data.orderId
    if (!orderId || this.data.loadingDetail) return
    this.loadDetail(orderId)
  },

  onCancelTap() {
    const orderId = this.data.orderId
    const detail = this.data.detail
    if (!orderId || !detail || !detail.canCancel || this.data.submitting) return
    this.setData({ cancelDialogVisible: true })
  },

  onCancelDialogConfirm() {
    this.setData({ cancelDialogVisible: false })
    this.performCancelOrder()
  },

  onCancelDialogCancel() { this.setData({ cancelDialogVisible: false }) },

  onCancelDialogClose(e) {
    if (e.detail !== 'confirm') this.onCancelDialogCancel()
  },

  async performCancelOrder() {
    const orderId = this.data.orderId
    const detail = this.data.detail
    if (!orderId || !detail || !detail.canCancel || this.data.submitting) return
    this.setData({ submitting: true })
    try {
      const cancelRes = await call('order', {
        action: 'cancel', orderId, reason: '用户取消'
      }, { loading: true, loadingText: '取消订单中...', showError: false })
      handleCancelApiResult(cancelRes, {
        okToast: '订单已取消',
        onOk: () => this.loadDetail(orderId),
        refundFailTitle: '暂时无法取消订单',
        refundFailFallback: '退款未能完成，订单仍保持原状态。请稍后再试或联系客服。'
      })
    } finally { this.setData({ submitting: false }) }
  },

  onCopyPickupCodeTap() {
    const detail = this.data.detail
    const pickupCode = String((detail && detail.pickupCode) || '')
    if (!pickupCode) {
      wx.showToast({ title: '当前订单无核销码', icon: 'none' })
      return
    }
    wx.setClipboardData({ data: pickupCode, success: () => wx.showToast({ title: '核销码已复制', icon: 'success' }) })
  },

  onPreviewPickupQrTap() {
    const detail = this.data.detail
    const qr = String((detail && detail.pickupCodeQr) || '')
    if (!qr) { wx.showToast({ title: '二维码暂不可用', icon: 'none' }); return }
    wx.previewImage({ current: qr, urls: [qr] })
  },

  async onContactTap() {
    const detail = this.data.detail
    if (!detail) return
    const merchantId = String(detail.merchantId || '').trim()
    if (!merchantId) { wx.showToast({ title: '暂时无法联系卖家', icon: 'none' }); return }
    const app = getApp()
    if (isUserManagingMerchant(app, merchantId)) {
      wx.showToast({ title: '这是您管理的店铺，请用买家账号联系；无法与自己私聊', icon: 'none', duration: 3200 })
      return
    }
    const ok = await ensureOpenidOrLogin(app)
    if (!ok) { wx.showToast({ title: '请先登录', icon: 'none' }); return }
    const items = Array.isArray(detail.items) ? detail.items : []
    const first = items[0] || {}
    const productId = String(first.productId || '').trim()
    const shopLabel = String(detail.merchantName || '').trim()
    let url = `/pages/message/chat/chat?merchantId=${encodeURIComponent(merchantId)}`
    if (productId) url += `&productId=${encodeURIComponent(productId)}`
    if (shopLabel) url += `&merchantName=${encodeURIComponent(shopLabel)}`
    wx.navigateTo({ url })
  },

  // ============ 退款操作按钮 ============

  /** 主按钮 */
  onPrimaryActionTap() {
    const detail = this.data.detail
    if (!detail) return
    const primaryBtn = detail.primaryBtn
    if (primaryBtn && primaryBtn.action) {
      const actionMap = {
        withdrawRefund: () => this.onWithdrawRefundTap(),
        escalateToPlatform: () => this.onEscalateToPlatformTap(),
        reapplyRefund: () => this.onApplyRefundTap(),
        viewProgress: () => wx.showToast({ title: detail.statusLabel || '处理中', icon: 'none' }),
        viewDetail: () => wx.showToast({ title: detail.statusLabel || '已完成', icon: 'none' }),
        reorder: () => this.onRebuyTap(),
        contactService: () => this.goContactPage()
      }
      const handler = actionMap[primaryBtn.action]
      if (handler) { handler(); return }
    }
    if (detail.status === 'pending_pickup') {
      if (detail.pickupCodeQr) { this.onPreviewPickupQrTap(); return }
      this.onCopyPickupCodeTap(); return
    }
    if (detail.status === 'unpaid' && detail.canCancel) { this.onCancelTap(); return }
    wx.showToast({ title: '订单状态已更新', icon: 'none' })
  },

  /** 副按钮 */
  onSecondaryActionTap() {
    const detail = this.data.detail
    if (!detail) return
    const secondaryBtn = detail.secondaryBtn
    if (secondaryBtn && secondaryBtn.action === 'contactMerchant') {
      this.onContactTap()
      return
    }
    this.goContactPage()
  },

  goContactPage() {
    wx.navigateTo({ url: '/pages/support/contact/contact' })
  },

  /** 重新购买 — 跳转到商品详情页 */
  onRebuyTap() {
    const detail = this.data.detail
    if (!detail) return
    const items = Array.isArray(detail.items) ? detail.items : []
    const first = items[0] || {}
    const productId = String(first.productId || '').trim()
    if (!productId) {
      wx.showToast({ title: '商品信息异常，无法重新购买', icon: 'none' })
      return
    }
    wx.navigateTo({ url: `/pages/product/detail/detail?id=${encodeURIComponent(productId)}` })
  },

  /** 撤销退款申请 */
  async onWithdrawRefundTap() {
    const orderId = this.data.orderId
    const detail = this.data.detail
    if (!orderId || !detail || this.data.refunding) return

    wx.showModal({
      title: '撤销退款申请',
      content: '确定要撤销本次退款申请吗？撤销后可重新申请。',
      confirmText: '确认撤销',
      cancelText: '再想想',
      success: async (res) => {
        if (!res.confirm) return
        this.setData({ refunding: true })
        try {
          const resp = await call('order', {
            action: 'withdrawRefund',
            orderId
          }, { loading: true, loadingText: '撤销中...' })
          if (resp && resp.code === 0) {
            wx.showToast({ title: '已撤销', icon: 'success' })
            markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
            markDirty('order:detail', { orderId })
            const mId = String(detail.merchantId || '').trim()
            if (mId) {
              markDirty('merchant:dashboard', { merchantId: mId })
              markDirty('merchant:order:list', { merchantId: mId, kind: 'product', status: 'all' })
            }
            this.loadDetail(orderId)
          } else {
            wx.showToast({ title: resp?.message || '撤销失败', icon: 'none' })
          }
        } finally { this.setData({ refunding: false }) }
      }
    })
  },

  /** 申请平台介入 */
  async onEscalateToPlatformTap() {
    const orderId = this.data.orderId
    const detail = this.data.detail
    if (!orderId || !detail || this.data.refunding) return

    wx.showModal({
      title: '申请平台介入',
      editable: true,
      placeholderText: '请描述您的问题（选填）',
      confirmText: '提交',
      cancelText: '再想想',
      success: async (res) => {
        if (!res.confirm) return
        const remark = String(res.content || '').trim()
        this.setData({ refunding: true })
        try {
          const resp = await call('order', {
            action: 'escalateToPlatform',
            orderId,
            remark
          }, { loading: true, loadingText: '提交中...' })
          if (resp && resp.code === 0) {
            wx.showToast({ title: '已提交平台处理', icon: 'success', duration: 2500 })
            markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
            markDirty('order:detail', { orderId })
            const mId2 = String(detail.merchantId || '').trim()
            if (mId2) {
              markDirty('merchant:dashboard', { merchantId: mId2 })
              markDirty('merchant:order:list', { merchantId: mId2, kind: 'product', status: 'all' })
            }
            this.loadDetail(orderId)
          } else {
            wx.showToast({ title: resp?.message || '提交失败', icon: 'none' })
          }
        } finally { this.setData({ refunding: false }) }
      }
    })
  },

  /** 申请退款 */
  async onApplyRefundTap() {
    const detail = this.data.detail
    const orderId = this.data.orderId
    if (!detail || !orderId || this.data.refunding) return
    if (!detail.canApplyRefund) {
      wx.showToast({ title: '当前订单不可申请退款', icon: 'none' })
      return
    }

    // 备货前：直接退款取消订单（无需商户审核）
    if (detail.isDirectRefund) {
      wx.showModal({
        title: '确认退款',
        content: '商户尚未备货，退款将直接取消订单并原路退回，是否继续？',
        confirmText: '确认退款',
        cancelText: '再想想',
        success: async (res) => {
          if (!res.confirm) return
          this.setData({ refunding: true })
          try {
            const resp = await call('order', {
              action: 'createRefundApply', orderId,
              reason: '用户申请退款（备货前）',
              refundAmountFen: detail.remainingRefundAmountFen
            }, { loading: true, loadingText: '退款中...' })
            if (resp && resp.code === 0) {
              markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
              markDirty('order:detail', { orderId })
              this.loadDetail(orderId)
              if (typeof wx.vibrateShort === 'function') wx.vibrateShort({ type: 'medium' })
              wx.showModal({
                title: '已退款',
                content: `订单已取消，款项将原路退回`,
                showCancel: false,
                confirmText: '我知道了',
                success: () => {}
              })
            } else {
              wx.showToast({ title: resp?.message || '退款失败', icon: 'none' })
            }
          } finally { this.setData({ refunding: false }) }
        }
      })
      return
    }

    // 备货后：提交商户审核
    const reason = await askInputModal({ title: '申请退款', placeholderText: '请填写退款原因' })
    if (reason === null) return
    if (!reason) { wx.showToast({ title: '退款原因不能为空', icon: 'none' }); return }

    const amountMode = await new Promise((resolve) => {
      wx.showActionSheet({
        itemList: ['全额退款', '部分退款'],
        success: (res) => resolve(Number(res.tapIndex || 0)),
        fail: () => resolve(-1)
      })
    })
    if (amountMode < 0) return

    const remainingFen = Math.max(0, Number(detail.remainingRefundAmountFen || 0))
    let refundAmountFen = remainingFen
    if (amountMode === 1) {
      const amountText = await askInputModal({
        title: '部分退款金额（元）',
        placeholderText: `最多可退 ${detail.remainingRefundAmountText} 元`
      })
      if (amountText === null) return
      refundAmountFen = toFenByYuanText(amountText)
      if (!Number.isFinite(refundAmountFen) || refundAmountFen <= 0) {
        wx.showToast({ title: '请输入正确金额', icon: 'none' })
        return
      }
      if (refundAmountFen > remainingFen) {
        wx.showToast({ title: '超过剩余可退金额', icon: 'none' })
        return
      }
    }

    this.setData({ refunding: true })
    try {
      const res = await call('order', {
        action: 'createRefundApply', orderId, reason, refundAmountFen
      }, { loading: true, loadingText: '提交申请中...' })
      if (res && res.code === 0) {
        markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
        markDirty('order:detail', { orderId })
        const merchantId = String(detail.merchantId || '').trim()
        if (merchantId) {
          markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'all' })
          markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'refund_pending_review' })
          markDirty('merchant:dashboard', { merchantId })
        }
        this.loadDetail(orderId)
        if (typeof wx.vibrateShort === 'function') wx.vibrateShort({ type: 'medium' })
        wx.showModal({
          title: '申请成功',
          content: `退款申请已提交\n申请金额：${fenToYuan(refundAmountFen)}元\n\n等待商户审核处理`,
          showCancel: false,
          confirmText: '我知道了',
          success: () => {}
        })
      } else {
        wx.showToast({ title: res?.message || '申请失败', icon: 'none', duration: 2000 })
      }
    } finally { this.setData({ refunding: false }) }
  }
})

/** 构建退款时间线 */
function buildRefundTimeline(detail, refundApplyStatus) {
  if (!refundApplyStatus) return []
  const ras = String(refundApplyStatus || '')
  const timeline = []

  // 第一步：用户申请
  timeline.push({
    title: '提交申请',
    time: detail.refundApplyTime ? formatDateTime(detail.refundApplyTime) : '',
    done: true,
    active: ras === REFUND_STATUS.PENDING_REVIEW
  })

  // 第二步：商家审核
  const reviewerStatuses = [REFUND_STATUS.PENDING_REVIEW, REFUND_STATUS.MERCHANT_PROCESSING, REFUND_STATUS.APPROVED]
  const rejectedStatuses = [REFUND_STATUS.REJECTED]
  const isReviewing = reviewerStatuses.includes(ras)
  const isRejected = rejectedStatuses.includes(ras)
  timeline.push({
    title: isRejected ? '商家拒绝' : '商家审核',
    time: detail.refundReviewTime ? formatDateTime(detail.refundReviewTime) : '',
    done: isRejected || (detail.refundReviewTime ? true : false),
    active: isReviewing && !detail.refundReviewTime
  })

  // 平台仲裁
  const arbitrationStatuses = [REFUND_STATUS.PLATFORM_ARBITRATION, REFUND_STATUS.PLATFORM_APPROVED, REFUND_STATUS.PLATFORM_REJECTED]
  if (arbitrationStatuses.includes(ras) || detail.refundArbitrationTime) {
    const isArbitrating = ras === REFUND_STATUS.PLATFORM_ARBITRATION
    const arbApproved = ras === REFUND_STATUS.PLATFORM_APPROVED
    timeline.push({
      title: arbApproved ? '平台支持退款' : (ras === REFUND_STATUS.PLATFORM_REJECTED ? '平台驳回' : '平台处理'),
      time: detail.refundArbitrationTime ? formatDateTime(detail.refundArbitrationTime) : '',
      done: ras === REFUND_STATUS.PLATFORM_APPROVED || ras === REFUND_STATUS.PLATFORM_REJECTED,
      active: isArbitrating
    })
  }

  // 执行退款
  const execStatuses = [REFUND_STATUS.PROCESSING, REFUND_STATUS.SUCCESS, REFUND_STATUS.PARTIAL_SUCCESS, REFUND_STATUS.FAILED]
  if (execStatuses.includes(ras) || detail.refundTime) {
    timeline.push({
      title: ras === REFUND_STATUS.FAILED ? '退款失败' : '执行退款',
      time: detail.refundTime ? formatDateTime(detail.refundTime) : '',
      done: ras === REFUND_STATUS.SUCCESS || ras === REFUND_STATUS.PARTIAL_SUCCESS || ras === REFUND_STATUS.FAILED,
      active: ras === REFUND_STATUS.PROCESSING
    })
  }

  // 退款成功
  if (ras === REFUND_STATUS.SUCCESS || ras === REFUND_STATUS.PARTIAL_SUCCESS) {
    timeline.push({
      title: '退款到账',
      time: detail.refundTime ? formatDateTime(detail.refundTime) : '',
      done: true,
      active: false
    })
  }

  return timeline
}
