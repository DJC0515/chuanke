const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { runFollowToggle } = require('../../../utils/shop-follow')
const { isUserManagingMerchant } = require('../../../utils/merchant-context')
const { safeDecodeMerchantName } = require('../../../utils/safe-string')
const { getOpenid, ensureOpenidOrLogin } = require('../../../utils/app-session')

function normalizeName(text) {
  return String(text || '').trim()
}

function guessTabByName(name) {
  const text = normalizeName(name)
  if (/(本|笔记|手账|文具|书)/.test(text)) return 'notebook'
  if (/(定制|刻字|专属|服务)/.test(text)) return 'custom'
  if (/(饰|挂件|配件|耳机|手表|包)/.test(text)) return 'accessory'
  return 'all'
}

function formatRatingDisplay(r) {
  const n = Number(r || 0)
  if (n <= 0) return '0.0'
  if (n > 10) return (n / 10).toFixed(1)
  return n.toFixed(1)
}

function buildImageTags(item) {
  const tags = []
  const sold = Number(item.salesCount || 0)
  if (sold >= 30) tags.push({ text: '热销', type: 'hot' })
  const raw = item.createTime
  if (raw) {
    try {
      const t = new Date(raw).getTime()
      if (Number.isFinite(t) && Date.now() - t < 30 * 86400000) tags.push({ text: '新品', type: 'new' })
    } catch (e) {}
  }
  if (item.tabType === 'custom') tags.push({ text: '可定制', type: 'green' })
  tags.push({ text: '到店自提', type: 'pickup' })
  return tags.slice(0, 3)
}

function buildTagList(item) {
  const tags = ['到店自提']
  const sold = Number(item.salesCount || 0)
  if (sold >= 30) tags.push('热销')
  if (item.tabType === 'custom') tags.push('可定制')
  const raw = item.createTime
  if (raw) {
    try {
      const t = new Date(raw).getTime()
      if (Number.isFinite(t) && Date.now() - t < 30 * 86400000) tags.push('新品')
    } catch (e) {}
  }
  return tags.slice(0, 4)
}

