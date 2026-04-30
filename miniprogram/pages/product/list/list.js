const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { getHeaderNavMetrics } = require('../../../utils/header-nav-metrics')
const { syncMessageTabBadge } = require('../../../utils/message-badge')
const { isFavoriteProduct, toggleFavoriteProduct } = require('../../../utils/favorite')

// 与首页「按品类找」共用 storage key
const PENDING_HOME_CATEGORY_KEY = 'pendingHomeCategory'

// 分类与搜索关键词映射（服务端按 keyword 模糊筛选）
const CATEGORY_ROWS = [
  { id: 'all', name: '全部', icon: '环', keyword: '' },
  { id: 'cultural', name: '文创好物', icon: '🎨', keyword: '文创' },
  { id: 'daily', name: '百货日用', icon: '🛍', keyword: '百货' },
  { id: 'food', name: '校园餐饮', icon: '🍽', keyword: '餐饮' },
  { id: 'tech', name: '技术服务', icon: '💻', keyword: '维修' },
  { id: 'study', name: '学习用品', icon: '📖', keyword: '文具' },
  { id: 'second', name: '二手闲置', icon: '♻', keyword: '二手' },
  { id: 'sports', name: '运动户外', icon: '⚽', keyword: '运动' },
  { id: 'fashion', name: '服装配饰', icon: '👕', keyword: '服装' },
  { id: 'booking', name: '预约服务', icon: '📅', keyword: '__booking__' },
  { id: 'more', name: '更多', icon: '＋', keyword: '__more__' }
]

/**
 * 商城「找一找」2×5（行1：文创→学习；行2：二手→更多）
 * 图标路径必须用 / 开头的绝对路径，否则部分环境下图片不显示
 */
const MALL_CATEGORY_GRID_DEF = [
  { id: 'cultural', name: '文创', iconSrc: '/images/find-find/cultural.png', keyword: '文创' },
  { id: 'daily', name: '百货', iconSrc: '/images/find-find/daily.png', keyword: '百货' },
  { id: 'food', name: '餐饮', iconSrc: '/images/find-find/food.png', keyword: '餐饮' },
  { id: 'tech', name: '技术', iconSrc: '/images/find-find/tech.png', keyword: '维修' },
  { id: 'study', name: '学习', iconSrc: '/images/find-find/study.png', keyword: '文具' },
  { id: 'second', name: '二手', iconSrc: '/images/find-find/second.png', keyword: '二手' },
  { id: 'sports', name: '运动', iconSrc: '/images/find-find/sports.png', keyword: '运动' },
  { id: 'fashion', name: '服饰', iconSrc: '/images/find-find/fashion.png', keyword: '服装' },
  { id: 'booking', name: '预约', iconSrc: '/images/find-find/booking.png', keyword: '__booking__' },
  { id: 'more', name: '更多', iconSrc: '/images/find-find/more.png', keyword: '__more__' }
]

