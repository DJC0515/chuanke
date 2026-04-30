const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { runFollowToggle } = require('../../../utils/shop-follow')
const { isUserManagingMerchant } = require('../../../utils/merchant-context')
const { safeDecodeMerchantName } = require('../../../utils/safe-string')
const { getOpenid, ensureOpenidOrLogin } = require('../../../utils/app-session')

function formatRatingDisplay(r) {
  const n = Number(r || 0)
  if (n <= 0) return '0.0'
  if (n > 10) return (n / 10).toFixed(1)
  return n.toFixed(1)
}

Page({
  data: {
    statusBarHeight: 20,
    merchantId: '',
    merchantName: '店铺主页',
    merchantLogo: 'https://dummyimage.com/180x180/e8ebf0/9aa3b2&text=logo',
    merchantBanner: '',
    /** 无店铺横幅时的默认图（相对本页） */
    defaultBannerSrc: '../../images/shop-banner-default.png',
    merchantDesc: '专注于校园文创产品，传递青春记忆。',
    announcement: '',
    ratingDisplay: '0.0',
    reviewCountText: '0',
    loading: false,
    /** 主 Tab：商品 / 服务（与入驻数据联动） */
    mainTab: 'product',
    list: [],
    serviceList: [],
    metrics: {
      onSaleCount: 0,
      followers: 0,
      rating: '0.0'
    },
    /** 关注：云端同步 */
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
    let sRes = null
    try {
      ;[mRes, pRes, sRes] = await Promise.all([
        call('merchant', { action: 'getById', merchantId: mid }, { showError: false, logPerformance: false }),
        call('product', { action: 'getList', merchantId: mid, page: 1, pageSize: 40 }, { showError: false }),
        call('service', { action: 'getList', merchantId: mid, page: 1, pageSize: 20 }, { showError: false })
      ])
    } catch (e) {
      console.warn('loadShopData', e)
      mRes = null
      pRes = null
      sRes = null
    }

    try {
    let merchantName = this.data.merchantName
    let merchantLogo = this.data.merchantLogo
    let merchantDesc = this.data.merchantDesc
    let merchantBanner = ''
    let announcement = ''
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

    let serviceList = []
    if (sRes && sRes.code === 0 && sRes.data) {
      const rawS = Array.isArray(sRes.data.list) ? sRes.data.list : []
      serviceList = rawS.map((item) => ({
        ...item,
        coverImage:
          String(item.coverImage || '').trim() ||
          'https://dummyimage.com/400x400/f1f2f5/a1a9b5&text=service',
        priceText: fenToYuan(item.price || 0),
        unitText: String(item.priceUnit || '次').trim() || '次'
      }))
    }

    if (pRes && pRes.code === 0 && pRes.data) {
      const total = Number(pRes.data.total || 0)
      const list = (pRes.data.list || []).map((item) => ({
        ...item,
        image: String(item.image || 'https://dummyimage.com/400x400/f1f2f5/a1a9b5&text=goods'),
        priceText: fenToYuan(item.price || 0)
      }))
      const first = list[0] || {}
      if (!(mRes && mRes.code === 0 && mRes.data && mRes.data.name)) {
        merchantName = String(first.merchantName || merchantName || '店铺主页')
        merchantLogo = String(first.merchantLogo || first.logo || merchantLogo)
      }
      if (shopReviewCount <= 0 && ratingRaw <= 0) {
        ratingRaw = Number(first.rating || 0)
        ratingDisplay = formatRatingDisplay(ratingRaw)
      }

      const onSale = total || list.length

      this.setData({
        list,
        serviceList,
        merchantName,
        merchantLogo,
        merchantDesc,
        merchantBanner,
        announcement,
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
    } else {
      this.setData({
        serviceList,
        merchantName,
        merchantLogo,
        merchantDesc,
        merchantBanner,
        announcement,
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
        list: []
      })
    }
    } catch (e) {
      console.warn('loadShopData apply', e)
    } finally {
      this.setData({ loading: false })
    }
  },

  /** 从其他页返回或登录后，轻量同步关注状态与粉丝数 */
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

  onMainTabTap(e) {
    const t = String(e.currentTarget.dataset.main || 'product')
    if (t !== 'product' && t !== 'service') return
    if (t === this.data.mainTab) return
    this.setData({ mainTab: t })
  },

  onGoodsTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    wx.navigateTo({ url: `/pages/product/detail/detail?id=${id}` })
  },

  onServiceTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    wx.navigateTo({ url: `/pages/service/detail/detail?id=${encodeURIComponent(id)}` })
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

  /** 图4：进入店铺浏览页（排序、筛选、图角标） */
  onEnterShopTap() {
    const mid = this.data.merchantId
    if (!mid) return
    const name = encodeURIComponent(this.data.merchantName || '店铺')
    wx.navigateTo({
      url: `/pages/shop/browse/browse?merchantId=${encodeURIComponent(mid)}&merchantName=${name}`,
      fail: () => {
        wx.showToast({ title: '无法打开浏览页', icon: 'none' })
      }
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
  },

  onFavoriteTap() {
    this.onFollowTap()
  }
})
