const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { toggleFavoriteService, isFavoriteService } = require('../../../utils/favorite')
const { isUserManagingMerchant } = require('../../../utils/merchant-context')
const { ensureOpenidOrLogin } = require('../../../utils/app-session')
const PageCache = require('../../../utils/page-cache')
const { enrichSlots } = require('../../../utils/slot-helper')

function getToday() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 横向日期条：从今天起连续 N 天，选中项与 selectedDateStr 对齐 */
/**
 * 服务详情可能含商户端富文本（如 <p>）；纯文本包一层 span，已含标签则原样交给 rich-text
 */
function toRichTextHtml(str) {
  if (str == null || str === '') return ''
  const s = String(str)
  if (!s.trim()) return ''
  if (/<\/?[a-z][\s\S]*?>/i.test(s)) {
    return s
  }
  const escaped = s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  return `<span>${escaped}</span>`
}

/** 收起态预览：去掉标签，避免露出字面量 <p> */
function stripHtmlForPreview(raw, maxLen = 120) {
  if (raw == null || raw === '') return ''
  let s = String(raw)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (maxLen && s.length > maxLen) {
    return `${s.slice(0, maxLen)}…`
  }
  return s
}

function buildDateStrip(selectedDateStr, days = 14) {
  const result = []
  const start = new Date()
  start.setHours(12, 0, 0, 0)
  for (let i = 0; i < days; i++) {
    const d = new Date(start)
    d.setDate(start.getDate() + i)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    const value = `${y}-${m}-${day}`
    const wd = d.getDay()
    const weekChars = ['日', '一', '二', '三', '四', '五', '六']
    const weekLabel = wd === 0 || wd === 6 ? `周${weekChars[wd]}` : `周${weekChars[wd]}`
    result.push({
      value,
      mmdd: `${m}-${day}`,
      weekLabel,
      selected: value === selectedDateStr
    })
  }
  return result
}

