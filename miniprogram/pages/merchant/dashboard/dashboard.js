const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { normalizeNoticeItems } = require('../../../utils/notice')
const { guardRole } = require('../../../utils/role-guard')
const { refreshMerchantMessageBadge } = require('../../../utils/merchant-message-badge')
const { resolveMerchantId, getMerchantId, getUserProfilePreferMemory } = require('../../../utils/app-session')
const PageCache = require('../../../utils/page-cache')
const { consumeDirty } = require('../../../utils/cache-dirty')
const { getMerchantStatusConfig } = require('../../../utils/refund-status')

const ORDER_STATUS_TEXT = {
  unpaid: '待支付',
  pending_prepare: '待备货',
  pending_pickup: '待自提',
  completed: '已完成',
  cancelled: '已取消',
  refunded: '已退款'
}

const ORDER_STATUS_CLASS = {
  unpaid: 'act-tag--warn',
  pending_prepare: 'act-tag--orange',
  pending_pickup: 'act-tag--blue',
  completed: 'act-tag--muted',
  cancelled: 'act-tag--muted',
  refunded: 'act-tag--muted'
}

function greetingLabel() {
  const h = new Date().getHours()
  if (h < 6) return '凌晨好'
  if (h < 12) return '上午好'
  if (h < 18) return '下午好'
  return '晚上好'
}

function formatActivityTime(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  return s.replace('T', ' ').slice(0, 16)
}

function parseCreateTimeMs(raw) {
  if (raw == null) return 0
  try {
    const t = new Date(raw)
    const ms = t.getTime()
    return Number.isFinite(ms) ? ms : 0
  } catch (e) {
    return 0
  }
}

