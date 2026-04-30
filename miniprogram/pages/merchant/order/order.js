const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { guardRole } = require('../../../utils/role-guard')
const { refreshMerchantMessageBadge } = require('../../../utils/merchant-message-badge')
const { resolveMerchantId, getMerchantId } = require('../../../utils/app-session')
const PageCache = require('../../../utils/page-cache')
const { markDirty, consumeDirty } = require('../../../utils/cache-dirty')
const { getMerchantStatusConfig } = require('../../../utils/refund-status')

/** Tab 与筛选仍用后端 status，「待处理」对应 pending_prepare */
const STATUS_TEXT_MAP = {
  unpaid: '待支付',
  pending_prepare: '待处理',
  pending_pickup: '待自提',
  completed: '已完成',
  cancelled: '已取消',
  refunded: '已退款'
}

/** 服务预约（bookings）状态 */
const BOOKING_STATUS_TEXT_MAP = {
  unpaid: '待支付',
  pending_confirm: '待确认',
  confirmed: '已确认',
  completed: '已完成',
  cancelled: '已取消'
}

const BOOKING_STATUS_CLASS_MAP = {
  unpaid: 'status-unpaid',
  pending_confirm: 'status-pending',
  confirmed: 'status-confirmed',
  completed: 'status-completed',
  cancelled: 'status-cancelled'
}

const BOOKING_ACTION_LOADING_TEXT_MAP = {
  confirm: '确认预约中...',
  reject: '拒绝预约中...',
  complete: '标记完成中...'
}

const BOOKING_ACTION_SUCCESS_TEXT_MAP = {
  confirm: '预约已确认',
  reject: '预约已拒绝',
  complete: '已通知买家'
}

/** 卡片内细分标签：实物待备货 / 服务待确认（扩展 orderKind 时使用） */
function getStatusDetailText(item) {
  const st = String(item.status || '')
  const kind = String(item.orderKind || item.bizType || 'product')
  if (st === 'pending_prepare') {
    return kind === 'service' ? '待确认' : '待备货'
  }
  return STATUS_TEXT_MAP[st] || st || '处理中'
}

const STATUS_CLASS_MAP = {
  unpaid: 'status-unpaid',
  pending_prepare: 'status-prepare',
  pending_pickup: 'status-pending',
  completed: 'status-completed',
  cancelled: 'status-cancelled',
  refunded: 'status-refunded'
}

function formatOrderTime(raw) {
  if (raw == null) return ''
  try {
    const d = raw instanceof Date ? raw : new Date(raw)
    if (isNaN(d.getTime())) return ''
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    const h = String(d.getHours()).padStart(2, '0')
    const min = String(d.getMinutes()).padStart(2, '0')
    return `${m}-${day} ${h}:${min}`
  } catch (e) {
    return ''
  }
}

/** 履约方式：商品到店自提；服务预约到店；配送预留 */
function getFulfillmentText(item) {
  const kind = String(item.orderKind || item.bizType || 'product')
  const dt = String(item.deliveryType || 'pickup')
  if (kind === 'service') return '预约到店'
  if (dt === 'delivery') return '校内配送'
  return '到店自提'
}

function firstItemName(item) {
  const items = item.items || []
  const n = items[0] && items[0].name
  return String(n || '').trim() || '商品'
}

function formatTimeAgo(raw) {
  if (raw == null) return ''
  try {
    const d = raw instanceof Date ? raw : new Date(raw)
    const t = d.getTime()
    if (!Number.isFinite(t)) return ''
    const diff = Date.now() - t
    if (diff < 0) return ''
    const min = Math.floor(diff / 60000)
    if (min < 1) return '刚刚'
    if (min < 60) return `${min}分钟前`
    const hour = Math.floor(min / 60)
    if (hour < 24) return `${hour}小时前`
    const day = Math.floor(hour / 24)
    if (day < 7) return `${day}天前`
    return formatOrderTime(raw)
  } catch (e) {
    return ''
  }
}

function buildSkuLine(item0) {
  const qty = Math.max(1, Number(item0 && item0.quantity ? item0.quantity : 1))
  const specs = Array.isArray(item0 && item0.skuSpecs) ? item0.skuSpecs : []
  const specText = specs.map((s) => (s && s.value ? String(s.value) : '')).filter(Boolean).join(' ')
  if (specText) return `${specText} × ${qty}`
  return `× ${qty}`
}

