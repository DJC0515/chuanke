const { call } = require('../../../utils/request')
const { handleCancelApiResult } = require('../../../utils/cancelBizFeedback')
const { fenToYuan } = require('../../../utils/price')
const { computeUnifiedTab, matchStatusTab, computeOrderReviewQuota } = require('../../../utils/orderUnified')
const { isUserManagingMerchant } = require('../../../utils/merchant-context')
const { ensureOpenidOrLogin } = require('../../../utils/app-session')
const PageCache = require('../../../utils/page-cache')
const { consumeDirty } = require('../../../utils/cache-dirty')
const { getUserListStatusLabel, getUserListStatusColor } = require('../../../utils/refund-status')

// 商品订单状态展示
const ORDER_STATUS_TEXT = {
  unpaid: '待付款',
  pending_prepare: '待备货',
  pending_pickup: '待自提',
  pending_delivery: '待收货',
  completed: '已完成',
  cancelled: '已取消',
  refunded: '已退款'
}

// 服务预约状态展示
const BOOKING_STATUS_TEXT = {
  unpaid: '待付款',
  pending_confirm: '待确认',
  confirmed: '待服务',
  pending_completion: '待确认完成',
  completed: '已完成',
  cancelled: '已取消',
  refunded: '已退款'
}

/** 列表时间简化为 MM-DD HH:mm */
function formatListTime(t) {
  const s = String(t || '').replace('T', ' ').slice(0, 16)
  if (!s) return ''
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})\s(\d{2}:\d{2})/)
  if (m) return `${m[2]}-${m[3]} ${m[4]}`
  return s
}

function parseListTimeMs(t) {
  const s = String(t || '').trim()
  if (!s) return 0
  const ms = Date.parse(s.replace(/-/g, '/'))
  return Number.isFinite(ms) ? ms : 0
}

function mapOrderItem(raw) {
  const first = (raw.items && raw.items[0]) || {}
  const items = raw.items || []
  const reviewQuota = computeOrderReviewQuota(items)
  const reviewSubmitCount = Number(raw.reviewSubmitCount || 0)
  const row = {
    _id: String(raw._id || ''),
    bizType: 'order',
    typeLabel: '商品',
    typeClass: 'type-badge--product',
    orderNo: String(raw.orderNo || ''),
    merchantName: String(raw.merchantName || '校园店铺'),
    merchantId: String(raw.merchantId || ''),
    status: String(raw.status || ''),
    items,
    reviewQuota,
    reviewSubmitCount,
    reviewed: Boolean(raw.reviewed),
    createTime: raw.createTime,
    sortTs: parseListTimeMs(raw.createTime),
    createTimeText: formatListTime(raw.createTime),
    statusText: ORDER_STATUS_TEXT[raw.status] || raw.status || '处理中',
    statusPillClass: getPillClass(raw.status, 'order'),
    totalText: fenToYuan(raw.totalAmount || 0),
    firstItemName: String(first.name || '商品'),
    firstItemImage: String(first.image || first.coverImage || ''),
    firstItemId: String(first.productId || first.itemId || first.id || ''),
    canCancel: ['unpaid', 'pending_pickup', 'pending_prepare'].includes(raw.status),
    canReorder: !!String(first.productId || first.itemId || first.id || ''),
    unifiedTab: '',
    showReorder: false,
    showContactSeller: false,
    showConfirmPickup: false
  }
  // 退款相关状态覆盖展示（企业级：以 refundApplyStatus 为准，避免用户误操作）
  const ras = String(raw.refundApplyStatus || '')
  if (ras) {
    const label = getUserListStatusLabel(ras)
    if (label) row.statusText = label
    const c = getUserListStatusColor(ras)
    row.statusPillClass = c === '#FF3B30' ? 'pill--refund-rejected'
      : (c === '#FF9500' ? 'pill--refund-processing'
      : (c === '#34C759' ? 'pill--refund-success'
      : (c === '#8E8E93' ? 'pill--muted' : 'pill--default')))
    row.statusColor = c
    if (['pending_review', 'merchant_processing', 'approved', 'processing', 'platform_arbitration'].includes(ras)) {
      row.canCancel = false
    }
  }
  row.unifiedTab = computeUnifiedTab(row)
  // 文档：已完成/已取消可再次购买；进行中展示联系卖家/展示核销码
  row.showReorder = row.canReorder && (row.unifiedTab === 'cancelled' || row.unifiedTab === 'completed')
  row.showContactSeller = row.unifiedTab === 'pending_pickup'
  // 仅商户已备货、已生成核销码后可展示核销码
  row.showConfirmPickup = row.bizType === 'order' && ['pending_pickup', 'pending_delivery'].includes(String(raw.status || ''))
  if (row.unifiedTab === 'pending_review') {
    row.statusText = '待评价'
    row.statusPillClass = 'pill--review'
  }
  return row
}

