const { fenToYuan } = require('../../../utils/price')
const { getFavoriteList, removeFavoriteProduct, removeFavoriteService, saveFavoriteList, FAVORITE_LIMIT } = require('../../../utils/favorite')

Page({
  data: {
    list: [],
    filteredList: [],
    displayedList: [],
    loaded: false,
    navigating: false,
    removingKey: '',
    limitText: '',
    keyword: '',
    keywordInput: '',
    emptyText: '暂无收藏商品',
    searchSummary: '',
    sortType: 'recent',
    clearAllDialogVisible: false,
    pageTitle: '我的收藏'
  },

  onShow() {
    const nextData = {}
    if (this.data.navigating) {
      nextData.navigating = false
    }
    if (this.data.removingKey) {
      nextData.removingKey = ''
    }
    if (Object.keys(nextData).length > 0) {
      this.setData(nextData)
    }
    this.loadFavorites()
  },

  loadFavorites() {
    const list = getFavoriteList()
    const normalized = list.map((item, index) => ({
      ...item,
      bizType: item.bizType === 'service' ? 'service' : 'product',
      bizTypeText: item.bizType === 'service' ? '服务' : '商品',
      favoriteKey: `${item.bizType === 'service' ? 'service' : 'product'}:${item._id}`,
      priceText: fenToYuan(item.price || 0),
      displayName: String(item.name || '').trim() || '收藏内容',
      displayMerchant: String(item.merchantName || '').trim() || '校园店铺',
      tagList: item.bizType === 'service'
        ? ['到店自提', '需预约']
        : (index % 2 === 0 ? ['认证'] : ['热销'])
    }))
    this.setData({
      list: normalized,
      filteredList: normalized,
      displayedList: normalized,
      loaded: true,
      limitText: `最多保留最近${FAVORITE_LIMIT}条收藏`
    })
    this.applyFilter(this.data.keywordInput || this.data.keyword || '')
  },

  getSortedList(list, sortType) {
    const source = (list || []).slice()
    if (sortType === 'priceAsc') {
      return source.sort((a, b) => Number(a.price || 0) - Number(b.price || 0))
    }
    if (sortType === 'priceDesc') {
      return source.sort((a, b) => Number(b.price || 0) - Number(a.price || 0))
    }
    return source
  },

  applyFilter(keyword) {
    const text = String(keyword || '').trim().toLowerCase()
    const source = this.data.list || []
    if (!text) {
      const sorted = this.getSortedList(source, this.data.sortType)
      this.setData({
        filteredList: source,
        displayedList: sorted,
      emptyText: '暂无收藏内容',
        searchSummary: ''
      })
      return
    }
    const filtered = source.filter((item) => {
      const name = String(item.name || '').toLowerCase()
      const subtitle = String(item.subtitle || '').toLowerCase()
      return name.includes(text) || subtitle.includes(text)
    })
    const sorted = this.getSortedList(filtered, this.data.sortType)
    this.setData({
      filteredList: filtered,
      displayedList: sorted,
      emptyText: '没有匹配的收藏内容',
      searchSummary: `搜索“${keyword}”：共 ${filtered.length} 条`
    })
  },

  onKeywordInput(e) {
    this.setData({ keywordInput: String(e.detail.value || '') })
  },

  onSearchTap() {
    const keyword = String(this.data.keywordInput || '')
    this.setData({ keyword })
    this.applyFilter(keyword)
  },

  onSearchConfirm() {
    this.onSearchTap()
  },

  onClearSearchTap() {
    this.setData({ keywordInput: '', keyword: '' })
    this.applyFilter('')
  },

  onSortChange(e) {
    const sortType = String(e.currentTarget.dataset.sort || 'recent')
    if (sortType === this.data.sortType) return
    const sorted = this.getSortedList(this.data.filteredList || [], sortType)
    this.setData({
      sortType,
      displayedList: sorted
    })
  },

  onClearAllTap() {
    if ((this.data.list || []).length === 0) return
    this.setData({ clearAllDialogVisible: true })
  },

  onClearAllDialogConfirm() {
    this.setData({ clearAllDialogVisible: false })
    saveFavoriteList([])
    this.setData({ keyword: '', keywordInput: '' })
    this.loadFavorites()
    wx.showToast({ title: '已清空收藏', icon: 'none' })
  },

  onClearAllDialogCancel() {
    this.setData({ clearAllDialogVisible: false })
  },

  onClearAllDialogClose(e) {
    const action = e.detail
    if (action !== 'confirm') {
      this.onClearAllDialogCancel()
    }
  },

  onItemTap(e) {
    if (this.data.navigating) return
    const id = e.currentTarget.dataset.id || ''
    const bizType = String(e.currentTarget.dataset.bizType || 'product')
    if (!id) return
    this.setData({ navigating: true })
    const url = bizType === 'service'
      ? `/pages/service/detail/detail?id=${id}`
      : `/pages/product/detail/detail?id=${id}`
    wx.navigateTo({
      url,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
  },

  onRemoveTap(e) {
    const id = e.currentTarget.dataset.id || ''
    const bizType = String(e.currentTarget.dataset.bizType || 'product')
    if (!id) return
    const favoriteKey = `${bizType}:${id}`
    if (this.data.removingKey) return
    this.setData({ removingKey: favoriteKey })
    if (bizType === 'service') {
      removeFavoriteService(id)
    } else {
      removeFavoriteProduct(id)
    }
    this.loadFavorites()
    this.setData({ removingKey: '' })
    wx.showToast({ title: '已取消收藏', icon: 'none' })
  },

  onBackTap() {
    wx.navigateBack({ delta: 1 })
  }
})