Page({
  data: {
    merchantId: '',
    /** 实物订单 | 服务预约 */
    listKind: 'product',
    productStatusTabs: [
      { label: '全部', value: 'all' },
      { label: '待处理', value: 'pending_prepare' },
      { label: '退款待审核', value: 'refund_pending_review' },
      { label: '待自提', value: 'pending_pickup' },
      { label: '已完成', value: 'completed' },
      { label: '已取消', value: 'cancelled' }
    ],
    serviceStatusTabs: [
      { label: '全部', value: 'all' },
      { label: '待确认', value: 'pending_confirm' },
      { label: '已确认', value: 'confirmed' },
      { label: '已完成', value: 'completed' },
      { label: '已取消', value: 'cancelled' }
    ],
    /** 默认与实物 Tab 一致，避免首屏空白 */
    statusTabs: [
      { label: '全部', value: 'all' },
      { label: '待处理', value: 'pending_prepare' },
      { label: '待自提', value: 'pending_pickup' },
      { label: '已完成', value: 'completed' },
      { label: '已取消', value: 'cancelled' }
    ],
    status: 'all',
    list: [],
    page: 1,
    pageSize: 10,
    hasMore: true,
    loading: false,
    entered: false,
    navigating: false,
    verifyingOrderId: '',
    markingStockOrderId: '',
    reviewingRefundOrderId: '',
    executingRefundOrderId: '',
    /** 复制成功短暂展示「已复制」 */
    copiedOrderId: '',
    /** 服务预约操作 loading */
    actionSubmittingKey: '',
    /** 退款操作 loading */
    refundSubmittingKey: '',
    /** 复制预约编号 */
    copiedBookingId: '',
    /** 拒绝预约弹层 */
    showRejectDialog: false,
    rejectReason: '',
    currentBooking: null,
    actionDialogVisible: false,
    actionDialogType: '',
    actionDialogBookingId: '',
    actionDialogTitle: '',
    actionDialogMessage: '',
    merchantMessageBadge: 0,
    /** 当前店铺名称（仅展示，不可编辑） */
    shopName: '',
    /** 从仪表盘跳转时高亮的订单ID */
    highlightId: ''
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    options = options || {}
    const app = getApp()
    const merchantId = resolveMerchantId(app, options.merchantId)
    const highlightId = String(options.highlightId || '').trim()
    const initKind = String(options.kind || options.listKind || '').trim()
    const initStatus = String(options.status || '').trim()
    const isService = initKind === 'service'
    const allowedProduct = new Set(['all', 'pending_prepare', 'pending_pickup', 'completed', 'cancelled'])
    allowedProduct.add('refund_pending_review')
    const allowedService = new Set(['all', 'pending_confirm', 'confirmed', 'completed', 'cancelled'])
    const next = { merchantId }
    if (isService) {
      next.listKind = 'service'
      next.statusTabs = this.data.serviceStatusTabs
      if (initStatus && allowedService.has(initStatus)) next.status = initStatus
    } else {
      next.listKind = 'product'
      next.statusTabs = this.data.productStatusTabs
      if (initStatus && allowedProduct.has(initStatus)) next.status = initStatus
    }
    this.setData(next)
    if (merchantId) getApp().setMerchantId(merchantId)
    if (highlightId) this.setData({ highlightId })
    const forceRefresh = String(options.forceRefresh || options.refresh || '').trim() === '1'

    // 秒开：优先展示缓存（无论是否过期），同时后台静默刷新
    const cacheKey = PageCache.buildKey('merchant:order:list', {
      v: 3,
      merchantId: String(merchantId || '').trim(),
      kind: String(next.listKind || 'product'),
      status: String(next.status || 'all')
    })
    const cached = PageCache.getEvenIfStale(cacheKey)
    if (!forceRefresh && cached && Array.isArray(cached.list)) {
      this.setData({
        shopName: String(cached.shopName || ''),
        list: cached.list,
        page: Number(cached.page || 1) || 1,
        hasMore: !!cached.hasMore
      })
      // 后台静默拉取最新数据
      this.loadShopMetaThenList({ force: false })
    } else {
      this.loadShopMetaThenList({ force: false })
    }
    if (highlightId) {
      this._scrollTimer = setTimeout(() => this.scrollToOrder(highlightId), 800)
    }
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    refreshMerchantMessageBadge(this).catch(() => {})
    if (this.data.navigating) { this.setData({ navigating: false }) }
    if (this.data.verifyingOrderId) { this.setData({ verifyingOrderId: '' }) }
    if (this.data.actionSubmittingKey) { this.setData({ actionSubmittingKey: '' }) }
    if (!this.data.entered) { this.setData({ entered: true }); return }
    const nextMerchantId = getMerchantId(getApp())
    if (!nextMerchantId) return
    if (nextMerchantId !== this.data.merchantId) {
      this.setData({ merchantId: nextMerchantId })
      if (nextMerchantId) getApp().setMerchantId(nextMerchantId)
    }
    // 每次回到此页都强制刷新，确保数据最新
    this.loadShopMetaThenList({ force: false })
  },

  onPullDownRefresh() {
    // 强制刷新：重新拉店铺信息与列表
    this.loadShopMetaThenList({ force: true }).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) this.loadList(false)
  },

  noop() {},

  /** 滚动到指定订单 */
  scrollToOrder(orderId) {
    if (!orderId) return
    const idx = (this.data.list || []).findIndex(item => String(item._id) === String(orderId))
    if (idx < 0) return
    const el = `.order-list >>> .order-card:nth-child(${idx + 1})`
    const query = wx.createSelectorQuery()
    query.select('.order-list').boundingClientRect()
    query.selectAll('.order-card').boundingClientRect()
    query.exec((res) => {
      const listRect = res[0]
      const cards = res[1]
      if (!listRect || !cards || !cards[idx]) return
      const targetTop = cards[idx].top - listRect.top - 20
      wx.pageScrollTo({ scrollTop: Math.max(0, targetTop), duration: 300 })
    })
  },

  /** 拉取店铺名称后加载列表（商户身份由登录态/globalData 自动识别） */
  async loadShopMetaThenList(options = {}) {
    const mid = String(this.data.merchantId || '').trim()
    if (!mid) {
      this.setData({ shopName: '' })
      return
    }
    const { force = false } = options
    const metaKey = PageCache.buildKey('merchant:shopMeta', { v: 1, merchantId: mid })
    if (!force) {
      const cachedMeta = PageCache.get(metaKey)
      if (cachedMeta && cachedMeta.shopName) {
        this.setData({ shopName: String(cachedMeta.shopName || '本店') })
        this.loadList(true)
        return
      }
    }
    const res = await call('merchant', { action: 'getById', merchantId: mid }, { showError: false })
    let shopName = ''
    if (res && res.code === 0 && res.data) {
      shopName = String(res.data.name || '').trim()
    }
    this.setData({ shopName: shopName || '本店' })
    PageCache.set(metaKey, { shopName: shopName || '本店' })
    this.loadList(true)
  },

  /** 跳转买家消息（原查询按钮位） */
  onMessageTap() {
    const mid = String(this.data.merchantId || '').trim()
    if (!mid) return
    wx.navigateTo({
      url: `/pages/merchant/buyer-messages/buyer-messages?merchantId=${encodeURIComponent(mid)}`
    })
  },

  onKindTap(e) {
    const kind = String(e.currentTarget.dataset.kind || 'product')
    if (kind !== 'product' && kind !== 'service') return
    if (kind === this.data.listKind) return
    const statusTabs = kind === 'service' ? this.data.serviceStatusTabs : this.data.productStatusTabs
    this.setData({
      listKind: kind,
      statusTabs,
      status: 'all',
      page: 1,
      list: [],
      hasMore: true
    })
    this.loadList(true)
  },

  onStatusChange(e) {
    const status = e.currentTarget.dataset.value || 'all'
    if (status === this.data.status) return
    this.setData({ status })
    // 切换状态优先读缓存
    const cacheKey = PageCache.buildKey('merchant:order:list', {
      v: 3,
      merchantId: String(this.data.merchantId || '').trim(),
      kind: String(this.data.listKind || 'product'),
      status: String(status || 'all')
    })
    const cached = PageCache.get(cacheKey)
    if (cached && Array.isArray(cached.list)) {
      this.setData({
        shopName: String(cached.shopName || this.data.shopName || ''),
        list: cached.list,
        page: Number(cached.page || 1) || 1,
        hasMore: !!cached.hasMore
      })
      return
    }
    this.loadList(true)
  },

  mapOrderRow(item) {
    const buyerName = String(item.buyerNickName || '').trim() || '买家'
    const buyerAvatarUrl = String(item.buyerAvatarUrl || '').trim()
    const items = Array.isArray(item.items) ? item.items : []
    const item0 = items[0] || {}
    const cover = String(item0.image || '').trim()
    return {
      rowKind: 'product',
      rowKey: `p_${item._id}`,
      ...item,
      statusText: getStatusDetailText(item),
      statusClass: STATUS_CLASS_MAP[item.status] || 'status-default',
      totalText: fenToYuan(item.totalAmount || 0),
      createTimeText: formatOrderTime(item.createTime),
      timeAgoText: formatTimeAgo(item.createTime),
      fulfillmentText: getFulfillmentText(item),
      itemTitle: firstItemName(item),
      itemCover: cover,
      itemSkuLine: buildSkuLine(item0),
      buyerName,
      buyerAvatarUrl,
      // 退款状态优先级高于备货状态
      canStockReady: item.status === 'pending_prepare' && String(item.refundApplyStatus || '') !== 'pending_review',
      canVerify: item.status === 'pending_pickup' && !['pending_review', 'merchant_processing', 'approved', 'processing', 'platform_arbitration'].includes(String(item.refundApplyStatus || '')),
      canShowCancelled: item.status === 'cancelled',
      canShowCompleted: item.status === 'completed',
      refundApplyStatus: String(item.refundApplyStatus || ''),
      canRefundReview: String(item.refundApplyStatus || '') === 'pending_review',
      canRefundExecute: String(item.refundApplyStatus || '') === 'approved',
      refundTagText: getMerchantStatusConfig(String(item.refundApplyStatus || ''))?.statusLabel || '',
      canReviewRefund: String(item.refundApplyStatus || '') === 'pending_review',
      canExecuteRefund: String(item.refundApplyStatus || '') === 'approved',
      // 退款原因
      refundReason: String(item.refundReason || ''),
      // 是否禁用备货（退款审核中）
      isRefundReviewing: String(item.refundApplyStatus || '') === 'pending_review'
    }
  },

  mapBookingRow(item) {
    const st = String(item.status || '')
    const slot = item.bookingSlot || {}
    const slotText = `${item.bookingDate || ''} ${String(slot.start || '').trim()}-${String(slot.end || '').trim()}`.trim()
    const buyerName = String(item.buyerNickName || '').trim() || '买家'
    const buyerAvatarUrl = String(item.buyerAvatarUrl || '').trim()
    return {
      rowKind: 'booking',
      rowKey: `b_${item._id}`,
      ...item,
      statusText: BOOKING_STATUS_TEXT_MAP[st] || st || '未知',
      statusClass: BOOKING_STATUS_CLASS_MAP[st] || 'status-default',
      totalText: fenToYuan(item.price || 0),
      createTimeText: formatOrderTime(item.createTime),
      timeAgoText: formatTimeAgo(item.createTime),
      slotText,
      itemTitle: String(item.serviceName || '').trim() || '服务',
      canConfirm: st === 'pending_confirm',
      canReject: st === 'pending_confirm',
      canComplete: st === 'confirmed',
        canShowPendingCompletion: st === 'pending_completion',
      paymentMethodText: '微信支付',
      buyerName,
      buyerAvatarUrl
    }
  },

  async loadList(refresh) {
    if (this.data.loading) return
    if (!this.data.merchantId) {
      wx.showToast({ title: '未获取到店铺信息，请从商户工作台进入', icon: 'none' })
      return
    }
    this.setData({ loading: true })
    const page = refresh ? 1 : this.data.page
    try {
      if (this.data.listKind === 'service') {
        const res = await call('booking', {
          action: 'getMerchantBookings',
          merchantId: this.data.merchantId,
          status: this.data.status,
          page,
          pageSize: this.data.pageSize
        })
        if (res && res.code === 0) {
          const append = (res.data.list || []).map((item) => this.mapBookingRow(item))
          const nextList = refresh ? append : this.data.list.concat(append)
          this.setData({
            list: nextList,
            page: page + 1,
            hasMore: res.data.hasMore
          })
          const cacheKey = PageCache.buildKey('merchant:order:list', {
            v: 3,
            merchantId: String(this.data.merchantId || '').trim(),
            kind: 'service',
            status: String(this.data.status || 'all')
          })
          PageCache.set(cacheKey, {
            shopName: this.data.shopName || '本店',
            list: nextList,
            page: page + 1,
            hasMore: !!res.data.hasMore
          })
        }
      } else {
        const res = await call('order', {
          action: 'getMerchantOrders',
          merchantId: this.data.merchantId,
          status: this.data.status,
          page,
          pageSize: this.data.pageSize
        })
        if (res && res.code === 0) {
          const append = (res.data.list || []).map((item) => this.mapOrderRow(item))
          const nextList = refresh ? append : this.data.list.concat(append)
          this.setData({
            list: nextList,
            page: page + 1,
            hasMore: res.data.hasMore
          })
          const cacheKey = PageCache.buildKey('merchant:order:list', {
            v: 3,
            merchantId: String(this.data.merchantId || '').trim(),
            kind: 'product',
            status: String(this.data.status || 'all')
          })
          PageCache.set(cacheKey, {
            shopName: this.data.shopName || '本店',
            list: nextList,
            page: page + 1,
            hasMore: !!res.data.hasMore
          })
        }
      }
    } finally {
      this.setData({ loading: false })
    }
  },

  markMerchantOrderListDirty() {
    const mid = String(this.data.merchantId || '').trim()
    if (!mid) return
    // 影响：列表各 Tab、工作台 KPI
    markDirty('merchant:dashboard', { merchantId: mid })
    ;['all', 'pending_prepare', 'pending_pickup', 'completed', 'cancelled', 'refund_pending_review'].forEach((st) => {
      markDirty('merchant:order:list', { merchantId: mid, kind: 'product', status: st })
    })
  },

  async onApproveRefundTap(e) {
    const orderId = String(e.currentTarget.dataset.id || '')
    if (!orderId || this.data.refundSubmittingKey) return
    const submitKey = `approve:${orderId}`
    this.setData({ refundSubmittingKey: submitKey })
    try {
      const res = await call('order', {
        action: 'merchantReviewRefund',
        merchantId: this.data.merchantId,
        orderId,
        decision: 'approve'
      }, { loading: true, loadingText: '审核中...' })
      if (res && res.code === 0) {
        wx.showToast({ title: '已同意退款，订单已取消', icon: 'success' })
        this.markMerchantOrderListDirty()
        this.loadList(true)
      }
    } finally {
      this.setData({ refundSubmittingKey: '' })
    }
  },

  onRejectRefundTap(e) {
    const orderId = String(e.currentTarget.dataset.id || '')
    if (!orderId || this.data.refundSubmittingKey) return
    wx.showModal({
      title: '驳回退款申请',
      editable: true,
      placeholderText: '请输入驳回原因（必填）',
      success: async (res) => {
        const reviewReason = String(res.content || '').trim()
        if (!res.confirm) return
        if (!reviewReason) {
          wx.showToast({ title: '请填写驳回原因', icon: 'none' })
          return
        }
        const submitKey = `reject:${orderId}`
        this.setData({ refundSubmittingKey: submitKey })
        try {
          const resp = await call('order', {
            action: 'merchantReviewRefund',
            merchantId: this.data.merchantId,
            orderId,
            decision: 'reject',
            reviewReason
          }, { loading: true, loadingText: '提交中...' })
          if (resp && resp.code === 0) {
            wx.showToast({ title: '已驳回', icon: 'success' })
            this.markMerchantOrderListDirty()
            this.loadList(true)
          }
        } finally {
          this.setData({ refundSubmittingKey: '' })
        }
      }
    })
  },

  async onExecuteRefundTap(e) {
    const orderId = String(e.currentTarget.dataset.id || '')
    if (!orderId || this.data.refundSubmittingKey) return
    const submitKey = `exec:${orderId}`
    this.setData({ refundSubmittingKey: submitKey })
    try {
      const res = await call('order', {
        action: 'executeRefund',
        merchantId: this.data.merchantId,
        orderId
      }, { loading: true, loadingText: '退款执行中...' })
      if (res && res.code === 0) {
        wx.showToast({ title: '已发起退款', icon: 'success' })
        this.markMerchantOrderListDirty()
        this.loadList(true)
      }
    } finally {
      this.setData({ refundSubmittingKey: '' })
    }
  },

  async onMarkStockReadyTap(e) {
    const id = e.currentTarget.dataset.id || ''
    if (!id || this.data.markingStockOrderId) return
    this.setData({ markingStockOrderId: id })
    try {
      const res = await call('order', {
        action: 'merchantMarkStockReady',
        orderId: id,
        merchantId: this.data.merchantId
      }, { loading: true, loadingText: '提交中...' })
      if (res && res.code === 0) {
        wx.showToast({ title: '处理完成，已生成自提核销码', icon: 'success' })
        // 状态变化后工作台 KPI 需要刷新
        markDirty('merchant:dashboard', { merchantId: String(this.data.merchantId || '').trim() })
        this.loadList(true)
      }
    } finally {
      this.setData({ markingStockOrderId: '' })
    }
  },

  onVerifyTap(e) {
    if (this.data.verifyingOrderId) return
    const id = e.currentTarget.dataset.id || ''
    const pickupCode = e.currentTarget.dataset.pickup || ''
    if (!id || !pickupCode) {
      wx.showToast({ title: '订单数据异常，无法发起核销', icon: 'none' })
      return
    }
    this.setData({ verifyingOrderId: id })
    wx.navigateTo({
      url: `/pages/merchant/verify-order/verify-order?merchantId=${this.data.merchantId}&pickupCode=${pickupCode}`,
      fail: () => {
        this.setData({ verifyingOrderId: '' })
      }
    })
  },

  onRefundDetailTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const merchantId = String(e.currentTarget.dataset['merchant-id'] || this.data.merchantId || '').trim()
    if (!id || !merchantId) return
    wx.navigateTo({
      url: `/pages/merchant/refund/detail/detail?merchantId=${encodeURIComponent(merchantId)}&id=${encodeURIComponent(id)}`
    })
  },

  /** 审核退款 */
  onReviewRefundTap(e) {
    const id = e.currentTarget.dataset.id || ''
    if (!id || this.data.reviewingRefundOrderId) return
    
    wx.showModal({
      title: '审核退款',
      content: '同意退款将取消该订单并原路退款。是否通过该退款申请？',
      confirmText: '同意退款',
      cancelText: '驳回',
      success: async (res) => {
        if (!res.confirm && !res.cancel) return
        
        this.setData({ reviewingRefundOrderId: id })
        try {
          if (res.confirm) {
            const result = await call('order', {
              action: 'merchantReviewRefund',
              orderId: id,
              merchantId: this.data.merchantId,
              decision: 'approve'
            }, { loading: true, loadingText: '处理中...' })
            
            if (result && result.code === 0) {
              wx.showToast({ title: '已同意退款，订单已取消', icon: 'success' })
              markDirty('merchant:dashboard', { merchantId: this.data.merchantId })
              this.loadList(true)
            }
          } else {
            const rejectReason = await this.askRejectReason()
            if (!rejectReason) return
            
            const result = await call('order', {
              action: 'merchantReviewRefund',
              orderId: id,
              merchantId: this.data.merchantId,
              decision: 'reject',
              reviewReason: rejectReason
            }, { loading: true, loadingText: '驳回中...' })
            
            if (result && result.code === 0) {
              wx.showToast({ title: '已驳回', icon: 'success' })
              markDirty('merchant:dashboard', { merchantId: this.data.merchantId })
              this.loadList(true)
            }
          }
        } finally {
          this.setData({ reviewingRefundOrderId: '' })
        }
      }
    })
  },

  /** 执行退款 */
  onExecuteRefundTap(e) {
    const id = e.currentTarget.dataset.id || ''
    if (!id || this.data.executingRefundOrderId) return
    
    wx.showModal({
      title: '执行退款',
      content: '确认执行退款？退款将原路退回用户账户。',
      confirmText: '确认退款',
      cancelText: '取消',
      success: async (res) => {
        if (!res.confirm) return
        
        this.setData({ executingRefundOrderId: id })
        try {
          const result = await call('order', {
            action: 'executeRefund',
            orderId: id,
            merchantId: this.data.merchantId
          }, { loading: true, loadingText: '退款执行中...' })
          
          if (result && result.code === 0) {
            wx.showToast({ title: '退款已发起', icon: 'success' })
            markDirty('merchant:dashboard', { merchantId: this.data.merchantId })
            this.loadList(true)
          }
        } finally {
          this.setData({ executingRefundOrderId: '' })
        }
      }
    })
  },

  /** 回复退款申请（跳转到IM聊天页面） */
  onReplyRefundTap(e) {
    const orderId = String(e.currentTarget.dataset.id || '').trim()
    const merchantId = String(e.currentTarget.dataset['merchant-id'] || this.data.merchantId || '').trim()
    
    if (!merchantId) {
      wx.showToast({ title: '无法获取店铺信息', icon: 'none' })
      return
    }
    
    // 构建IM聊天页面URL，带订单上下文
    let url = `/pages/message/chat/chat?merchantId=${encodeURIComponent(merchantId)}`
    
    // 如果有订单ID，带上订单信息
    if (orderId) {
      url += `&orderId=${encodeURIComponent(orderId)}`
    }
    
    // 带上退款上下文标记
    url += `&refundContext=1`
    
    wx.navigateTo({ url })
  },

  /** 弹出驳回原因输入框 */
  askRejectReason() {
    return new Promise((resolve) => {
      wx.showModal({
        title: '驳回原因',
        editable: true,
        placeholderText: '请输入驳回原因',
        success: (res) => {
          if (!res.confirm) {
            resolve(null)
            return
          }
          const reason = String(res.content || '').trim()
          if (!reason) {
            wx.showToast({ title: '驳回原因不能为空', icon: 'none' })
            resolve(null)
            return
          }
          resolve(reason)
        },
        fail: () => resolve(null)
      })
    })
  },

  onCopyPickupCodeTap(e) {
    const pickupCode = String(e.currentTarget.dataset.code || '')
    const oid = String(e.currentTarget.dataset.id || '')
    if (!pickupCode) {
      wx.showToast({ title: '当前订单无核销码', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: pickupCode,
      success: () => {
        if (typeof wx.vibrateShort === 'function') {
          wx.vibrateShort({ type: 'light' })
        }
        this.setData({ copiedOrderId: oid })
        if (this._copyResetTimer) clearTimeout(this._copyResetTimer)
        this._copyResetTimer = setTimeout(() => {
          this.setData({ copiedOrderId: '' })
        }, 2000)
        wx.showToast({ title: '已复制', icon: 'success' })
      }
    })
  },

  /** 服务预约：复制预约编号 */
  onCopyBookingNoTap(e) {
    const bookingNo = String(e.currentTarget.dataset.no || '')
    const bid = String(e.currentTarget.dataset.id || '')
    if (!bookingNo) {
      wx.showToast({ title: '无预约编号', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: bookingNo,
      success: () => {
        if (typeof wx.vibrateShort === 'function') {
          wx.vibrateShort({ type: 'light' })
        }
        this.setData({ copiedBookingId: bid })
        if (this._copyBookingResetTimer) clearTimeout(this._copyBookingResetTimer)
        this._copyBookingResetTimer = setTimeout(() => {
          this.setData({ copiedBookingId: '' })
        }, 2000)
        wx.showToast({ title: '已复制', icon: 'success' })
      }
    })
  },

  onDetailTap(e) {
    if (this.data.navigating) return
    const rowKind = String(e.currentTarget.dataset.rowKind || 'product')
    const id = e.currentTarget.dataset.id || ''
    if (!id) return
    this.setData({ navigating: true })
    if (rowKind === 'booking') {
      wx.navigateTo({
        url: `/pages/merchant/booking-detail/detail?id=${id}&merchantId=${this.data.merchantId}`,
        fail: () => {
          this.setData({ navigating: false })
        }
      })
      return
    }
    wx.navigateTo({
      url: `/pages/merchant/order-detail/detail?id=${id}&merchantId=${this.data.merchantId}`,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
  },

  onConfirmBookingTap(e) {
    if (this.data.actionSubmittingKey) return
    const id = e.currentTarget.dataset.id || ''
    if (!id) return
    this.setData({
      actionDialogVisible: true,
      actionDialogType: 'confirm',
      actionDialogBookingId: id,
      actionDialogTitle: '确认预约',
      actionDialogMessage: '确认后预约将进入「已确认」状态，是否继续？'
    })
  },

  onRejectBookingTap(e) {
    if (this.data.actionSubmittingKey) return
    const id = e.currentTarget.dataset.id || ''
    if (!id) return
    const currentBooking = this.data.list.find((item) => item._id === id && item.rowKind === 'booking') || null
    if (!currentBooking) {
      wx.showToast({ title: '数据异常，请刷新后重试', icon: 'none' })
      return
    }
    this.setData({
      showRejectDialog: true,
      rejectReason: '',
      currentBooking
    })
  },

  onCompleteBookingTap(e) {
    if (this.data.actionSubmittingKey) return
    const id = e.currentTarget.dataset.id || ''
    if (!id) return
    this.setData({
      actionDialogVisible: true,
      actionDialogType: 'complete',
      actionDialogBookingId: id,
      actionDialogTitle: '通知买家确认完成',
      actionDialogMessage: '将通知买家确认服务是否已完成，买家确认后订单才会标记为完成。是否继续？'
    })
  },

  onActionDialogConfirm() {
    const action = this.data.actionDialogType
    const bookingId = this.data.actionDialogBookingId
    this.setData({
      actionDialogVisible: false,
      actionDialogType: '',
      actionDialogBookingId: ''
    })
    if (!action || !bookingId) return
    this.updateBookingStatus(action, bookingId)
  },

  onActionDialogCancel() {
    this.setData({
      actionDialogVisible: false,
      actionDialogType: '',
      actionDialogBookingId: ''
    })
  },

  onActionDialogClose(e) {
    const action = e.detail
    if (action !== 'confirm') {
      this.onActionDialogCancel()
    }
  },

  async updateBookingStatus(action, bookingId, extraData = {}) {
    const submitKey = `${action}:${bookingId}`
    if (this.data.actionSubmittingKey) return
    this.setData({ actionSubmittingKey: submitKey })
    try {
      const res = await call('booking', {
        action,
        bookingId,
        merchantId: this.data.merchantId,
        ...extraData
      }, { loading: true, loadingText: BOOKING_ACTION_LOADING_TEXT_MAP[action] || '处理中...' })

      if (res && res.code === 0) {
        wx.showToast({ title: BOOKING_ACTION_SUCCESS_TEXT_MAP[action] || '操作成功', icon: 'success' })
        // 即时本地更新：无延迟，避免用户等待
        const list = (this.data.list || []).map((item) => {
          if (String(item._id) !== bookingId || item.rowKind !== 'booking') return item
          const nextStatus = action === 'confirm' ? 'confirmed'
            : (action === 'reject' ? 'cancelled' : (action === 'complete' ? 'pending_completion' : item.status))
          return this.mapBookingRow({ ...item, status: nextStatus })
        })
        this.setData({
          list,
          showRejectDialog: false,
          rejectReason: '',
          currentBooking: null
        })
        markDirty('merchant:dashboard', { merchantId: String(this.data.merchantId || '').trim() })
        // 后台静默同步，确保数据一致
        this.loadList(true)
      } else {
        wx.showToast({ title: (res && res.message) || '操作失败，请重试', icon: 'none' })
      }
    } catch (e) {
      wx.showToast({ title: '网络异常，请重试', icon: 'none' })
    } finally {
      this.setData({ actionSubmittingKey: '' })
    }
  },

  closeRejectDialog() {
    this.setData({
      showRejectDialog: false,
      rejectReason: '',
      currentBooking: null
    })
  },

  onRejectReasonInput(e) {
    this.setData({ rejectReason: e.detail.value })
  },

  submitReject() {
    if (this.data.actionSubmittingKey) return
    const booking = this.data.currentBooking
    if (!booking) return
    const reason = (this.data.rejectReason || '').trim()
    if (!reason) {
      wx.showToast({ title: '请输入拒绝原因', icon: 'none' })
      return
    }
    this.updateBookingStatus('reject', booking._id, { reason })
  }
})