Page({
  data: {
    mallCategoryGrid: MALL_CATEGORY_GRID_DEF.map((row) => ({ ...row })),
    /** 「更多」底栏：完整分类（不含入口「更多」自身） */
    moreCategorySheetList: CATEGORY_ROWS.filter((r) => r.id !== 'more'),
    moreSheetVisible: false,
    activeCategoryId: 'all',
    categoryKeyword: '',
    keyword: '',
    keywordApplied: '',
    searchSummary: '',
    categoryId: '',
    list: [],
    page: 1,
    pageSize: 10,
    hasMore: true,
    loading: false,
    loaded: false,
    loadFailed: false,
    navigating: false,
    favoritingId: '',
    /** 图一顶栏（与首页一致） */
    statusBarHeight: 20,
    navContentHeight: 44,
    menuButtonWidth: 87
  },

  decorateFavoriteState(list) {
    return (list || []).map((item) => ({
      ...item,
      isFavorite: isFavoriteProduct(item._id)
    }))
  },

  buildSearchKeyword() {
    const user = String(this.data.keywordApplied || '').trim()
    const cat = String(this.data.categoryKeyword || '').trim()
    if (!cat) return user
    if (!user) return cat
    return `${user} ${cat}`.trim()
  },

  onCategoryTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const kw = String(e.currentTarget.dataset.keyword || '')
    if (id === 'more') {
      this.setData({ moreSheetVisible: true })
      return
    }
    this.applyMallCategory(id, kw)
  },

  /** 统一：分类筛选（找一找格子 + 「更多」底栏列表）；与发布商品 categoryId 对齐 */
  applyMallCategory(id, kw) {
    if (id === 'booking') {
      wx.switchTab({ url: '/pages/service/list/list' })
      return
    }
    if (id === 'all') {
      this.setData({ activeCategoryId: 'all', categoryKeyword: '', categoryId: '' })
    } else {
      this.setData({ activeCategoryId: id, categoryKeyword: '', categoryId: id })
    }
    this.loadList(true)
  },

  onMoreSheetClose() {
    this.setData({ moreSheetVisible: false })
  },

  /** 阻止底栏内点击冒泡到遮罩关闭 */
  onMoreSheetPanelCatch() {},

  onMoreSheetPick(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const kw = String(e.currentTarget.dataset.keyword || '')
    this.setData({ moreSheetVisible: false })
    this.applyMallCategory(id, kw)
  },

  onMoreHot() {
    if (this.data.hasMore && !this.data.loading) {
      this.loadList(false)
      return
    }
    wx.pageScrollTo({ scrollTop: 99999, duration: 300 })
  },

  onLoad(options) {
    const m = getHeaderNavMetrics()
    this.setData({
      statusBarHeight: m.statusBarHeight,
      navContentHeight: m.navContentHeight,
      menuButtonWidth: m.menuButtonWidth,
      categoryId: options.categoryId || ''
    })
    this.loadList(true)
  },

  /** 消息（与首页顶栏铃铛一致） */
  onMessageTap() {
    wx.switchTab({ url: '/pages/message/index/index' })
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 })
    }
    if (this.data.navigating) { this.setData({ navigating: false }) }
    syncMessageTabBadge().catch(() => {})
    if (this.data.favoritingId) { this.setData({ favoritingId: '' }) }
    // TabBar 页：距上次加载超过 30 秒则静默刷新
    if (Date.now() - (this._lastLoadMs || 0) > 30000) {
      this.loadList(true)
    }
    // 首页「按品类找 / 全部」写入的分类关键词
    const homeCat = wx.getStorageSync(PENDING_HOME_CATEGORY_KEY)
    if (homeCat && homeCat.id) {
      wx.removeStorageSync(PENDING_HOME_CATEGORY_KEY)
      if (homeCat.id === 'all') {
        this.setData({
          activeCategoryId: 'all',
          categoryKeyword: '',
          keyword: '',
          keywordApplied: '',
          categoryId: ''
        })
      } else {
        this.setData({
          activeCategoryId: homeCat.id,
          categoryKeyword: '',
          keyword: '',
          keywordApplied: '',
          categoryId: homeCat.id
        })
      }
      this.loadList(true)
      return
    }
    // 从首页切 tab 过来时读取暂存分类并刷新列表
    const pendingCategoryId = wx.getStorageSync('pendingProductCategoryId')
    if (pendingCategoryId !== undefined && pendingCategoryId !== '') {
      wx.removeStorageSync('pendingProductCategoryId')
      this.setData({
        categoryId: pendingCategoryId
      })
      this.loadList(true)
      return
    }
    if ((this.data.list || []).length > 0) {
      this.setData({
        list: this.decorateFavoriteState(this.data.list)
      })
    }
  },

  onPullDownRefresh() {
    this.loadList(true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) {
      this.loadList(false)
    }
  },

  // Vant Search：输入变化时同步 keyword（与键盘搜索、右侧「搜索」按钮共用）
  onSearchChange(e) {
    const raw = e.detail
    const keyword = typeof raw === 'string' ? raw : (raw && raw.value != null ? String(raw.value) : '')
    this.setData({ keyword })
  },

  onSearchButtonTap() {
    if (this.data.loading) return
    wx.hideKeyboard()
    this.onSearch()
  },

  onSearch() {
    const keywordApplied = String(this.data.keyword || '').trim()
    this.setData({ keywordApplied })
    this.loadList(true)
  },

  onClearSearch() {
    this.setData({
      keyword: '',
      keywordApplied: '',
      searchSummary: ''
    })
    this.loadList(true)
  },

  async loadList(refresh) {
    if (this.data.loading) return
    this.setData({
      loading: true,
      loadFailed: false
    })
    const page = refresh ? 1 : this.data.page

    try {
      const res = await call('product', {
        action: 'getList',
        categoryId: this.data.categoryId,
        keyword: this.buildSearchKeyword(),
        page,
        pageSize: this.data.pageSize
      })

      if (res && res.code === 0) {
        const current = Array.isArray(res.data.list) ? res.data.list : []
        const normalized = current.map((item) => ({
          ...item,
          priceText: fenToYuan(item.price)
        }))
        const nextList = refresh ? normalized : this.data.list.concat(normalized)
        const summary = this.data.keywordApplied
          ? `搜索“${this.data.keywordApplied}”：共 ${nextList.length} 条`
          : ''
        this.setData({
          list: this.decorateFavoriteState(nextList),
          page: page + 1,
          hasMore: res.data.hasMore,
          loaded: true,
          searchSummary: summary
        })
      } else if (refresh) {
        this.setData({
          list: [],
          hasMore: false,
          loaded: true,
          loadFailed: true
        })
      }
    } finally {
      this.setData({ loading: false })
      this._lastLoadMs = Date.now()
    }
  },

  goDetail(e) {
    if (this.data.navigating) return
    const detailId = e && e.detail ? e.detail.id : ''
    const id = detailId || (e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : '')
    if (!id) {
      wx.showToast({ title: '商品数据异常', icon: 'none' })
      return
    }
    this.setData({ navigating: true })
    wx.navigateTo({
      url: `/pages/product/detail/detail?id=${id}`,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
  },

  retryLoad() {
    this.loadList(true)
  },

  onFavoriteTap(e) {
    const { id } = e.detail || {}
    if (!id) return
    if (this.data.favoritingId) return
    const target = (this.data.list || []).find((item) => String(item._id) === String(id))
    if (!target) return
    this.setData({ favoritingId: String(id) })
    const result = toggleFavoriteProduct(target)
    this.setData({
      list: (this.data.list || []).map((item) => {
        if (String(item._id) !== String(id)) return item
        return { ...item, isFavorite: result.isFavorite }
      }),
      favoritingId: ''
    })
    wx.showToast({ title: result.isFavorite ? '已加入收藏' : '已取消收藏', icon: 'none' })
  }
})