Page({
  data: {
    merchantId: '',
    loading: false,
    navigating: false,
    greetingLabel: '您好',
    shopName: '',
    shopLogo: '',
    userNickName: '',
    userAvatarUrl: '',
    /** 待处理订单 = 待备货 + 待自提 */
    pendingOrderCount: 0,
    todaySalesText: '0.00',
    /** 设计稿「商品浏览量」：无独立 PV 时按销量+评价估算展示 */
    productViewDisplay: 0,
    cards: {
      pendingPrepareCount: 0,
      pendingPickupCount: 0,
      pendingConfirmCount: 0,
      todayOrderCount: 0,
      todayBookingCount: 0,
      /** 今日退款笔数：云函数按 refundTime 自然日聚合（订单+预约） */
      todayRefundCount: 0
    },
    activityList: [],
    platformNoticeEnabled: false,
    platformNoticeItems: [],
    platformNoticeTop2: [],
    platformNoticeIndex: 0,
    merchantNoticeEnabled: false,
    merchantNoticeItems: [],
    merchantNoticeTop2: [],
    merchantNoticeIndex: 0,
    /** 公告 tab：platform / merchant（与设计稿一致：一个卡片内切换） */
    noticeTab: 'platform',
    noticePopupVisible: false,
    noticePopupTitle: '',
    noticePopupTime: '',
    noticePopupParagraphs: [],
    /** 底部「消息」未读角标 */
    merchantMessageBadge: 0
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    options = options || {}
    const app = getApp()
    const merchantId = resolveMerchantId(app, options.merchantId)
    this.setData({ merchantId, greetingLabel: greetingLabel() })
    this.syncProfileView()
    this.loadDashboard({ force: false })
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    refreshMerchantMessageBadge(this).catch(() => {})
    if (this.data.navigating) {
      this.setData({ navigating: false })
    }
    const nextMerchantId = getMerchantId(getApp())
    if (nextMerchantId && nextMerchantId !== this.data.merchantId) {
      this.setData({ merchantId: nextMerchantId })
    }
    this.setData({ greetingLabel: greetingLabel() })
    this.syncProfileView()
    // 每次回到此页都强制刷新，确保KPI数据最新
    this.loadDashboard({ force: true })
  },

  onPullDownRefresh() {
    this.loadDashboard({ force: true }).finally(() => wx.stopPullDownRefresh())
  },

  syncProfileView() {
    const app = getApp()
    const p = getUserProfilePreferMemory(app)
    this.setData({
      userNickName: String((p && p.nickName) || '').trim() || '微信用户',
      userAvatarUrl: String((p && p.avatarUrl) || '').trim() || 'https://dummyimage.com/120x120/e8ecf1/8899aa&text=用户'
    })
  },

  onManageShopTap() {
    const mid = this.data.merchantId
    if (!mid) return
    wx.navigateTo({
      url: `/pages/merchant/shop-settings/shop-settings?merchantId=${encodeURIComponent(mid)}`
    })
  },

  onNoticeTabTap(e) {
    const tab = String(e.currentTarget.dataset.tab || '').trim()
    if (tab !== 'platform' && tab !== 'merchant') return
    if (tab === this.data.noticeTab) return
    this.setData({ noticeTab: tab })
  },

  /** KPI 四宫格（与设计稿一致，点击跳转履约相关列表） */
  onKpiTap(e) {
    if (this.data.navigating) return
    const kind = String(e.currentTarget.dataset.kind || '')
    const mid = this.data.merchantId
    if (!mid || !kind) return
    if (kind === 'sales' || kind === 'noop') return
    this.setData({ navigating: true })
    let url = ''
    if (kind === 'pending') {
      url = `/pages/merchant/order/order?merchantId=${encodeURIComponent(mid)}&status=all&forceRefresh=1`
    } else if (kind === 'booking') {
      url = `/pages/merchant/order/order?merchantId=${encodeURIComponent(mid)}&kind=service&status=all&forceRefresh=1`
    } else if (kind === 'product') {
      url = `/pages/merchant/products/products?merchantId=${encodeURIComponent(mid)}`
    }
    if (!url) {
      this.setData({ navigating: false })
      return
    }
    wx.navigateTo({
      url,
      fail: () => this.setData({ navigating: false })
    })
  },

  /** 保留：原「待备货 / 待核销 / 待确认预约」细分入口（公告区等仍可复用） */
  onStatTap(e) {
    if (this.data.navigating) return
    const kind = String(e.currentTarget.dataset.kind || '')
    const mid = this.data.merchantId
    if (!mid || !kind) return
    this.setData({ navigating: true })
    let url = ''
    if (kind === 'prepare') {
      url = `/pages/merchant/order/order?merchantId=${encodeURIComponent(mid)}&status=pending_prepare&forceRefresh=1`
    } else if (kind === 'pickup') {
      url = `/pages/merchant/order/order?merchantId=${encodeURIComponent(mid)}&status=pending_pickup&forceRefresh=1`
    } else if (kind === 'booking') {
      url = `/pages/merchant/order/order?merchantId=${encodeURIComponent(mid)}&kind=service&status=pending_confirm&forceRefresh=1`
    }
    if (!url) {
      this.setData({ navigating: false })
      return
    }
    wx.navigateTo({
      url,
      fail: () => this.setData({ navigating: false })
    })
  },

  onQuickPublishTap() {
    this.goPage({
      currentTarget: { dataset: { path: '/pages/merchant/products/products', withMerchant: true } }
    })
  },

  /** 与设计稿一致：优先处理「待备货」新订单 */
  onQuickOrderTap() {
    const mid = this.data.merchantId
    if (!mid) return
    this.setData({ navigating: true })
    wx.navigateTo({
      url: `/pages/merchant/order/order?merchantId=${encodeURIComponent(mid)}&status=pending_prepare&forceRefresh=1`,
      fail: () => this.setData({ navigating: false })
    })
  },

  onReviewsManageTap() {
    const mid = this.data.merchantId
    if (!mid) return
    this.setData({ navigating: true })
    wx.navigateTo({
      url: `/pages/merchant/reviews/reviews?merchantId=${encodeURIComponent(mid)}`,
      fail: () => this.setData({ navigating: false })
    })
  },

  onScanVerifyTap() {
    const mid = this.data.merchantId
    if (!mid) return
    this.setData({ navigating: true })
    wx.navigateTo({
      url: `/pages/merchant/verify-order/verify-order?merchantId=${encodeURIComponent(mid)}`,
      fail: () => this.setData({ navigating: false })
    })
  },

  onViewAllOrdersTap() {
    this.onQuickOrderTap()
  },

  onActivityTap(e) {
    if (this.data.navigating) return
    const feedType = String(e.currentTarget.dataset.feedtype || 'order')
    const mid = this.data.merchantId
    if (!mid) return
    if (feedType === 'review') {
      const bizType = String(e.currentTarget.dataset.biztype || 'order')
      const productId = String(e.currentTarget.dataset.productid || '').trim()
      const serviceId = String(e.currentTarget.dataset.serviceid || '').trim()
      let url = ''
      if (bizType === 'booking' && serviceId) {
        url = `/pages/service/detail/detail?id=${encodeURIComponent(serviceId)}`
      } else if (productId) {
        url = `/pages/product/detail/detail?id=${encodeURIComponent(productId)}`
      }
      if (!url) {
        wx.showToast({ title: '暂无法跳转', icon: 'none' })
        return
      }
      this.setData({ navigating: true })
      wx.navigateTo({
        url,
        fail: () => this.setData({ navigating: false })
      })
      return
    }
    // 订单动态：跳转到订单管理页并定位到该订单
    const id = String(e.currentTarget.dataset.id || '').trim()
    if (!id) return
    this.setData({ navigating: true })
    wx.navigateTo({
      url: `/pages/merchant/order/order?merchantId=${encodeURIComponent(mid)}&highlightId=${encodeURIComponent(id)}&forceRefresh=1`,
      fail: () => this.setData({ navigating: false })
    })
  },

  async loadDashboard(options = {}) {
    if (this.data.loading) return
    if (!this.data.merchantId) {
      wx.showToast({ title: '商户ID缺失', icon: 'none' })
      return
    }

    const { force = false } = options
    const cacheKey = PageCache.buildKey('merchant:dashboard', { v: 2, merchantId: String(this.data.merchantId || '').trim() })
    if (!force) {
      const cached = PageCache.get(cacheKey)
      if (cached && typeof cached === 'object') {
        const cachedPlatformItems = Array.isArray(cached.platformNoticeItems) ? cached.platformNoticeItems : []
        const cachedMerchantItems = Array.isArray(cached.merchantNoticeItems) ? cached.merchantNoticeItems : []
        this.setData({
          shopName: cached.shopName || this.data.shopName,
          shopLogo: cached.shopLogo || this.data.shopLogo,
          pendingOrderCount: Number(cached.pendingOrderCount || 0),
          todaySalesText: String(cached.todaySalesText || '0.00'),
          productViewDisplay: Number(cached.productViewDisplay || 0),
          activityList: Array.isArray(cached.activityList) ? cached.activityList : [],
          cards: cached.cards || this.data.cards,
          platformNoticeEnabled: !!cached.platformNoticeEnabled,
          platformNoticeItems: cachedPlatformItems,
          platformNoticeTop2: cachedPlatformItems.slice(0, 2),
          platformNoticeIndex: 0,
          merchantNoticeEnabled: !!cached.merchantNoticeEnabled,
          merchantNoticeItems: cachedMerchantItems,
          merchantNoticeTop2: cachedMerchantItems.slice(0, 2),
          merchantNoticeIndex: 0
        })
        // 读缓存秒开时仍拉一次今日退款笔数（内联调用，避免部分环境下 Page 子方法未注册）
        const midCache = String(this.data.merchantId || '').trim()
        if (midCache) {
          const d = new Date()
          const dk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
          call(
            'merchant',
            { action: 'getDashboardTodayRefundCount', merchantId: midCache, dateKey: dk },
            { showError: false }
          )
            .then((res) => {
              if (res && res.code === 0) {
                this.setData({ 'cards.todayRefundCount': Number(res.data.todayRefundCount || 0) })
              }
            })
            .catch(() => {})
        }
        return
      }
    }

    this.setData({ loading: true })
    try {
      const today = new Date()
      const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`

      const [
        orderPickupRes,
        orderPrepareRes,
        bookingPending,
        orderAll,
        bookingAll,
        refundStatRes,
        homeNotice,
        merchantNotice,
        shopRes,
        productRes,
        reviewRecentRes
      ] = await Promise.all([
        call('order', {
          action: 'getMerchantOrders',
          merchantId: this.data.merchantId,
          status: 'pending_pickup',
          page: 1,
          pageSize: 1
        }, { showError: false }),
        call('order', {
          action: 'getMerchantOrders',
          merchantId: this.data.merchantId,
          status: 'pending_prepare',
          page: 1,
          pageSize: 1
        }, { showError: false }),
        call('booking', {
          action: 'getMerchantBookings',
          merchantId: this.data.merchantId,
          status: 'pending_confirm',
          page: 1,
          pageSize: 1
        }, { showError: false }),
        call('order', {
          action: 'getMerchantOrders',
          merchantId: this.data.merchantId,
          status: 'all',
          page: 1,
          pageSize: 100
        }, { showError: false }),
        call('booking', {
          action: 'getMerchantBookings',
          merchantId: this.data.merchantId,
          status: 'all',
          page: 1,
          pageSize: 50
        }, { showError: false }),
        call('merchant', {
          action: 'getDashboardTodayRefundCount',
          merchantId: this.data.merchantId,
          dateKey: todayStr
        }, { showError: false }),
        call('system', { action: 'getHomeNotice' }, { showError: false }),
        call('system', { action: 'getMerchantNotice', merchantId: this.data.merchantId }, { showError: false }),
        call('merchant', { action: 'getById', merchantId: this.data.merchantId }, { showError: false }),
        call('product', {
          action: 'getList',
          merchantId: this.data.merchantId,
          page: 1,
          pageSize: 100
        }, { showError: false }),
        call('review', {
          action: 'getMerchantRecent',
          merchantId: this.data.merchantId,
          limit: 12
        }, { showError: false })
      ])

      const orderList = orderAll && orderAll.code === 0 ? (orderAll.data.list || []) : []
      const bookingList = bookingAll && bookingAll.code === 0 ? (bookingAll.data.list || []) : []

      const todayOrderCount = orderList.filter((item) => String(item.createTime || '').includes(todayStr)).length
      const todayBookingCount = bookingList.filter((item) => String(item.createTime || '').includes(todayStr)).length
      const todayRefundCount =
        refundStatRes && refundStatRes.code === 0 ? Number(refundStatRes.data.todayRefundCount || 0) : 0

      let todaySalesFen = 0
      orderList.forEach((item) => {
        const t = String(item.createTime || '')
        if (!t.includes(todayStr)) return
        const st = String(item.status || '')
        if (st === 'unpaid' || st === 'cancelled') return
        todaySalesFen += Number(item.totalAmount || 0)
      })

      const pp = orderPrepareRes && orderPrepareRes.code === 0 ? Number(orderPrepareRes.data.total || 0) : 0
      const pk = orderPickupRes && orderPickupRes.code === 0 ? Number(orderPickupRes.data.total || 0) : 0
      const pendingOrderCount = pp + pk

      let productViewDisplay = 0
      if (productRes && productRes.code === 0) {
        const plist = productRes.data.list || []
        plist.forEach((cur) => {
          productViewDisplay += Number(cur.salesCount || 0) * 8 + Number(cur.reviewCount || 0) * 4
        })
        productViewDisplay = Math.round(productViewDisplay)
      }

      let shopName = ''
      let shopLogo = ''
      if (shopRes && shopRes.code === 0 && shopRes.data) {
        shopName = String(shopRes.data.name || '').trim()
        shopLogo = String(shopRes.data.logo || '').trim()
      }

      const orderActs = orderList.slice(0, 12).map((order) => {
        const items = Array.isArray(order.items) ? order.items : []
        const first = items[0] || {}
        const st = String(order.status || '')
        const ras = String(order.refundApplyStatus || '')
        const merchantCfg = ras ? getMerchantStatusConfig(ras) : null
        const lineTitle = String(first.name || '商品订单').trim()
        let statusText = ORDER_STATUS_TEXT[st] || st || '处理中'
        let statusClass = ORDER_STATUS_CLASS[st] || 'act-tag--muted'
        if (merchantCfg) {
          statusText = merchantCfg.statusLabel || statusText
          statusClass = 'act-tag--warn'
        }
        return {
          feedType: 'order',
          id: order._id,
          sortTime: parseCreateTimeMs(order.createTime),
          shopName: String(order.merchantName || shopName || '本店').trim() || '本店',
          statusText,
          statusClass,
          timeText: formatActivityTime(order.createTime),
          thumb: String(first.image || '').trim(),
          title: lineTitle,
          reviewLine: '',
          payText: fenToYuan(order.totalAmount || 0)
        }
      })

      const reviewRaw = reviewRecentRes && reviewRecentRes.code === 0 ? (reviewRecentRes.data.list || []) : []
      const reviewActs = reviewRaw.map((r) => {
        const biz = String(r.bizType || 'order')
        return {
          feedType: 'review',
          id: r._id,
          sortTime: parseCreateTimeMs(r.createTime),
          bizType: biz,
          productId: String(r.productId || ''),
          serviceId: String(r.serviceId || ''),
          shopName: String(shopName || '本店').trim() || '本店',
          statusText: '新评价',
          statusClass: 'act-tag--yellow',
          timeText: formatActivityTime(r.createTime),
          thumb: Array.isArray(r.images) && r.images[0] ? String(r.images[0]) : '',
          title: biz === 'booking' ? '服务预约' : '商品订单',
          reviewLine: String(r.content || '').trim(),
          payText: ''
        }
      })

      const merged = orderActs.concat(reviewActs).sort((a, b) => (b.sortTime || 0) - (a.sortTime || 0))
      const activityList = merged.slice(0, 5)

      this.setData({
        shopName: shopName || this.data.merchantId,
        shopLogo,
        pendingOrderCount,
        todaySalesText: fenToYuan(todaySalesFen),
        productViewDisplay,
        activityList,
        cards: {
          pendingPrepareCount: pp,
          pendingPickupCount: pk,
          pendingConfirmCount: bookingPending && bookingPending.code === 0 ? Number(bookingPending.data.total || 0) : 0,
          todayOrderCount,
          todayBookingCount,
          todayRefundCount
        }
      })

      const platformNoticeItems = normalizeNoticeItems(homeNotice)
      const merchantNoticeItems = normalizeNoticeItems(merchantNotice)
      const platformEnabled = Boolean(homeNotice && homeNotice.code === 0 && homeNotice.data && homeNotice.data.enabled)
      const merchantEnabled = Boolean(merchantNotice && merchantNotice.code === 0 && merchantNotice.data && merchantNotice.data.enabled)
      this.setData({
        platformNoticeEnabled: platformEnabled && platformNoticeItems.length > 0,
        platformNoticeItems,
        platformNoticeTop2: platformNoticeItems.slice(0, 2),
        platformNoticeIndex: 0,
        merchantNoticeEnabled: merchantEnabled && merchantNoticeItems.length > 0,
        merchantNoticeItems,
        merchantNoticeTop2: merchantNoticeItems.slice(0, 2),
        merchantNoticeIndex: 0
      })

      // 写缓存：从其它商户页返回时秒开
      PageCache.set(cacheKey, {
        shopName: shopName || this.data.merchantId,
        shopLogo,
        pendingOrderCount,
        todaySalesText: fenToYuan(todaySalesFen),
        productViewDisplay,
        activityList,
        cards: {
          pendingPrepareCount: pp,
          pendingPickupCount: pk,
          pendingConfirmCount: bookingPending && bookingPending.code === 0 ? Number(bookingPending.data.total || 0) : 0,
          todayOrderCount,
          todayBookingCount,
          todayRefundCount
        },
        platformNoticeEnabled: platformEnabled && platformNoticeItems.length > 0,
        platformNoticeItems,
        merchantNoticeEnabled: merchantEnabled && merchantNoticeItems.length > 0,
        merchantNoticeItems
      })
    } finally {
      this.setData({ loading: false })
    }
  },

  onPlatformNoticeSwiperChange(e) {
    const index = Number(e.detail.current || 0)
    const list = this.data.platformNoticeItems || []
    if (!Array.isArray(list) || list.length === 0) {
      this.setData({ platformNoticeIndex: 0 })
      return
    }
    const safeIndex = ((Number(index) || 0) + list.length) % list.length
    this.setData({ platformNoticeIndex: safeIndex })
  },

  onMerchantNoticeSwiperChange(e) {
    const index = Number(e.detail.current || 0)
    const list = this.data.merchantNoticeItems || []
    if (!Array.isArray(list) || list.length === 0) {
      this.setData({ merchantNoticeIndex: 0 })
      return
    }
    const safeIndex = ((Number(index) || 0) + list.length) % list.length
    this.setData({ merchantNoticeIndex: safeIndex })
  },

  getNoticeItemById(type, id) {
    const isMerchant = type === 'merchant'
    const list = isMerchant ? this.data.merchantNoticeItems : this.data.platformNoticeItems
    const targetId = String(id || '').trim()
    if (!targetId || !Array.isArray(list) || list.length === 0) return null
    return list.find((cur) => String(cur && cur.id) === targetId) || null
  },

  onNoticeDetailTap(e) {
    const type = String(e.currentTarget.dataset.type || 'platform')
    const id = String(e.currentTarget.dataset.id || '').trim()
    const item = id ? this.getNoticeItemById(type, id) : null
    if (!item || !item.text) return
    const paragraphs = String(item.text || '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => !!line)
    this.setData({
      noticePopupVisible: true,
      noticePopupTitle: type === 'merchant' ? '商户公告详情' : '平台公告详情',
      noticePopupTime: item.displayTime || '',
      noticePopupParagraphs: paragraphs.length > 0 ? paragraphs : [item.text]
    })
  },

  onCloseNoticePopup() {
    if (!this.data.noticePopupVisible) return
    this.setData({ noticePopupVisible: false })
  },

  onPopupContainerTap() {},

  onPopupMaskTouchMove() {},

  goPage(e) {
    if (this.data.navigating) return
    const path = e.currentTarget.dataset.path || ''
    const withMerchant = !!e.currentTarget.dataset.withMerchant
    const extra = String(e.currentTarget.dataset.extra || '').trim()
    if (!path) return
    let url = withMerchant ? `${path}?merchantId=${encodeURIComponent(this.data.merchantId)}` : path
    if (extra) {
      url += `${url.indexOf('?') >= 0 ? '&' : '?'}${extra}`
    }
    this.setData({ navigating: true })
    wx.navigateTo({
      url,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
  },

})
