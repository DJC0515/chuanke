const { call } = require('../../utils/request')

const { fenToYuan } = require('../../utils/price')
const PageCache = require('../../utils/page-cache')



const PAGE_SIZE = 15

const HISTORY_KEY = 'search_history_v1'

const MAX_HISTORY = 20



/** 热门搜索：云端真实数据（失败时回退本地兜底） */
const HOT_TAGS_FALLBACK = ['二手教材', '电脑维修', '毕业拍照', '文创礼品', '校园跑腿', '手工艺术品', '打印复印', '摄影服务']
const HOT_TAGS_CACHE_KEY = PageCache.buildKey('search:hotTags', { v: 1 })



function formatProductPrice(item) {

  return fenToYuan(item && item.price)

}



function loadHistoryFromStorage() {

  try {

    const raw = wx.getStorageSync(HISTORY_KEY)

    if (!Array.isArray(raw)) return []

    return raw

      .map((x) => String(x || '').trim())

      .filter(Boolean)

      .slice(0, MAX_HISTORY)

  } catch (e) {

    return []

  }

}



function saveHistoryToStorage(list) {

  try {

    wx.setStorageSync(HISTORY_KEY, list)

  } catch (e) {

    /* 忽略存储失败 */

  }

}



Page({

  data: {

    keyword: '',

    keywordApplied: '',

    loading: false,

    loadingMore: false,

    loaded: false,

    productList: [],

    serviceList: [],

    shopList: [],

    productNextPage: 1,

    serviceNextPage: 1,

    shopNextPage: 1,

    productHasMore: false,

    serviceHasMore: false,

    shopHasMore: false,

    navigating: false,



    /** 搜索前范围：全部 / 商品 / 服务 / 店铺 */

    preScope: 'all',

    preScopeChips: [

      { id: 'all', label: '全部' },

      { id: 'product', label: '商品' },

      { id: 'service', label: '服务' },

      { id: 'shop', label: '店铺' }

    ],



    /** 结果内分类切换（在已加载数据中筛选展示） */

    resultTab: 'all',



    /** 各类型总数（来自云函数 total） */

    statsProduct: 0,

    statsService: 0,

    statsShop: 0,

    totalAll: 0,

    summaryLine: '',



    /** 排序：综合 / 最新 / 销量 / 评分（店铺列表云函数无排序，仍以服务端返回顺序为准） */

    sortPickerLabels: ['综合排序', '最新发布', '销量最高', '评分优先'],

    sortPickerIndex: 0,

    sortLabelDisplay: '综合排序',



    hotTags: HOT_TAGS_FALLBACK.map((t, i) => ({ text: t, hot: i < 2 })),

    searchHistory: []

  },



  onLoad(options) {

    this.setData({ searchHistory: loadHistoryFromStorage() })
    this.loadHotTags({ force: false })

    const enc = options && options.keyword != null ? String(options.keyword) : ''

    if (!enc) return

    try {

      const q = decodeURIComponent(enc).trim()

      if (q) {

        this.setData({ keyword: q, keywordApplied: q }, () => this.doSearch())

      }

    } catch (e) {

      /* 非法编码时忽略 */

    }

  },



  onShow() {

    this.setData({ searchHistory: loadHistoryFromStorage() })
    if (!this.data.keywordApplied) {
      this.loadHotTags({ force: false })
    }

    if (this.data.navigating) {

      this.setData({ navigating: false })

    }

  },



  onReachBottom() {

    this.loadMore()

  },



  onPullDownRefresh() {

    if (this.data.keywordApplied) {

      this.doSearch().finally(() => wx.stopPullDownRefresh())

    } else {

      wx.stopPullDownRefresh()

    }

  },



  onSearchChange(e) {

    const raw = e.detail

    const keyword =

      typeof raw === 'string' ? raw : raw && raw.value != null ? String(raw.value) : ''

    this.setData({ keyword })

  },



  onSearchButtonTap() {

    if (this.data.loading) return

    wx.hideKeyboard()

    this.onSearch()

  },



  onSearch() {

    const kw = String(this.data.keyword || '').trim()

    if (!kw) {

      wx.showToast({ title: '请输入搜索关键词', icon: 'none' })

      return

    }

    const scope = this.data.preScope

    const tab = scope === 'all' ? 'all' : scope

    this.setData({ keyword: kw, keywordApplied: kw, resultTab: tab }, () => this.doSearch())

  },

  onCancelTap() {
    wx.navigateBack({ delta: 1 })
  },



  onClearSearch() {

    this.setData({

      keyword: '',

      keywordApplied: '',

      loaded: false,

      loadingMore: false,

      productList: [],

      serviceList: [],

      shopList: [],

      productNextPage: 1,

      serviceNextPage: 1,

      shopNextPage: 1,

      productHasMore: false,

      serviceHasMore: false,

      shopHasMore: false,

      statsProduct: 0,

      statsService: 0,

      statsShop: 0,

      totalAll: 0,

      summaryLine: '',

      resultTab: 'all'

    })

  },



  onPreScopeTap(e) {

    const id = String(e.currentTarget.dataset.id || '')

    if (!id || id === this.data.preScope) return

    this.setData({ preScope: id })

  },



  onResultTabTap(e) {

    const tab = String(e.currentTarget.dataset.tab || '')

    if (!tab || tab === this.data.resultTab) return

    this.setData({ resultTab: tab })

  },



  onSortPickerChange(e) {

    const idx = Math.max(0, Math.min(3, Number(e.detail.value)))

    if (idx === this.data.sortPickerIndex) return

    const labels = this.data.sortPickerLabels

    this.setData(

      {

        sortPickerIndex: idx,

        sortLabelDisplay: (labels && labels[idx]) || '综合排序'

      },

      () => {

        if (this.data.keywordApplied) this.doSearch()

      }

    )

  },



  onHotTagTap(e) {

    const kw = String(e.currentTarget.dataset.kw || '').trim()

    if (!kw) return

    const scope = this.data.preScope

    const tab = scope === 'all' ? 'all' : scope

    this.setData({ keyword: kw, keywordApplied: kw, resultTab: tab }, () => this.doSearch())

  },

  async loadHotTags(options = {}) {
    const { force = false } = options
    if (!force) {
      const cached = PageCache.get(HOT_TAGS_CACHE_KEY)
      if (cached && Array.isArray(cached.hotTags) && cached.hotTags.length > 0) {
        this.setData({ hotTags: cached.hotTags })
        return
      }
    }

    const res = await call('system', { action: 'getHotSearchKeywords', limit: 8, days: 7 }, { showError: false })
    const rows = res && res.code === 0 && res.data && Array.isArray(res.data.list) ? res.data.list : []
    const hotTags = rows.length
      ? rows.map((r, idx) => ({ text: String(r.keyword || '').trim(), hot: idx < 2 })).filter((x) => !!x.text)
      : HOT_TAGS_FALLBACK.map((t, i) => ({ text: t, hot: i < 2 }))
    this.setData({ hotTags })
    PageCache.set(HOT_TAGS_CACHE_KEY, { hotTags })
  },



  onHistoryTap(e) {

    const kw = String(e.currentTarget.dataset.kw || '').trim()

    if (!kw) return

    const scope = this.data.preScope

    const tab = scope === 'all' ? 'all' : scope

    this.setData({ keyword: kw, keywordApplied: kw, resultTab: tab }, () => this.doSearch())

  },



  onHistoryDelete(e) {

    const kw = String(e.currentTarget.dataset.kw || '').trim()

    if (!kw) return

    const next = loadHistoryFromStorage().filter((x) => x !== kw)

    saveHistoryToStorage(next)

    this.setData({ searchHistory: next })

  },



  onClearHistoryTap() {

    wx.showModal({

      title: '清空历史记录',

      content: '确定清空全部搜索历史吗？',

      success: (res) => {

        if (!res.confirm) return

        saveHistoryToStorage([])

        this.setData({ searchHistory: [] })

        wx.showToast({ title: '已清空', icon: 'none' })

      }

    })

  },



  /** 根据排序下标得到商品/服务云函数 sort 参数 */

  _getListSortParam() {

    const i = this.data.sortPickerIndex

    if (i === 2) return 'sales'

    if (i === 3) return 'rating'

    return ''

  },



  _appendHistory(keyword) {

    const k = String(keyword || '').trim()

    if (!k) return

    let list = loadHistoryFromStorage().filter((x) => x !== k)

    list.unshift(k)

    if (list.length > MAX_HISTORY) list = list.slice(0, MAX_HISTORY)

    saveHistoryToStorage(list)

    this.setData({ searchHistory: list })

  },



  _updateSummary(statsProduct, statsService, statsShop, preScope) {

    const p = Number(statsProduct) || 0

    const s = Number(statsService) || 0

    const h = Number(statsShop) || 0

    const totalAll = p + s + h

    const scope = preScope || this.data.preScope

    let summaryLine = ''

    if (scope === 'all') {

      summaryLine = `共找到 ${totalAll} 条相关结果`

    } else if (scope === 'product') {

      summaryLine = `在「商品」中找到 ${p} 条结果`

    } else if (scope === 'service') {

      summaryLine = `在「服务」中找到 ${s} 条结果`

    } else {

      summaryLine = `在「店铺」中找到 ${h} 条结果`

    }

    this.setData({ statsProduct: p, statsService: s, statsShop: h, totalAll, summaryLine })

  },



  async doSearch() {

    const kw = String(this.data.keywordApplied || '').trim()

    if (!kw) return

    const scope = this.data.preScope

    const sort = this._getListSortParam()



    this.setData({

      loading: true,

      loaded: false,

      productList: [],

      serviceList: [],

      shopList: [],

      productNextPage: 1,

      serviceNextPage: 1,

      shopNextPage: 1,

      productHasMore: false,

      serviceHasMore: false,

      shopHasMore: false,

      statsProduct: 0,

      statsService: 0,

      statsShop: 0,

      totalAll: 0,

      summaryLine: ''

    })



    const tasks = []

    if (scope === 'all' || scope === 'product') {

      tasks.push(this._fetchProductPage(1, true, kw, sort))

    }

    if (scope === 'all' || scope === 'service') {

      tasks.push(this._fetchServicePage(1, true, kw, sort))

    }

    if (scope === 'all' || scope === 'shop') {

      tasks.push(this._fetchShopPage(1, true, kw))

    }



    try {

      const results = await Promise.all(tasks)

      let statsProduct = 0

      let statsService = 0

      let statsShop = 0

      const patch = { loaded: true, loading: false }



      for (const r of results) {

        if (!r || !r.type) continue

        if (r.type === 'product') {

          statsProduct = r.total

          patch.productList = r.list

          patch.productHasMore = r.hasMore

          patch.productNextPage = r.nextPage

        } else if (r.type === 'service') {

          statsService = r.total

          patch.serviceList = r.list

          patch.serviceHasMore = r.hasMore

          patch.serviceNextPage = r.nextPage

        } else if (r.type === 'shop') {

          statsShop = r.total

          patch.shopList = r.list

          patch.shopHasMore = r.hasMore

          patch.shopNextPage = r.nextPage

        }

      }



      this.setData(patch)

      this._updateSummary(statsProduct, statsService, statsShop, scope)

      this._appendHistory(kw)

      // 上报搜索词（用于“大家都在搜”真实热词；失败不影响搜索）
      call('system', { action: 'trackSearchKeyword', keyword: kw, scope }, { showError: false }).catch(() => {})

    } catch (e) {

      this.setData({ loaded: true, loading: false })

      wx.showToast({ title: '搜索失败', icon: 'none' })

    }

  },



  async loadMore() {

    const kw = String(this.data.keywordApplied || '').trim()

    if (!kw || !this.data.loaded || this.data.loading || this.data.loadingMore) return

    const scope = this.data.preScope

    const sort = this._getListSortParam()

    const { productHasMore, serviceHasMore, shopHasMore } = this.data

    if (!productHasMore && !serviceHasMore && !shopHasMore) return

    this.setData({ loadingMore: true })

    try {

      const tasks = []

      if ((scope === 'all' || scope === 'product') && productHasMore) {

        tasks.push(this._fetchProductPage(this.data.productNextPage, false, kw, sort))

      }

      if ((scope === 'all' || scope === 'service') && serviceHasMore) {

        tasks.push(this._fetchServicePage(this.data.serviceNextPage, false, kw, sort))

      }

      if ((scope === 'all' || scope === 'shop') && shopHasMore) {

        tasks.push(this._fetchShopPage(this.data.shopNextPage, false, kw))

      }

      await Promise.all(tasks)

    } catch (e) {

      wx.showToast({ title: '加载失败', icon: 'none' })

    } finally {

      this.setData({ loadingMore: false })

    }

  },



  async _fetchProductPage(page, replace, kw, sort) {

    try {

      const res = await call(

        'product',

        { action: 'getList', keyword: kw, page, pageSize: PAGE_SIZE, sort: sort || '' },

        { showError: false }

      )

      if (!res || res.code !== 0 || !res.data) {

        if (replace) {

          return { type: 'product', total: 0, list: [], hasMore: false, nextPage: 1 }

        }

        return null

      }

      const raw = Array.isArray(res.data.list) ? res.data.list : []

      const list = raw.map((item) => ({

        ...item,

        priceText: formatProductPrice(item)

      }))

      const hasMore = !!res.data.hasMore

      const nextPage = hasMore ? page + 1 : page

      const total = Number(res.data.total) || 0

      if (replace) {

        return { type: 'product', total, list, hasMore, nextPage }

      }

      this.setData({

        productList: (this.data.productList || []).concat(list),

        productHasMore: hasMore,

        productNextPage: nextPage

      })

      return null

    } catch (e) {

      if (replace) {

        return { type: 'product', total: 0, list: [], hasMore: false, nextPage: 1 }

      }

      wx.showToast({ title: '商品加载失败', icon: 'none' })

      return null

    }

  },



  async _fetchServicePage(page, replace, kw, sort) {

    try {

      const res = await call(

        'service',

        { action: 'getList', keyword: kw, page, pageSize: PAGE_SIZE, sort: sort || '' },

        { showError: false }

      )

      if (!res || res.code !== 0 || !res.data) {

        if (replace) {

          return { type: 'service', total: 0, list: [], hasMore: false, nextPage: 1 }

        }

        return null

      }

      const raw = Array.isArray(res.data.list) ? res.data.list : []

      const list = raw.map((item) => ({

        ...item,

        priceText: fenToYuan(item.price)

      }))

      const hasMore = !!res.data.hasMore

      const nextPage = hasMore ? page + 1 : page

      const total = Number(res.data.total) || 0

      if (replace) {

        return { type: 'service', total, list, hasMore, nextPage }

      }

      this.setData({

        serviceList: (this.data.serviceList || []).concat(list),

        serviceHasMore: hasMore,

        serviceNextPage: nextPage

      })

      return null

    } catch (e) {

      if (replace) {

        return { type: 'service', total: 0, list: [], hasMore: false, nextPage: 1 }

      }

      wx.showToast({ title: '服务加载失败', icon: 'none' })

      return null

    }

  },



  async _fetchShopPage(page, replace, kw) {

    try {

      const res = await call(

        'merchant',

        { action: 'listForHome', keyword: kw, page, pageSize: PAGE_SIZE },

        { showError: false }

      )

      if (!res || res.code !== 0 || !res.data) {

        if (replace) {

          return { type: 'shop', total: 0, list: [], hasMore: false, nextPage: 1 }

        }

        return null

      }

      const raw = Array.isArray(res.data.list) ? res.data.list : []

      const hasMore = res.data.hasMore === true

      const nextPage = hasMore ? page + 1 : page

      const total = Number(res.data.total) || 0

      if (replace) {

        return { type: 'shop', total, list: raw, hasMore, nextPage }

      }

      this.setData({

        shopList: (this.data.shopList || []).concat(raw),

        shopHasMore: hasMore,

        shopNextPage: nextPage

      })

      return null

    } catch (e) {

      if (replace) {

        return { type: 'shop', total: 0, list: [], hasMore: false, nextPage: 1 }

      }

      wx.showToast({ title: '店铺加载失败', icon: 'none' })

      return null

    }

  },



  onProductTap(e) {

    const id = String(e.currentTarget.dataset.id || '')

    if (!id) return

    this.setData({ navigating: true })

    wx.navigateTo({ url: `/pages/product/detail/detail?id=${encodeURIComponent(id)}` })

  },



  onServiceTap(e) {

    const id = String(e.currentTarget.dataset.id || '')

    if (!id) return

    this.setData({ navigating: true })

    wx.navigateTo({ url: `/pages/service/detail/detail?id=${encodeURIComponent(id)}` })

  },



  onShopTap(e) {

    const merchantId = String(e.currentTarget.dataset.merchantId || '')

    const name = String(e.currentTarget.dataset.name || '店铺')

    if (!merchantId) return

    this.setData({ navigating: true })

    wx.navigateTo({

      url: `/pages/shop/detail/detail?merchantId=${encodeURIComponent(merchantId)}&merchantName=${encodeURIComponent(name)}`

    })

  }

})

