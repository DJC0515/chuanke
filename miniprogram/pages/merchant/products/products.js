const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { guardRole } = require('../../../utils/role-guard')
const { refreshMerchantMessageBadge } = require('../../../utils/merchant-message-badge')
const { resolveMerchantId } = require('../../../utils/app-session')
const PageCache = require('../../../utils/page-cache')

function mapRow(item) {
  const bizType = item.bizType || 'product'
  const isOn = String(item.status || '') === 'on'
  const priceYuan = fenToYuan(item.price || 0)
  let priceText = `¥${priceYuan}`
  if (bizType === 'service') {
    const unit = String(item.priceUnit || '次')
    priceText = `¥${priceYuan}/${unit}`
  }
  let metaLine = ''
  if (bizType === 'product') {
    metaLine = `库存: ${item.stock != null ? item.stock : '-'}`
  } else {
    metaLine = '可预约'
  }
  const statusLabel = bizType === 'service' ? (isOn ? '可预约' : '已下架') : (isOn ? '出售中' : '已下架')
  const statusClass = bizType === 'service' ? (isOn ? 'pill--bookable' : 'pill--off') : (isOn ? 'pill--on' : 'pill--off')
  return {
    ...item,
    bizType,
    rowKey: `${bizType}_${item._id}`,
    priceText,
    metaLine,
    tagText: bizType === 'service' ? '服务' : '实物',
    tagClass: bizType === 'service' ? 'tag--service' : 'tag--physical',
    statusOn: isOn,
    statusLabel,
    statusClass
  }
}