function mapBookingItem(raw) {
  const reviewed = Boolean(raw.reviewed)
  const row = {
    _id: String(raw._id || ''),
    bizType: 'booking',
    typeLabel: '服务',
    typeClass: 'type-badge--service',
    bookingNo: String(raw.bookingNo || ''),
    merchantName: String(raw.merchantName || '校园服务商'),
    merchantId: String(raw.merchantId || ''),
    status: String(raw.status || ''),
    reviewed,
    createTime: raw.createTime,
    sortTs: parseListTimeMs(raw.createTime),
    createTimeText: formatListTime(raw.createTime),
    statusText: BOOKING_STATUS_TEXT[raw.status] || raw.status || '处理中',
    statusPillClass: getPillClass(raw.status, 'booking'),
    totalText: fenToYuan(raw.price || 0),
    firstItemName: String(raw.serviceName || '服务预约'),
    firstItemImage: 'https://dummyimage.com/200x200/f1f2f5/a1a9b5&text=service',
    serviceId: String(raw.serviceId || ''),
    canCancel: ['unpaid', 'pending_confirm'].includes(raw.status),
    canReorder: !!String(raw.serviceId || ''),
    unifiedTab: '',
    showReorder: false,
    showContactSeller: false,
    showConfirmPickup: false,
    showConfirmComplete: raw.status === 'pending_completion'
  }
  row.unifiedTab = computeUnifiedTab(row)
  row.showReorder = row.canReorder && (row.unifiedTab === 'cancelled' || row.unifiedTab === 'completed')
  row.showContactSeller = row.unifiedTab === 'pending_pickup'
  row.showConfirmPickup = false
  if (row.unifiedTab === 'pending_review') {
    row.statusText = '待评价'
    row.statusPillClass = 'pill--review'
  }
  return row
}

function getPillClass(status, biz) {
  const s = String(status || '')
  if (s === 'unpaid') return 'pill--warn'
  if (s === 'cancelled') return 'pill--outline'
  if (s === 'completed') return 'pill--muted'
  if (biz === 'booking' && (s === 'pending_confirm' || s === 'confirmed')) return 'pill--info'
  if (s === 'pending_prepare') return 'pill--warn'
  if (s === 'pending_pickup' || s === 'pending_delivery' || s === 'pending_completion') return 'pill--info'
  return 'pill--default'
}

function mergeSortByTime(a, b) {
  const ta = Number(a.sortTs || 0)
  const tb = Number(b.sortTs || 0)
  return tb - ta
}

function mergeByTimeDesc(oldList, newList) {
  const left = Array.isArray(oldList) ? oldList : []
  const right = Array.isArray(newList) ? newList : []
  const merged = []
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    const lt = Number(left[i].sortTs || 0)
    const rt = Number(right[j].sortTs || 0)
    if (lt >= rt) merged.push(left[i++])
    else merged.push(right[j++])
  }
  while (i < left.length) merged.push(left[i++])
  while (j < right.length) merged.push(right[j++])
  return merged
}

