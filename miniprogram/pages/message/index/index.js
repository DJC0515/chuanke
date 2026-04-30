const { call } = require('../../../utils/request')
const { syncMessageTabBadge } = require('../../../utils/message-badge')
const { ensureOpenidOrLogin } = require('../../../utils/app-session')
const { getHeaderNavMetrics } = require('../../../utils/header-nav-metrics')
const PageCache = require('../../../utils/page-cache')

const MSG_CONV_CACHE_KEY = PageCache.buildKey('msg:conversations', { v: 1 })

Page({
  data: {
    list: [],
    displayedList: [],
    keywordInput: '',
    searching: false,
    loading: false,
    // 自定义导航：避免刘海/状态栏遮挡
    statusBarHeight: 20,
    navContentHeight: 44
  },

  onLoad() {
    const m = getHeaderNavMetrics()
    this.setData({
      statusBarHeight: m.statusBarHeight,
      navContentHeight: m.navContentHeight
    })
  },

  async onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 })
    }
    // 秒开：先展示缓存，后台静默拉取最新列表
    const cached = PageCache.getEvenIfStale(MSG_CONV_CACHE_KEY)
    if (cached && Array.isArray(cached.list)) {
      this.setData({ loading: false, list: cached.list,
        displayedList: this.data.searching ? this.filterList(cached.list, this.data.keywordInput) : cached.list })
    }
    this.setData({ loading: true })
    const app = getApp()
    await ensureOpenidOrLogin(app)
    const res = await call('im', { action: 'listConversations' }, { loading: false, showError: false })
    this.setData({ loading: false })
    if (res && res.code === 0) {
      const list = res.data && Array.isArray(res.data.list) ? res.data.list : []
      this.setData({ list, displayedList: this.data.searching ? this.filterList(list, this.data.keywordInput) : list })
      PageCache.set(MSG_CONV_CACHE_KEY, { list })
    }
    syncMessageTabBadge().catch(() => {})
  },

  filterList(list, keywordInput) {
    const key = String(keywordInput || '').trim().toLowerCase()
    if (!key) return list
    return (list || []).filter((item) => {
      const name = String(item.name || '').toLowerCase()
      const preview = String(item.preview || '').toLowerCase()
      const related = String(item.relatedText || '').toLowerCase()
      return name.includes(key) || preview.includes(key) || related.includes(key)
    })
  },

  onSearchTap() {
    const searching = !this.data.searching
    this.setData({ searching })
    if (!searching) {
      this.setData({ keywordInput: '', displayedList: this.data.list })
    }
  },

  onKeywordInput(e) {
    const keywordInput = String(e.detail.value || '')
    const displayedList = this.filterList(this.data.list, keywordInput)
    this.setData({ keywordInput, displayedList })
  },

  onConversationTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const name = String(e.currentTarget.dataset.name || '').trim()
    if (!id) return
    let url = `/pages/message/chat/chat?conversationId=${encodeURIComponent(id)}`
    if (name) url += `&merchantName=${encodeURIComponent(name)}`
    wx.navigateTo({ url })
  }
})
