const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { toggleFavoriteProduct, isFavoriteProduct } = require('../../../utils/favorite')
const { isUserManagingMerchant } = require('../../../utils/merchant-context')
const { ensureOpenidOrLogin } = require('../../../utils/app-session')
const PageCache = require('../../../utils/page-cache')

const DEFAULT_COVER = 'https://dummyimage.com/800x800/e8f0ec/7a8c9a&text=goods'

const COLOR_OPTIONS = [
  { id: 'black', label: '黑色' },
  { id: 'white', label: '白色' }
]

function computeNavMetrics() {
  const sys = wx.getSystemInfoSync()
  const statusBarHeight = sys.statusBarHeight || 20
  const menuButton = wx.getMenuButtonBoundingClientRect()
  const navContentHeight = menuButton.height + (menuButton.top - statusBarHeight) * 2
  const navTotalHeight = statusBarHeight + navContentHeight
  const menuButtonWidth = Math.max(0, sys.windowWidth - menuButton.left)
  const safeBottom = (sys.safeAreaInsets && sys.safeAreaInsets.bottom) || 0
  return {
    statusBarHeight,
    navContentHeight,
    navTotalHeight,
    menuButtonWidth,
    safeBottom
  }
}

function buildSwiperImages(images) {
  let list = Array.isArray(images) ? images.filter((u) => String(u || '').trim()) : []
  if (list.length === 0) list = [DEFAULT_COVER]
  // 单图时复制一张，便于轮播展示（与「主图轮播」一致）
  if (list.length === 1) list = [list[0], list[0]]
  return list
}

/** 多规格：前面维度已选时，过滤出当前维度可选值 */
function skuSpecsMatchPartial(sku, specOrder, selectedValues, dimIndex) {
  const specs = sku.specs || []
  for (let i = 0; i < dimIndex; i++) {
    const name = specOrder[i]
    const want = selectedValues[i]
    if (!want) return false
    const pair = specs.find((s) => s.specName === name)
    if (!pair || pair.specValue !== want) return false
  }
  return true
}

function getOptionsForDim(skuList, specOrder, selectedValues, dimIndex) {
  const filtered = skuList.filter((sku) => skuSpecsMatchPartial(sku, specOrder, selectedValues, dimIndex))
  const name = specOrder[dimIndex]
  const set = new Set()
  filtered.forEach((sku) => {
    const pair = (sku.specs || []).find((s) => s.specName === name)
    if (pair && pair.specValue) set.add(pair.specValue)
  })
  return [...set]
}

function findSkuBySelection(skuList, specOrder, selectedValues) {
  if (!skuList.length || specOrder.length !== selectedValues.length) return null
  if (selectedValues.some((v) => !v)) return null
  return (
    skuList.find((sku) => {
      const specs = sku.specs || []
      return specOrder.every((name, i) => {
        const p = specs.find((s) => s.specName === name)
        return p && p.specValue === selectedValues[i]
      })
    }) || null
  )
}

function buildSpecDimRows(skuList, specOrder, selectedValues) {
  return specOrder.map((name, dimIndex) => {
    const values = getOptionsForDim(skuList, specOrder, selectedValues, dimIndex)
    return {
      name,
      options: values.map((value) => ({
        value,
        active: selectedValues[dimIndex] === value
      }))
    }
  })
}

/** 默认逐级选第一个可用值，保证进入详情即有合法 SKU */
function defaultSelectSpecs(skuList, specOrder) {
  const n = specOrder.length
  const selectedSpecValues = new Array(n).fill('')
  for (let i = 0; i < n; i++) {
    const opts = getOptionsForDim(skuList, specOrder, selectedSpecValues, i)
    if (opts.length) selectedSpecValues[i] = opts[0]
  }
  return selectedSpecValues
}