Page({
  data: {
    status: 'all',
    /** 'product' | 'booking' — 用户端商品订单 / 预约订单切换 */
    listKind: 'product',
    statusTabs: [
      { label: '全部', value: 'all', badge: 0 },
      { label: '待付款', value: 'unpaid', badge: 0 },
      { label: '待自提', value: 'pending_pickup', badge: 0 },
      { label: '待评价', value: 'pending_review', badge: 0 },
      { label: '已完成', value: 'completed', badge: 0 },
      { label: '已取消', value: 'cancelled', badge: 0 }
    ],
    list: [],
    displayedList: [],
    page: 1,
    pageSize: 20,
    hasMore: true,
    loading: false,
    entered: false,
    navigating: false,
    cancellingId: '',
    cancelDialogVisible: false,
    pendingCancelId: '',
    pendingCancelBiz: '',
    keywordInput: '',
    // 设为 true 时展示页面内两条设计示例卡片（仅作样式参考）
    showDesignDemo: false,
    /** 从聊天页带入时仅显示该店铺的订单 */
    filterMerchantId: ''
  },

  onLoad(options) {
    if (String(options.demo || '') === '1') {
      this.setData({ showDesignDemo: true })
    }
    const forceRefresh = String(options.forceRefresh || options.refresh || '').trim() === '1'
    const tab = String(options.tab || '').trim()
    if (tab === 'pending_review') {
      this.setData({ status: 'pending_review' })
    }
    const filterMerchantId = String((options && options.merchantId) || '').trim()
    if (filterMerchantId) {
      this.setData({ filterMerchantId })
      wx.setNavigationBarTitle({ title: '相关订单' })
    }
    // 秒开：优先展示缓存（无论是否过期），同时后台静默刷新
    const cacheKey = PageCache.buildKey('orders:mixed', { v: 1, filterMerchantId })
    const cached = PageCache.getEvenIfStale(cacheKey)
    if (!forceRefresh && cached && Array.isArray(cached.list)) {
      this.setData({ list: cached.list, page: Number(cached.page || 1) || 1, hasMore: !!cached.hasMore })
      this.applyFilter()
      // 后台静默拉取最新数据
      this.loadList(true)
    } else {
      this.loadList(true)
    }
  },

  onShow() {
    if (this.data.navigating) { this.setData({ navigating: false }) }
    if (this.data.cancellingId) { this.setData({ cancellingId: '' }) }
    if (!this.data.entered) { this.setData({ entered: true }); return }
    // 每次回到此页都强制刷新，确保数据最新
    this.loadList(true)
  },

  onPullDownRefresh() {
    this.loadList(true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) this.loadList(false)
  },

  onStatusChange(e) {
    const status = e.currentTarget.dataset.value || 'all'
    if (status === this.data.status) return
    this.setData({ status })
    this.applyFilter()
  },

  onKindChange(e) {
    const kind = e.currentTarget.dataset.kind || 'product'
    if (kind === this.data.listKind) return
    const statusTabs = kind === 'product'
      ? [
          { label: '全部', value: 'all', badge: 0 },
          { label: '待付款', value: 'unpaid', badge: 0 },
          { label: '待自提', value: 'pending_pickup', badge: 0 },
          { label: '待评价', value: 'pending_review', badge: 0 },
          { label: '已完成', value: 'completed', badge: 0 },
          { label: '已取消', value: 'cancelled', badge: 0 }
        ]
      : [
          { label: '全部', value: 'all', badge: 0 },
          { label: '待付款', value: 'unpaid', badge: 0 },
          { label: '待确认', value: 'pending_confirm', badge: 0 },
          { label: '待评价', value: 'pending_review', badge: 0 },
          { label: '已完成', value: 'completed', badge: 0 },
          { label: '已取消', value: 'cancelled', badge: 0 }
        ]
    this.setData({ listKind: kind, status: 'all', statusTabs, list: [] })
    // 切换Tab时重新加载对应类型的数据
    this.loadList(true)
  },

  applyFilter() {
    const text = String(this.data.keywordInput || '').trim().toLowerCase()
    const source = this.data.list || []
    const tab = String(this.data.status || 'all')
    const mid = String(this.data.filterMerchantId || '').trim()
    const kind = String(this.data.listKind || 'product')
    let scoped = source
    if (mid) {
      scoped = source.filter((item) => String(item.merchantId || '') === mid)
    }
    // 按业务类型过滤
    if (kind === 'product') {
      scoped = scoped.filter((item) => item.bizType === 'order')
    } else {
      scoped = scoped.filter((item) => item.bizType === 'booking')
    }
    // 预约「待确认」状态：pending_confirm → 直接按原始 status 过滤
    const statusFiltered = (kind === 'booking' && tab === 'pending_confirm')
      ? scoped.filter((item) => String(item.status || '') === 'pending_confirm')
      : scoped.filter((item) => matchStatusTab(item, tab))
    if (!text) {
      this.setData({ displayedList: statusFiltered })
      this.syncTabBadge()
      return
    }
    const filtered = statusFiltered.filter((item) => {
      const no = String(item.orderNo || item.bookingNo || '').toLowerCase()
      const merchantName = String(item.merchantName || '').toLowerCase()
      const itemName = String(item.firstItemName || '').toLowerCase()
      return no.includes(text) || merchantName.includes(text) || itemName.includes(text)
    })
    this.setData({ displayedList: filtered })
    this.syncTabBadge()
  },

  syncTabBadge() {
    const mid = String(this.data.filterMerchantId || '').trim()
    const all = mid
      ? (this.data.list || []).filter((item) => String(item.merchantId || '') === mid)
      : this.data.list || []
    const unpaidCount = all.filter((x) => x.unifiedTab === 'unpaid').length
    const statusTabs = (this.data.statusTabs || []).map((tab) => ({
      ...tab,
      badge: tab.value === 'unpaid' ? unpaidCount : 0
    }))
    this.setData({ statusTabs })
  },

  async loadList(refresh) {
    if (this.data.loading) return
    this.setData({ loading: true })
    const page = refresh ? 1 : this.data.page
    if (refresh) {
      this.setData({ page: 1, hasMore: true })
    }
    const kind = String(this.data.listKind || 'product')
    try {
      let orderRows = []
      let bookingRows = []
      let orderHasMore = false
      let bookingHasMore = false

      if (kind === 'product') {
        const orderRes = await call('order', { action: 'getList', status: 'all', page, pageSize: this.data.pageSize })
        orderRows = orderRes && orderRes.code === 0 ? (orderRes.data.list || []).map(mapOrderItem) : []
        orderHasMore = Boolean(orderRes && orderRes.code === 0 && orderRes.data && orderRes.data.hasMore)
      } else {
        const bookingRes = await call('booking', { action: 'getList', status: 'all', page, pageSize: this.data.pageSize })
        bookingRows = bookingRes && bookingRes.code === 0 ? (bookingRes.data.list || []).map(mapBookingItem) : []
        bookingHasMore = Boolean(bookingRes && bookingRes.code === 0 && bookingRes.data && bookingRes.data.hasMore)
      }

      const batch = orderRows.concat(bookingRows).sort(mergeSortByTime)

      let newList = refresh ? batch : mergeByTimeDesc(this.data.list || [], batch)

      this.setData({
        list: newList,
        page: page + 1,
        hasMore: orderHasMore || bookingHasMore
      })
      this.applyFilter()
      const cacheKey = PageCache.buildKey('orders:mixed', { v: 1, filterMerchantId: String(this.data.filterMerchantId || '').trim() })
      PageCache.set(cacheKey, { list: newList, page: page + 1, hasMore: orderHasMore || bookingHasMore })
    } finally {
      this.setData({ loading: false })
    }
  },

  onCancelTap(e) {
    const id = e.currentTarget.dataset.id || ''
    const biz = e.currentTarget.dataset.biz || ''
    if (this.data.cancellingId || !id) return
    this.setData({
      pendingCancelId: id,
      pendingCancelBiz: biz,
      cancelDialogVisible: true
    })
  },

  onCancelDialogConfirm() {
    const id = this.data.pendingCancelId
    const biz = this.data.pendingCancelBiz
    this.setData({
      cancelDialogVisible: false,
      pendingCancelId: '',
      pendingCancelBiz: ''
    })
    if (!id) return
    if (biz === 'booking') {
      this.performCancelBooking(id)
    } else {
      this.performCancelOrder(id)
    }
  },

  onCancelDialogCancel() {
    this.setData({
      cancelDialogVisible: false,
      pendingCancelId: '',
      pendingCancelBiz: ''
    })
  },

  onCancelDialogClose() {
    this.setData({
      cancelDialogVisible: false,
      pendingCancelId: '',
      pendingCancelBiz: ''
    })
  },

  async performCancelOrder(orderId) {
    this.setData({ cancellingId: orderId })
    try {
      const cancelRes = await call('order', {
        action: 'cancel',
        orderId,
        reason: '用户取消订单'
      }, { loading: true, loadingText: '处理中...', showError: false })
      handleCancelApiResult(cancelRes, {
        okToast: '订单已取消',
        onOk: () => this.loadList(true),
        refundFailTitle: '暂时无法取消订单',
        refundFailFallback: '退款未能完成，订单仍保持原状态。请稍后再试或联系客服。'
      })
    } finally {
      this.setData({ cancellingId: '' })
    }
  },

  async performCancelBooking(bookingId) {
    this.setData({ cancellingId: bookingId })
    try {
      const cancelRes = await call('booking', {
        action: 'cancel',
        bookingId,
        reason: '用户取消'
      }, { loading: true, loadingText: '取消预约中...', showError: false })
      handleCancelApiResult(cancelRes, {
        okToast: '预约已取消',
        onOk: () => this.loadList(true),
        refundFailTitle: '暂时无法取消预约',
        refundFailFallback: '退款未能完成，预约仍保持原状态。请稍后再试或联系客服。'
      })
    } finally {
      this.setData({ cancellingId: '' })
    }
  },

  onDetailTap(e) {
    if (this.data.navigating) return
    const id = e.currentTarget.dataset.id || ''
    const biz = e.currentTarget.dataset.biz || ''
    if (!id) return
    this.setData({ navigating: true })
    const url = biz === 'booking'
      ? `/pages/booking/detail/detail?id=${id}`
      : `/pages/order/detail/detail?id=${id}`
    wx.navigateTo({
      url,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
  },

  /** 进行中：联系卖家（进入与店铺私信，与商品详情一致） */
  async onContactSellerTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const biz = String(e.currentTarget.dataset.biz || '')
    if (!id) return
    const row = (this.data.list || []).find((x) => String(x._id) === id)
    if (!row) return
    const merchantId = String(row.merchantId || '').trim()
    if (!merchantId) {
      wx.showToast({ title: '暂时无法联系卖家', icon: 'none' })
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
    const shopLabel = String(row.merchantName || '').trim()
    let url = `/pages/message/chat/chat?merchantId=${encodeURIComponent(merchantId)}`
    if (biz === 'order') {
      const pid = String(row.firstItemId || '').trim()
      if (pid) url += `&productId=${encodeURIComponent(pid)}`
    }
    if (shopLabel) url += `&merchantName=${encodeURIComponent(shopLabel)}`
    wx.navigateTo({ url })
  },

  /** 商品待自提：跳转详情展示核销码/二维码 */
  onConfirmPickupTap(e) {
    this.onDetailTap(e)
  },

  onReorderTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const biz = String(e.currentTarget.dataset.biz || '')
    const item = (this.data.list || []).find((x) => String(x._id) === id)
    if (!item) return
    if (biz === 'booking') {
      if (!item.serviceId) {
        wx.showToast({ title: '未找到服务信息', icon: 'none' })
        return
      }
      wx.navigateTo({ url: `/pages/service/detail/detail?id=${item.serviceId}` })
      return
    }
    if (!item.firstItemId) {
      wx.showToast({ title: '未找到商品信息', icon: 'none' })
      return
    }
    wx.navigateTo({ url: `/pages/product/detail/detail?id=${item.firstItemId}` })
  },

  /** 买家确认预约完成 */
  onConfirmCompleteTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    wx.showModal({
      title: '确认服务完成',
      content: '确认本次服务已完成？',
      confirmText: '确认',
      cancelText: '再等等',
      success: async (res) => {
        if (!res.confirm) return
        try {
          const resp = await call('booking', { action: 'confirmCompletion', bookingId: id }, { loading: true, loadingText: '确认中...' })
          if (resp && resp.code === 0) {
            wx.showToast({ title: '服务已完成', icon: 'success' })
            this.loadList(true)
          } else {
            wx.showToast({ title: (resp && resp.message) || '操作失败', icon: 'none' })
          }
        } catch (e) {
          wx.showToast({ title: '网络异常', icon: 'none' })
        }
      }
    })
  },

  /** 待评价：跳转评价提交页 */
  onReviewTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const biz = String(e.currentTarget.dataset.biz || '')
    if (!id) return
    const row = (this.data.list || []).find((x) => String(x._id) === id)
    let url = `/pages/review/submit/submit?bizType=${encodeURIComponent(biz)}&id=${encodeURIComponent(id)}`
    if (biz === 'order' && row && row.firstItemId) {
      url += `&productId=${encodeURIComponent(row.firstItemId)}`
    }
    wx.navigateTo({ url })
  },

  onBackTap() {
    wx.navigateBack({ delta: 1 })
  },

  onSearchIconTap() {
    wx.showModal({
      title: '搜索订单',
      editable: true,
      placeholderText: '订单号 / 店铺 / 商品或服务名',
      content: this.data.keywordInput || '',
      success: (res) => {
        if (!res.confirm) return
        this.setData({ keywordInput: String(res.content || '') })
        this.applyFilter()
      }
    })
  },

  /** 右上角「查看全部」：回到全部 Tab 并滚动到顶部（仅 UI 行为） */
  onViewAllTap() {
    if (this.data.status !== 'all') {
      this.setData({ status: 'all' })
      this.applyFilter()
    }
    wx.pageScrollTo({ scrollTop: 0, duration: 180 })
  }
})