Page({
  data: {
    merchantId: '',
    keyword: '',
    activeTab: 'all',
    tabs: [
      { id: 'all', label: '全部' },
      { id: 'on', label: '出售中' },
      { id: 'bookable', label: '可预约' },
      { id: 'off', label: '已下架' }
    ],
    list: [],
    page: 1,
    pageSize: 20,
    hasMore: true,
    loading: false,
    loadFailed: false,
    navigating: false,
    togglingKey: '',
    merchantMessageBadge: 0,
    selecting: false,
    selectedMap: {},
    selectedCount: 0
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const app = getApp()
    const merchantId = resolveMerchantId(app, options.merchantId)
    this.setData({ merchantId })
    const cacheKey = PageCache.buildKey('merchant:products:list', {
      v: 1,
      merchantId: String(merchantId || '').trim(),
      tab: String(this.data.activeTab || 'all'),
      keyword: String(this.data.keyword || '').trim(),
      pageSize: Number(this.data.pageSize || 20)
    })
    const cached = PageCache.get(cacheKey)
    if (cached && Array.isArray(cached.list)) {
      this.setData({
        list: cached.list,
        page: Number(cached.page || 1) || 1,
        hasMore: !!cached.hasMore,
        loadFailed: false
      })
      return
    }
    this.loadList(true)
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    refreshMerchantMessageBadge(this).catch(() => {})
    if (this.data.navigating) {
      this.setData({ navigating: false })
    }
    const app = getApp()
    if (app.globalData.merchantGoodsListDirty) {
      app.globalData.merchantGoodsListDirty = false
      this.loadList(true)
      return
    }

    // 返回本页：命中缓存则不重拉
    const cacheKey = PageCache.buildKey('merchant:products:list', {
      v: 1,
      merchantId: String(this.data.merchantId || '').trim(),
      tab: String(this.data.activeTab || 'all'),
      keyword: String(this.data.keyword || '').trim(),
      pageSize: Number(this.data.pageSize || 20)
    })
    const cached = PageCache.get(cacheKey)
    if (cached && Array.isArray(cached.list)) {
      this.setData({
        list: cached.list,
        page: Number(cached.page || 1) || 1,
        hasMore: !!cached.hasMore,
        loadFailed: false
      })
    }
  },

  onUnload() {
    if (this._searchTimer) clearTimeout(this._searchTimer)
  },

  onPullDownRefresh() {
    this.loadList(true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) this.loadList(false)
  },

  noop() {},

  onTabTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id || id === this.data.activeTab) return
    this.setData({ activeTab: id })
    const cacheKey = PageCache.buildKey('merchant:products:list', {
      v: 1,
      merchantId: String(this.data.merchantId || '').trim(),
      tab: String(id || 'all'),
      keyword: String(this.data.keyword || '').trim(),
      pageSize: Number(this.data.pageSize || 20)
    })
    const cached = PageCache.get(cacheKey)
    if (cached && Array.isArray(cached.list)) {
      this.setData({
        list: cached.list,
        page: Number(cached.page || 1) || 1,
        hasMore: !!cached.hasMore,
        loadFailed: false
      })
      return
    }
    this.loadList(true)
  },

  onKeywordInput(e) {
    const keyword = String(e.detail.value || '')
    this.setData({ keyword })
    if (this._searchTimer) clearTimeout(this._searchTimer)
    this._searchTimer = setTimeout(() => {
      const cacheKey = PageCache.buildKey('merchant:products:list', {
        v: 1,
        merchantId: String(this.data.merchantId || '').trim(),
        tab: String(this.data.activeTab || 'all'),
        keyword: String(this.data.keyword || '').trim(),
        pageSize: Number(this.data.pageSize || 20)
      })
      const cached = PageCache.get(cacheKey)
      if (cached && Array.isArray(cached.list)) {
        this.setData({
          list: cached.list,
          page: Number(cached.page || 1) || 1,
          hasMore: !!cached.hasMore,
          loadFailed: false
        })
        return
      }
      this.loadList(true)
    }, 380)
  },

  onKeywordConfirm() {
    this.loadList(true)
  },

  onClearKeyword() {
    if (!this.data.keyword) return
    this.setData({ keyword: '' })
    this.loadList(true)
  },

  onAddTap() {
    const mid = encodeURIComponent(String(this.data.merchantId || '').trim())
    wx.navigateTo({
      url: `/pages/merchant/goods-edit/goods-edit?merchantId=${mid}`
    })
  },

  onDeleteTap() {
    if (!this.data.selecting) {
      this.setData({ selecting: true, selectedMap: {}, selectedCount: 0 })
      wx.showToast({ title: '长按选择要删除的项', icon: 'none' })
      return
    }
    if (this.data.selectedCount <= 0) {
      this.setData({ selecting: false, selectedMap: {}, selectedCount: 0 })
      return
    }
    wx.showModal({
      title: '删除确认',
      content: `确定删除已选的 ${this.data.selectedCount} 项吗？该操作不可恢复。`,
      confirmText: '删除',
      confirmColor: '#e54d42',
      success: (res) => {
        if (res.confirm) this.deleteSelected()
      }
    })
  },

  onCardLongPress(e) {
    const key = String(e.currentTarget.dataset.rowkey || '').trim()
    if (!key) return
    if (!this.data.selecting) {
      this.setData({ selecting: true })
    }
    this.toggleSelectKey(key)
  },

  onCardSelectTap(e) {
    if (!this.data.selecting) return
    const key = String(e.currentTarget.dataset.rowkey || '').trim()
    if (!key) return
    this.toggleSelectKey(key)
  },

  toggleSelectKey(key) {
    const next = { ...(this.data.selectedMap || {}) }
    if (next[key]) delete next[key]
    else next[key] = true
    const count = Object.keys(next).length
    this.setData({ selectedMap: next, selectedCount: count })
    if (count === 0) {
      // 保持选择模式由用户点击删除按钮退出
    }
  },

  async deleteSelected() {
    const selectedMap = this.data.selectedMap || {}
    const keys = Object.keys(selectedMap).filter((k) => !!selectedMap[k])
    if (keys.length === 0) return
    const list = Array.isArray(this.data.list) ? this.data.list : []
    const picked = list.filter((row) => keys.includes(String(row.rowKey)))
    if (picked.length === 0) return
    try {
      wx.showLoading({ title: '删除中...' })
      let ok = 0
      for (const row of picked) {
        const biz = String(row.bizType || 'product')
        if (biz === 'service') {
          const res = await call('service', { action: 'merchantDelete', merchantId: this.data.merchantId, serviceId: row._id }, { showError: false })
          if (res && res.code === 0) ok += 1
        } else {
          const res = await call('product', { action: 'merchantDelete', merchantId: this.data.merchantId, productId: row._id }, { showError: false })
          if (res && res.code === 0) ok += 1
        }
      }
      wx.hideLoading()
      wx.showToast({ title: `已删除 ${ok} 项`, icon: 'none' })
      this.setData({ selecting: false, selectedMap: {}, selectedCount: 0 })
      this.loadList(true)
    } catch (e) {
      wx.hideLoading()
      wx.showToast({ title: '删除失败，请重试', icon: 'none' })
    }
  },

  onCardTap(e) {
    if (this.data.navigating) return
    if (this.data.selecting) {
      this.onCardSelectTap(e)
      return
    }
    const biz = String(e.currentTarget.dataset.biz || 'product')
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    const mid = encodeURIComponent(String(this.data.merchantId || '').trim())
    this.setData({ navigating: true })
    const url =
      biz === 'service'
        ? `/pages/merchant/goods-edit/goods-edit?merchantId=${mid}&mode=service&serviceId=${encodeURIComponent(id)}`
        : `/pages/merchant/goods-edit/goods-edit?merchantId=${mid}&mode=product&productId=${encodeURIComponent(id)}`
    wx.navigateTo({
      url,
      fail: () => this.setData({ navigating: false })
    })
  },

  onMoreTap(e) {
    const biz = String(e.currentTarget.dataset.biz || 'product')
    const id = String(e.currentTarget.dataset.id || '')
    const midEnc = encodeURIComponent(String(this.data.merchantId || '').trim())
    if (!id) return
    wx.showActionSheet({
      itemList: ['编辑', '查看用户端详情'],
      success: (res) => {
        if (res.tapIndex === 0) {
          this.setData({ navigating: true })
          const url =
            biz === 'service'
              ? `/pages/merchant/goods-edit/goods-edit?merchantId=${midEnc}&mode=service&serviceId=${encodeURIComponent(id)}`
              : `/pages/merchant/goods-edit/goods-edit?merchantId=${midEnc}&mode=product&productId=${encodeURIComponent(id)}`
          wx.navigateTo({
            url,
            fail: () => this.setData({ navigating: false })
          })
        } else if (res.tapIndex === 1) {
          this.setData({ navigating: true })
          const url =
            biz === 'service'
              ? `/pages/service/detail/detail?id=${encodeURIComponent(id)}`
              : `/pages/product/detail/detail?id=${encodeURIComponent(id)}`
          wx.navigateTo({
            url,
            fail: () => this.setData({ navigating: false })
          })
        }
      }
    })
  },

  async onStatusSwitch(e) {
    const biz = String(e.currentTarget.dataset.biz || 'product')
    const id = String(e.currentTarget.dataset.id || '')
    const mid = this.data.merchantId
    const nextOn = !!e.detail.value
    const nextStatus = nextOn ? 'on' : 'off'
    const key = `${biz}:${id}`
    if (!id || !mid || this.data.togglingKey) return
    this.setData({ togglingKey: key })
    try {
      const payload =
        biz === 'service'
          ? {
              action: 'merchantSetStatus',
              merchantId: mid,
              serviceId: id,
              nextStatus
            }
          : {
              action: 'merchantSetStatus',
              merchantId: mid,
              productId: id,
              nextStatus
            }
      const name = biz === 'service' ? 'service' : 'product'
      const res = await call(name, payload, { loading: true, loadingText: '保存中...' })
      if (res && res.code === 0) {
        wx.showToast({ title: nextOn ? '已上架' : '已下架', icon: 'success' })
        this.loadList(true)
      }
    } finally {
      this.setData({ togglingKey: '' })
    }
  },

  async loadList(refresh) {
    if (this.data.loading) return
    if (!this.data.merchantId) {
      wx.showToast({ title: '请先设置商户ID', icon: 'none' })
      return
    }
    const page = refresh ? 1 : this.data.page
    this.setData({ loading: true, loadFailed: false })
    try {
      const res = await call(
        'product',
        {
          action: 'getMerchantMerged',
          merchantId: this.data.merchantId,
          statusTab: this.data.activeTab,
          keyword: this.data.keyword.trim(),
          page,
          pageSize: this.data.pageSize
        },
        { showError: false }
      )
      if (res && res.code === 0) {
        const raw = res.data.list || []
        const append = raw.map(mapRow)
        const nextList = refresh ? append : this.data.list.concat(append)
        this.setData({
          list: nextList,
          page: page + 1,
          hasMore: !!res.data.hasMore,
          loadFailed: false
        })
        const cacheKey = PageCache.buildKey('merchant:products:list', {
          v: 1,
          merchantId: String(this.data.merchantId || '').trim(),
          tab: String(this.data.activeTab || 'all'),
          keyword: String(this.data.keyword || '').trim(),
          pageSize: Number(this.data.pageSize || 20)
        })
        PageCache.set(cacheKey, {
          list: nextList,
          page: page + 1,
          hasMore: !!res.data.hasMore
        })
      } else {
        this.setData({ loadFailed: true, list: refresh ? [] : this.data.list })
      }
    } catch (e) {
      this.setData({ loadFailed: true })
    } finally {
      this.setData({ loading: false })
    }
  },

  onRetryTap() {
    this.loadList(true)
  }
})
