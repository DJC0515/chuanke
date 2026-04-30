const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { isFavoriteService, toggleFavoriteService } = require('../../../utils/favorite')

Page({
  data: {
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
    weeklyStars: [
      { id: 's1', name: '张凯', tag: '学生', avatar: 'https://images.unsplash.com/photo-1568602471122-7832951cc4c5?auto=format&fit=crop&w=200&q=80' },
      { id: 's2', name: '林小雨', tag: '创业中', avatar: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?auto=format&fit=crop&w=200&q=80' },
      { id: 's3', name: '王杰', tag: '项目负责人', avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=200&q=80' },
      { id: 's4', name: '陈晨', tag: '校园创客', avatar: 'https://images.unsplash.com/photo-1552058544-f2b08422138a?auto=format&fit=crop&w=200&q=80' }
    ]
  },

  decorateFavoriteState(list) {
    return (list || []).map((item) => ({
      ...item,
      isFavorite: isFavoriteService(item._id)
    }))
  },

  onShow() {
    if (this.data.navigating) {
      this.setData({ navigating: false })
    }
    if (this.data.favoritingId) {
      this.setData({ favoritingId: '' })
    }
    if ((this.data.list || []).length > 0) {
      this.setData({
        list: this.decorateFavoriteState(this.data.list)
      })
    }
  },

  onLoad(options) {
    wx.showToast({ title: '创客风采功能还在开发中', icon: 'none' })
  },

  onPullDownRefresh() {
    this.loadList(true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) {
      this.loadList(false)
    }
  },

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
    this.setData({ loading: true, loadFailed: false })
    const page = refresh ? 1 : this.data.page
    try {
      const res = await call('service', {
        action: 'getList',
        categoryId: this.data.categoryId,
        keyword: this.data.keyword,
        page,
        pageSize: this.data.pageSize
      })

      if (res && res.code === 0) {
        const list = refresh ? res.data.list : this.data.list.concat(res.data.list)
        const summary = this.data.keywordApplied
          ? `搜索“${this.data.keywordApplied}”：共 ${list.length} 条`
          : ''
        this.setData({
          list: this.decorateFavoriteState(list.map((item) => ({
            ...item,
            priceText: fenToYuan(item.price),
            makerTitle: item.name,
            makerIntro: item.subtitle || item.description || '专注校园服务与创业实践，持续提供稳定优质的创客服务',
            makerName: item.merchantName || '校园创客团队'
          }))),
          page: page + 1,
          hasMore: res.data.hasMore,
          loaded: true,
          searchSummary: summary
        })
      } else if (refresh) {
        this.setData({ list: [], hasMore: false, loaded: true, loadFailed: true })
      }
    } finally {
      this.setData({ loading: false })
    }
  },

  goDetail(e) {
    wx.showToast({ title: '创客风采功能还在开发中', icon: 'none' })
  },

  retryLoad() {
    wx.showToast({ title: '创客风采功能还在开发中', icon: 'none' })
  },

  onFavoriteTap(e) {
    wx.showToast({ title: '创客风采功能还在开发中', icon: 'none' })
  },

  onStarTap() {
    wx.showToast({ title: '已关注创客', icon: 'none' })
  }
})