Page({
  data: {
    detail: null,
    priceText: '0.00',
    loading: false,
    navigating: false,
    isFavorite: false,
    favoriteSubmitting: false,
    statusBarHeight: 20,
    navContentHeight: 44,
    navTotalHeight: 64,
    menuButtonWidth: 96,
    safeBottom: 0,
    swiperImages: [],
    swiperCurrent: 0,
    showHotTag: true,
    salesDisplay: '0',
    ratingDisplay: '4.8',
    colorOptions: COLOR_OPTIONS,
    selectedColorId: 'black',
    reviewList: [],
    shopLogo: '',
    /** 多规格 SKU（与商户端配置一致） */
    skuMode: 'none',
    skuSpecOrder: [],
    skuList: [],
    selectedSpecValues: [],
    specDimRows: [],
    selectedSkuId: '',
    /** 本店或已绑定该店时，禁用「联系卖家」 */
    contactSellerDisabled: false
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
      nextData.isFavorite = isFavoriteProduct(detail._id)
    }
    if (detail && detail.merchantId) {
      const app = getApp()
      nextData.contactSellerDisabled = isUserManagingMerchant(app, String(detail.merchantId || ''))
    }
    if (Object.keys(nextData).length > 0) {
      this.setData(nextData)
    }
    if (detail && detail._id) {
      const cacheKey = PageCache.buildKey('product:reviews', { v: 1, productId: String(detail._id) })
      const cached = PageCache.get(cacheKey)
      if (cached && Array.isArray(cached.reviewList)) {
        this.setData({ reviewList: cached.reviewList })
      } else {
        this.loadReviews(detail._id)
      }
    }
  },

  onLoad(options) {
    const nav = computeNavMetrics()
    this.setData({
      statusBarHeight: nav.statusBarHeight,
      navContentHeight: nav.navContentHeight,
      navTotalHeight: nav.navTotalHeight,
      menuButtonWidth: nav.menuButtonWidth,
      safeBottom: nav.safeBottom
    })
    if (!options.id) return
    this.loadDetail(options.id)
  },

  onBackTap() {
    wx.navigateBack({ delta: 1 })
  },

  onSwiperChange(e) {
    const current = e.detail && typeof e.detail.current === 'number' ? e.detail.current : 0
    this.setData({ swiperCurrent: current })
  },

  onColorSelect(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    this.setData({ selectedColorId: id })
  },

  onSpecValueTap(e) {
    const dim = Number(e.currentTarget.dataset.dim)
    const value = String(e.currentTarget.dataset.value || '')
    if (!Number.isFinite(dim) || !value) return
    const skuList = this.data.skuList || []
    const specOrder = this.data.skuSpecOrder || []
    const selectedSpecValues = (this.data.selectedSpecValues || []).slice()
    if (!selectedSpecValues.length) return
    selectedSpecValues[dim] = value
    for (let j = dim + 1; j < selectedSpecValues.length; j++) {
      selectedSpecValues[j] = ''
    }
    for (let j = dim + 1; j < selectedSpecValues.length; j++) {
      const opts = getOptionsForDim(skuList, specOrder, selectedSpecValues, j)
      if (opts.length === 1) selectedSpecValues[j] = opts[0]
    }
    const specDimRows = buildSpecDimRows(skuList, specOrder, selectedSpecValues)
    const matched = findSkuBySelection(skuList, specOrder, selectedSpecValues)
    const detail = this.data.detail || {}
    this.setData({
      selectedSpecValues,
      specDimRows,
      selectedSkuId: matched ? matched._id : '',
      priceText: matched ? fenToYuan(matched.price) : fenToYuan(detail.price)
    })
  },

  /** 联系卖家：创建或进入与该店主的会话（带当前商品上下文） */
  async onContactSellerTap() {
    const detail = this.data.detail
    if (!detail || !detail._id) return
    const merchantId = String(detail.merchantId || (detail.merchant && detail.merchant._id) || '').trim()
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
    const productId = String(detail._id || '').trim()
    const shopLabel = String(detail.merchant?.name || '').trim()
    let chatUrl = `/pages/message/chat/chat?merchantId=${encodeURIComponent(merchantId)}&productId=${encodeURIComponent(productId)}`
    if (shopLabel) chatUrl += `&merchantName=${encodeURIComponent(shopLabel)}`
    wx.navigateTo({ url: chatUrl })
  },

  /** 加入收藏：本地收藏列表 */
  onAddFavoriteTap() {
    if (this.data.favoriteSubmitting) return
    const detail = this.data.detail
    if (!detail || !detail._id) return
    this.setData({ favoriteSubmitting: true })
    const result = toggleFavoriteProduct(detail)
    this.setData({
      isFavorite: result.isFavorite,
      favoriteSubmitting: false
    })
    wx.showToast({
      title: result.isFavorite ? '已加入收藏' : '已取消收藏',
      icon: 'none'
    })
  },

  async loadDetail(id) {
    this.setData({ loading: true })
    // 仅用页面 loading，避免与 call 内 wx.showLoading 叠加持仓感
    const res = await call('product', { action: 'getDetail', productId: id }, { loading: false })
    if (res && res.code === 0) {
      const d = res.data
      const sc = Math.max(0, Math.floor(Number(d.salesCount || 0)))
      const salesDisplay = String(sc)
      const rg = Number(d.rating || 0)
      const ratingDisplay = rg > 0 ? rg.toFixed(1) : '4.8'
      const swiperImages = buildSwiperImages(d.images)
      const merchant = d.merchant || {}
      const shopLogo = String(merchant.logo || '').trim() || DEFAULT_COVER

      const skuMode = String(d.skuMode || 'none') === 'matrix' ? 'matrix' : 'none'
      const skuSpecOrder = Array.isArray(d.skuSpecOrder) ? d.skuSpecOrder : []
      const skuList = Array.isArray(d.skus) ? d.skus : []
      let selectedSpecValues = []
      let specDimRows = []
      let selectedSkuId = ''
      let priceText = fenToYuan(d.price)
      if (skuMode === 'matrix' && skuList.length && skuSpecOrder.length) {
        selectedSpecValues = defaultSelectSpecs(skuList, skuSpecOrder)
        specDimRows = buildSpecDimRows(skuList, skuSpecOrder, selectedSpecValues)
        const matched = findSkuBySelection(skuList, skuSpecOrder, selectedSpecValues)
        if (matched) {
          selectedSkuId = matched._id
          priceText = fenToYuan(matched.price)
        }
      } else {
        specDimRows = []
        selectedSpecValues = []
      }

      const app = getApp()
      const contactSellerDisabled = isUserManagingMerchant(app, String(d.merchantId || ''))

      this.setData({
        detail: d,
        priceText,
        isFavorite: isFavoriteProduct(d._id),
        swiperImages,
        swiperCurrent: 0,
        showHotTag: true,
        salesDisplay,
        ratingDisplay,
        shopLogo,
        skuMode,
        skuSpecOrder,
        skuList,
        selectedSpecValues,
        specDimRows,
        selectedSkuId,
        contactSellerDisabled
      })
      await this.loadReviews(d._id)
    }
    this.setData({ loading: false })
  },

  /** 拉取真实评价列表（无数据则为空数组，不再使用本地示例） */
  async loadReviews(productId) {
    const pid = String(productId || '')
    if (!pid) return
    const res = await call(
      'review',
      { action: 'getProductReviews', productId: pid, page: 1, pageSize: 20 },
      { showError: false }
    )
    const list = res && res.code === 0 && res.data && res.data.list ? res.data.list : []
    this.setData({ reviewList: list })
    const cacheKey = PageCache.buildKey('product:reviews', { v: 1, productId: pid })
    PageCache.set(cacheKey, { reviewList: list })
  },

  buyNow() {
    if (this.data.navigating) return
    const id = this.data.detail?._id || ''
    if (!id) {
      wx.showToast({ title: '商品信息未加载完成', icon: 'none' })
      return
    }
    let url = `/pages/order/confirm/confirm?productId=${id}`
    if (this.data.skuMode === 'matrix') {
      if (!this.data.selectedSkuId) {
        wx.showToast({ title: '请选择完整规格', icon: 'none' })
        return
      }
      const row = (this.data.skuList || []).find((s) => String(s._id) === String(this.data.selectedSkuId))
      if (row && Number(row.stock || 0) < 1) {
        wx.showToast({ title: '该规格库存不足', icon: 'none' })
        return
      }
      url += `&skuId=${encodeURIComponent(this.data.selectedSkuId)}`
    } else {
      const opt = this.data.colorOptions.find((c) => c.id === this.data.selectedColorId)
      const skuLabel = opt ? opt.label : ''
      url += `&skuColor=${encodeURIComponent(skuLabel)}`
    }
    this.setData({ navigating: true })
    wx.navigateTo({
      url,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
  },

  goShopDetail() {
    if (this.data.navigating) return
    const detail = this.data.detail || {}
    const m = detail.merchant || {}
    const merchantId = String(detail.merchantId || m._id || m.id || '').trim()
    if (!merchantId) {
      wx.showToast({ title: '店铺信息暂不可用', icon: 'none' })
      return
    }
    const merchantName = encodeURIComponent(String(m.name || '店铺主页'))
    this.setData({ navigating: true })
    wx.navigateTo({
      url: `/pages/shop/detail/detail?merchantId=${encodeURIComponent(merchantId)}&merchantName=${merchantName}`,
      success: () => {
        this.setData({ navigating: false })
      },
      fail: () => {
        this.setData({ navigating: false })
        wx.showToast({ title: '无法打开店铺页', icon: 'none' })
      }
    })
  }
})