Page({
  data: {
    statusBarHeight: 20,
    merchantId: '',
    merchantName: '店铺主页',
    merchantLogo: '',
    merchantBanner: '',
    merchantDesc: '',
    announcement: '',
    showCert: false,
    ratingDisplay: '0.0',
    reviewCountText: '0',
    loading: false,
    list: [],
    displayedList: [],
    tabList: [
      { id: 'all', name: '全部' },
      { id: 'notebook', name: '笔记本' },
      { id: 'accessory', name: '饰品' },
      { id: 'custom', name: '定制服务' }
    ],
    activeTab: 'all',
    sortOptions: [
      { label: '综合排序', value: 'default' },
      { label: '销量优先', value: 'salesDesc' },
      { label: '价格从低到高', value: 'priceAsc' },
      { label: '价格从高到低', value: 'priceDesc' }
    ],
    sortIndex: 0,
    sortLabelText: '综合排序',
    showSearchBar: false,
    searchKeyword: '',
    showBackTop: false,
    metrics: {
      onSaleCount: 0,
      followers: 0,
      rating: '0.0'
    },
    followed: false,
    followLoading: false,
    followCheckDone: false,
    followDisabled: false
  },

  onLoad(options) {
    options = options || {}
    const sys = wx.getSystemInfoSync()
    const merchantId = String(options.merchantId || '').trim()
    if (!merchantId) {
      wx.showToast({ title: '店铺参数缺失', icon: 'none' })
      setTimeout(() => {
        wx.navigateBack({ delta: 1 })
      }, 1600)
      return
    }
    const merchantName = safeDecodeMerchantName(options.merchantName || '店铺主页')
    this.setData({
      merchantId,
      merchantName,
      statusBarHeight: sys.statusBarHeight || 20
    })
    this.loadShopData()
  },

  onShow() {
    if (this.data.merchantId) this.refreshFollowState()
  },

  /** 分享落地店铺主页（图2），便于用户看到完整店铺信息 */
  onShareAppMessage() {
    const mid = this.data.merchantId
    const name = encodeURIComponent(this.data.merchantName || '店铺')
    return {
      title: `${this.data.merchantName || '店铺'} - 环院创客帮`,
      path: `/pages/shop/detail/detail?merchantId=${encodeURIComponent(mid)}&merchantName=${name}`
    }
  },

  onBackTap() {
    wx.navigateBack({ delta: 1 })
  },

  async loadShopData() {
    if (!this.data.merchantId) return
    this.setData({ loading: true })
    const mid = this.data.merchantId
    const app = getApp()
    let mRes = null
    let pRes = null
    try {
      ;[mRes, pRes] = await Promise.all([
        call('merchant', { action: 'getById', merchantId: mid }, { showError: false, logPerformance: false }),
        call('product', { action: 'getList', merchantId: mid, page: 1, pageSize: 40 }, { showError: false })
      ])
    } catch (e) {
      console.warn('browse loadShopData', e)
      mRes = null
      pRes = null
    }

    try {
    let merchantName = this.data.merchantName
    let merchantLogo = this.data.merchantLogo
    let merchantDesc = this.data.merchantDesc
    let merchantBanner = ''
    let announcement = ''
    let showCert = false
    let ratingRaw = 0
    let shopReviewCount = 0
    let followerCount = 0
    let following = false

    if (mRes && mRes.code === 0 && mRes.data) {
      const m = mRes.data
      merchantName = String(m.name || merchantName || '店铺主页').trim() || merchantName
      merchantLogo = String(m.logo || merchantLogo).trim() || merchantLogo
      merchantDesc = String(m.description || '').trim() || merchantDesc
      merchantBanner = String(m.banner || '').trim()
      announcement = String(m.announcement || '').trim()
      showCert = m.isCertified === true
      shopReviewCount = Number(m.shopReviewCount || 0)
      if (shopReviewCount > 0) {
        ratingRaw = Number(m.shopRating || 0)
      } else {
        ratingRaw = Number(m.rating || 0)
      }
      followerCount = Number(m.followerCount || 0)
      following = m.following === true
    }

    let ratingDisplay = formatRatingDisplay(ratingRaw)
    let reviewCountText = String(shopReviewCount)

    if (pRes && pRes.code === 0 && pRes.data) {
      const total = Number(pRes.data.total || 0)
      const list = (pRes.data.list || []).map((item) => {
        const tabType = guessTabByName(item.name)
        return {
          ...item,
          image: String(item.image || 'https://dummyimage.com/400x400/f1f2f5/a1a9b5&text=goods'),
          priceText: fenToYuan(item.price || 0),
          soldText: Number(item.salesCount || 0),
          tabType,
          tagList: buildTagList({ ...item, tabType }),
          imageTags: buildImageTags({ ...item, tabType })
        }
      })
      const first = list[0] || {}
      if (!(mRes && mRes.code === 0 && mRes.data && mRes.data.name)) {
        merchantName = String(first.merchantName || merchantName || '店铺主页')
      }
      if (shopReviewCount <= 0 && ratingRaw <= 0) {
        ratingRaw = Number(first.rating || 0)
        ratingDisplay = formatRatingDisplay(ratingRaw)
      }

      const onSale = total || list.length

      this.setData({
        list,
        merchantName,
        merchantLogo,
        merchantDesc,
        merchantBanner,
        announcement,
        showCert,
        ratingDisplay,
        reviewCountText,
        followed: following,
        followCheckDone: true,
        followDisabled: isUserManagingMerchant(app, mid),
        metrics: {
          onSaleCount: onSale,
          followers: followerCount,
          rating: ratingDisplay
        }
      })
      this.applyListFilter()
    } else {
      this.setData({
        merchantName,
        merchantLogo,
        merchantDesc,
        merchantBanner,
        announcement,
        showCert,
        ratingDisplay,
        reviewCountText,
        followed: following,
        followCheckDone: true,
        followDisabled: isUserManagingMerchant(app, mid),
        metrics: {
          onSaleCount: 0,
          followers: followerCount,
          rating: ratingDisplay
        },
        list: [],
        displayedList: []
      })
    }
    } catch (e) {
      console.warn('browse loadShopData apply', e)
    } finally {
      this.setData({ loading: false })
    }
  },

  async refreshFollowState() {
    const mid = this.data.merchantId
    if (!mid) return
    const app = getApp()
    if (!getOpenid(app)) return
    const res = await call(
      'merchant',
      { action: 'checkFollow', merchantId: mid },
      { showError: false, logPerformance: false }
    )
    if (res && res.code === 0 && res.data) {
      this.setData({
        followed: res.data.following,
        'metrics.followers': Number(res.data.followerCount || 0),
        followDisabled: isUserManagingMerchant(app, mid)
      })
    }
  },

  onTabTap(e) {
    const tab = String(e.currentTarget.dataset.tab || 'all')
    if (tab === this.data.activeTab) return
    this.setData({ activeTab: tab })
    this.applyListFilter()
  },

  applyListFilter() {
    const tab = this.data.activeTab
    const keyword = normalizeName(this.data.searchKeyword).toLowerCase()
    let source = [...(this.data.list || [])]
    if (tab !== 'all') source = source.filter((item) => item.tabType === tab)
    if (keyword) {
      source = source.filter((item) => normalizeName(item.name).toLowerCase().includes(keyword))
    }
    const sortOpts = this.data.sortOptions || []
    const idx = Math.min(Number(this.data.sortIndex) || 0, sortOpts.length - 1)
    const sortVal = sortOpts[idx] ? sortOpts[idx].value : 'default'
    const sorted = [...source]
    if (sortVal === 'priceAsc') {
      sorted.sort((a, b) => Number(a.price || 0) - Number(b.price || 0))
    } else if (sortVal === 'priceDesc') {
      sorted.sort((a, b) => Number(b.price || 0) - Number(a.price || 0))
    } else if (sortVal === 'salesDesc') {
      sorted.sort((a, b) => Number(b.salesCount || 0) - Number(a.salesCount || 0))
    }
    this.setData({ displayedList: sorted })
  },

  onSortChange(e) {
    const idx = Number(e.detail.value || 0)
    const opt = (this.data.sortOptions || [])[idx]
    if (!opt) return
    this.setData({ sortIndex: idx, sortLabelText: opt.label })
    this.applyListFilter()
  },

  onSearchToggle() {
    this.setData({ showSearchBar: !this.data.showSearchBar })
  },

  onSearchInput(e) {
    this.setData({ searchKeyword: e.detail.value || '' })
    this.applyListFilter()
  },

  onSearchConfirm() {
    this.applyListFilter()
  },

  onFilterTap() {
    wx.showActionSheet({
      itemList: ['全部商品', '仅看有货（占位）'],
      success: (res) => {
        if (res.tapIndex === 1) {
          wx.showToast({ title: '筛选能力开发中', icon: 'none' })
        }
      }
    })
  },

  onPageScroll(e) {
    const top = Number((e && e.scrollTop) || 0)
    const show = top > 320
    if (show !== this.data.showBackTop) this.setData({ showBackTop: show })
  },

  onBackToTopTap() {
    wx.pageScrollTo({ scrollTop: 0, duration: 320 })
  },

  onGoodsTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    wx.navigateTo({ url: `/pages/product/detail/detail?id=${id}` })
  },

  async onMerchantContactTap() {
    const mid = this.data.merchantId
    if (!mid) return
    const app = getApp()
    if (isUserManagingMerchant(app, mid)) {
      wx.showToast({
        title: '这是您管理的店铺，请用买家账号联系',
        icon: 'none',
        duration: 2800
      })
      return
    }
    const ok = await ensureOpenidOrLogin(app)
    if (!ok) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      return
    }
    const mn = encodeURIComponent(this.data.merchantName || '店铺')
    wx.navigateTo({
      url: `/pages/message/chat/chat?merchantId=${encodeURIComponent(mid)}&merchantName=${mn}`
    })
  },

  async onFollowTap() {
    if (this.data.followLoading) return
    if (this.data.followDisabled) {
      wx.showToast({ title: '您是该店铺店主，无需关注', icon: 'none' })
      return
    }
    this.setData({ followLoading: true })
    try {
      await runFollowToggle({
        followed: this.data.followed,
        merchantId: this.data.merchantId,
        onOk: (data) => {
          this.setData({
            followed: data.following,
            'metrics.followers': Number(data.followerCount || 0)
          })
        }
      })
    } finally {
      this.setData({ followLoading: false })
    }
  }
})