Page({
  data: {
    detail: null,
    priceText: '0.00',
    durationText: '约60分钟',
    ratingDisplay: '4.8',
    merchantLogo: '',
    selectedDate: '',
    dateStrip: [],
    slots: [],
    slotLoading: false,
    selectedSlot: null,
    navigating: false,
    isFavorite: false,
    favoriteSubmitting: false,
    descExpanded: false,
    reviewList: [],
    reviewTotalCount: 0,
    /** rich-text 用，避免 <text> 把 HTML 当纯文本展示 */
    descSubtitleNodes: '',
    descDescriptionNodes: '',
    descProviderIntroNodes: '',
    descPreviewText: ''
  },

  onLoad(options) {
    const id = options.id || ''
    if (!id) return
    const today = getToday()
    this.setData({
      selectedDate: today,
      dateStrip: buildDateStrip(today)
    })
    this.loadDetail(id)
  },

  onShow() {
    const nextData = {}
    if (this.data.navigating) {
      nextData.navigating = false
    }
    if (this.data.favoriteSubmitting) {
      nextData.favoriteSubmitting = false
    }
    const detail = this.data.detail
    if (detail && detail._id) {
      nextData.isFavorite = isFavoriteService(detail._id)
    }
    if (Object.keys(nextData).length > 0) {
      this.setData(nextData)
    }
    if (detail && detail._id) {
      const reviewsKey = PageCache.buildKey('service:reviews', { v: 1, serviceId: String(detail._id) })
      const cachedReviews = PageCache.get(reviewsKey)

      if (cachedReviews && Array.isArray(cachedReviews.reviewList)) {
        this.setData({
          reviewList: cachedReviews.reviewList,
          reviewTotalCount: Number(cachedReviews.reviewTotalCount || this.data.reviewTotalCount || 0)
        })
      }

      if (!cachedReviews) {
        this.loadServiceReviews(detail._id)
      }
    }
  },

  onShareAppMessage() {
    const d = this.data.detail
    return {
      title: d ? `${d.name} - 环院创客帮` : '环院创客帮 · 服务详情',
      path: d ? `/pages/service/detail/detail?id=${d._id}` : '/pages/index/index'
    }
  },

  async loadDetail(serviceId) {
    const res = await call('service', { action: 'getDetail', serviceId }, { loading: true })
    if (res && res.code === 0) {
      const data = res.data
      const durationMin = Number(data.duration || 0) || 60
      const ratingNum = Number(data.rating || 0)
      const logo = String(data.merchant?.logo || '').trim()
      const displayRating = ratingNum > 0
        ? (ratingNum >= 10 ? (ratingNum / 10).toFixed(1) : ratingNum.toFixed(1))
        : '0.0'
      const sub = data.subtitle != null ? String(data.subtitle) : ''
      this.setData({
        detail: data,
        priceText: fenToYuan(data.price),
        durationText: `约${durationMin}分钟`,
        ratingDisplay: displayRating,
        merchantLogo: logo || 'https://dummyimage.com/120x120/f0f4f8/8899aa&text=店',
        isFavorite: isFavoriteService(data._id),
        dateStrip: buildDateStrip(this.data.selectedDate),
        descExpanded: false,
        reviewList: [],
        reviewTotalCount: Math.max(0, Number(data.reviewCount || 0)),
        descSubtitleNodes: toRichTextHtml(data.subtitle),
        descDescriptionNodes: toRichTextHtml(data.description),
        descProviderIntroNodes: toRichTextHtml(data.providerIntro),
        descPreviewText: stripHtmlForPreview(sub)
      })
      // 时段 + 评价 + 可评资格并行请求，避免串行拉长首屏可交互时间
      await Promise.all([
        this.loadAvailableSlots(data._id, this.data.selectedDate),
        this.loadServiceReviews(data._id)
      ])
    }
  },

  /** 拉取真实评价预览（与商品详情同源字段） */
  async loadServiceReviews(serviceId) {
    const sid = String(serviceId || '').trim()
    if (!sid) return
    const res = await call(
      'review',
      { action: 'getServiceReviews', serviceId: sid, page: 1, pageSize: 10 },
      { showError: false, logPerformance: false }
    )
    const list = res && res.code === 0 && res.data && res.data.list ? res.data.list : []
    const total = res && res.code === 0 && res.data ? Number(res.data.total || 0) : 0
    this.setData({
      reviewList: list,
      reviewTotalCount: total
    })
    if (sid) {
      const reviewsKey = PageCache.buildKey('service:reviews', { v: 1, serviceId: sid })
      PageCache.set(reviewsKey, { reviewList: list, reviewTotalCount: total })
    }
  },

  toggleDesc() {
    this.setData({ descExpanded: !this.data.descExpanded })
  },

  onMerchantTap() {
    const detail = this.data.detail
    if (!detail || !detail.merchantId) {
      wx.showToast({ title: '暂无店铺信息', icon: 'none' })
      return
    }
    const name = encodeURIComponent(String(detail.merchant?.name || '店铺主页'))
    wx.navigateTo({
      url: `/pages/shop/detail/detail?merchantId=${detail.merchantId}&merchantName=${name}`
    })
  },

  async onContactTap() {
    const detail = this.data.detail
    if (!detail || !detail.merchantId) {
      wx.showToast({ title: '暂无店铺信息', icon: 'none' })
      return
    }
    const merchantId = String(detail.merchantId || '').trim()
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
    const shopLabel = String(detail.merchant?.name || '').trim()
    let chatUrl = `/pages/message/chat/chat?merchantId=${encodeURIComponent(merchantId)}`
    if (shopLabel) chatUrl += `&merchantName=${encodeURIComponent(shopLabel)}`
    wx.navigateTo({ url: chatUrl })
  },

  onReviewsMoreTap() {
    const d = this.data.detail
    if (!d || !d._id) return
    const name = encodeURIComponent(String(d.name || '服务'))
    wx.navigateTo({
      url: `/pages/service/reviews/reviews?serviceId=${d._id}&serviceName=${name}`
    })
  },

  onFavoriteTap() {
    if (this.data.favoriteSubmitting) return
    const detail = this.data.detail
    if (!detail || !detail._id) return
    this.setData({ favoriteSubmitting: true })
    const result = toggleFavoriteService(detail)
    this.setData({
      isFavorite: result.isFavorite,
      favoriteSubmitting: false
    })
    wx.showToast({
      title: result.isFavorite ? '已加入收藏' : '已取消收藏',
      icon: 'none'
    })
  },

  onDateStripTap(e) {
    const value = String(e.currentTarget.dataset.value || '')
    if (!value || value === this.data.selectedDate) return
    this.setData({
      selectedDate: value,
      selectedSlot: null,
      dateStrip: buildDateStrip(value)
    })
    this.loadAvailableSlots()
  },

  /** @param {string} [serviceIdOpt] 首屏并行加载时传入，避免 setData 与读 this.data 竞态 */
  async loadAvailableSlots(serviceIdOpt, dateOpt) {
    const serviceId = String(serviceIdOpt || this.data.detail?._id || '').trim()
    const date = String(dateOpt || this.data.selectedDate || '').trim()
    if (!serviceId || !date) return

    this.setData({ slotLoading: true })
    try {
      const res = await call('service', {
        action: 'getAvailableSlots',
        serviceId,
        date
      })
      if (res && res.code === 0) {
        this.setData({ slots: enrichSlots(res.data.slots || [], date) })
      } else {
        this.setData({ slots: [] })
      }
    } finally {
      this.setData({ slotLoading: false })
    }
  },

  onSlotCellTap(e) {
    const available = !!e.currentTarget.dataset.available
    const start = e.currentTarget.dataset.start || ''
    const end = e.currentTarget.dataset.end || ''
    if (!available) {
      wx.showToast({ title: '该时段已约满', icon: 'none' })
      return
    }
    this.setData({
      selectedSlot: { start, end }
    })
  },

  goBookingConfirm() {
    if (this.data.navigating) return
    const serviceId = this.data.detail?._id || ''
    const date = this.data.selectedDate || ''
    const slot = this.data.selectedSlot
    if (!serviceId || !date || !slot) {
      wx.showToast({ title: '请先选择可预约时段', icon: 'none' })
      return
    }

    this.setData({ navigating: true })
    wx.navigateTo({
      url: `/pages/booking/confirm/confirm?serviceId=${serviceId}&date=${date}&start=${slot.start}&end=${slot.end}`,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
  }
})
