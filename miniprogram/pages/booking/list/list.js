const { call } = require('../../../utils/request')
const { handleCancelApiResult } = require('../../../utils/cancelBizFeedback')
const { fenToYuan } = require('../../../utils/price')
const PageCache = require('../../../utils/page-cache')

const STATUS_TEXT_MAP = {
  unpaid: '待支付',
  pending_confirm: '待确认',
  confirmed: '已确认',
  pending_completion: '待确认完成',
  completed: '已完成',
  cancelled: '已取消',
  refunded: '已退款'
}

const STATUS_CLASS_MAP = {
  unpaid: 'status-unpaid',
  pending_confirm: 'status-pending',
  confirmed: 'status-confirmed',
  pending_completion: 'status-pending',
  completed: 'status-completed',
  cancelled: 'status-cancelled',
  refunded: 'status-refunded'
}

Page({
  data: {
    status: 'all',
    statusTabs: [
      { label: '全部', value: 'all' },
      { label: '待支付', value: 'unpaid' },
      { label: '待确认', value: 'pending_confirm' },
      { label: '已确认', value: 'confirmed' },
      { label: '已完成', value: 'completed' }
    ],
    list: [],
    displayedList: [],
    keyword: '',
    keywordInput: '',
    searchSummary: '',
    page: 1,
    pageSize: 10,
    hasMore: true,
    loading: false,
    loaded: false,
    loadFailed: false,
    entered: false,
    navigating: false,
    cancellingId: '',
    cancelDialogVisible: false,
    pendingCancelBookingId: ''
  },

  onLoad() {
    const status = String(this.data.status || 'all')
    const cacheKey = PageCache.buildKey('booking:list', { v: 1, status })
    const cached = PageCache.get(cacheKey)
    if (cached && Array.isArray(cached.list)) {
      this.setData({
        list: cached.list,
        displayedList: cached.displayedList || cached.list,
        page: Number(cached.page || 1) || 1,
        hasMore: !!cached.hasMore,
        loaded: true,
        loadFailed: false
      })
      return
    }
    this.loadList(true)
  },

  onShow() {
    if (this.data.navigating) { this.setData({ navigating: false }) }
    if (this.data.cancellingId) { this.setData({ cancellingId: '' }) }
    if (!this.data.entered) { this.setData({ entered: true }); return }
    // 每次回到此页都强制刷新
    this.loadList(true)
  },

  onPullDownRefresh() {
    this.loadList(true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) this.loadList(false)
  },

  onStatusChange(e) {
    const status = e.currentTarget.dataset.value || 'all'
    if (status === this.data.status) return
    this.setData({ status })
    // 切换 Tab 先读缓存，命中则秒出
    const cacheKey = PageCache.buildKey('booking:list', { v: 1, status })
    const cached = PageCache.get(cacheKey)
    if (cached && Array.isArray(cached.list)) {
      this.setData({
        list: cached.list,
        displayedList: cached.displayedList || cached.list,
        page: Number(cached.page || 1) || 1,
        hasMore: !!cached.hasMore,
        loaded: true,
        loadFailed: false
      })
      return
    }
    this.loadList(true)
  },

  applyFilter(keyword) {
    const text = String(keyword || '').trim().toLowerCase()
    const source = this.data.list || []
    if (!text) {
      this.setData({
        displayedList: source,
        searchSummary: ''
      })
      return
    }
    const filtered = source.filter((item) => {
      const bookingNo = String(item.bookingNo || '').toLowerCase()
      const serviceName = String(item.serviceName || '').toLowerCase()
      const merchantName = String(item.merchantName || '').toLowerCase()
      return bookingNo.includes(text) || serviceName.includes(text) || merchantName.includes(text)
    })
    this.setData({
      displayedList: filtered,
      searchSummary: `搜索“${keyword}”：共 ${filtered.length} 条`
    })
  },

  // Vant Search：输入变化同步 keywordInput（与键盘搜索、右侧「搜索」一致）
  onSearchChange(e) {
    const raw = e.detail
    const v = typeof raw === 'string' ? raw : (raw && raw.value != null ? String(raw.value) : '')
    this.setData({ keywordInput: v })
  },

  onSearchButtonTap() {
    if (this.data.loading) return
    wx.hideKeyboard()
    this.onSearchTap()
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

  async loadList(refresh) {
    if (this.data.loading) return
    this.setData({ loading: true, loadFailed: false })
    const page = refresh ? 1 : this.data.page

    try {
      const res = await call('booking', {
        action: 'getList',
        status: this.data.status,
        page,
        pageSize: this.data.pageSize
      })

      if (res && res.code === 0) {
        const append = (res.data.list || []).map((item) => ({
          ...item,
          priceText: fenToYuan(item.price || 0),
          statusText: STATUS_TEXT_MAP[item.status] || item.status || '未知状态',
          statusClass: STATUS_CLASS_MAP[item.status] || 'status-default',
          canCancel: ['unpaid', 'pending_confirm'].includes(item.status)
        }))
        const nextList = refresh ? append : this.data.list.concat(append)
        this.setData({
          list: nextList,
          page: page + 1,
          hasMore: res.data.hasMore,
          loaded: true
        })
        this.applyFilter(this.data.keywordInput || this.data.keyword || '')
        const cacheKey = PageCache.buildKey('booking:list', { v: 1, status: String(this.data.status || 'all') })
        PageCache.set(cacheKey, {
          list: nextList,
          displayedList: this.data.displayedList || nextList,
          page: page + 1,
          hasMore: !!res.data.hasMore
        })
      } else if (refresh) {
        this.setData({
          list: [],
          page: 1,
          hasMore: false,
          loaded: true,
          loadFailed: true
        })
      }
    } finally {
      this.setData({ loading: false })
    }
  },

  retryLoad() {
    this.loadList(true)
  },

  onCancelTap(e) {
    const bookingId = e.currentTarget.dataset.id || ''
    if (this.data.cancellingId) return
    if (!bookingId) return
    this.setData({
      pendingCancelBookingId: bookingId,
      cancelDialogVisible: true
    })
  },

  onCancelDialogConfirm() {
    const bookingId = this.data.pendingCancelBookingId
    this.setData({
      cancelDialogVisible: false,
      pendingCancelBookingId: ''
    })
    if (!bookingId) return
    this.performCancelBooking(bookingId)
  },

  onCancelDialogCancel() {
    this.setData({
      cancelDialogVisible: false,
      pendingCancelBookingId: ''
    })
  },

  onCancelDialogClose(e) {
    const action = e.detail
    this.setData({ cancelDialogVisible: false })
    if (action !== 'confirm') {
      this.setData({ pendingCancelBookingId: '' })
    }
  },

  async performCancelBooking(bookingId) {
    this.setData({ cancellingId: bookingId })
    try {
      const cancelRes = await call('booking', {
        action: 'cancel',
        bookingId,
        reason: '用户取消'
      }, { loading: true, loadingText: '取消预约中...', showError: false })

      handleCancelApiResult(cancelRes, {
        okToast: '预约已取消',
        onOk: () => this.loadList(true),
        refundFailTitle: '暂时无法取消预约',
        refundFailFallback: '退款未能完成，预约仍保持原状态。请稍后再试或联系客服。'
      })
    } finally {
      this.setData({ cancellingId: '' })
    }
  },

  onCopyBookingNoTap(e) {
    const bookingNo = String(e.currentTarget.dataset.no || '')
    if (!bookingNo) {
      wx.showToast({ title: '当前预约无编号', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: bookingNo,
      success: () => {
        wx.showToast({ title: '预约编号已复制', icon: 'success' })
      }
    })
  },

  onDetailTap(e) {
    if (this.data.navigating) return
    const bookingId = e.currentTarget.dataset.id || ''
    if (!bookingId) return
    this.setData({ navigating: true })
    wx.navigateTo({
      url: `/pages/booking/detail/detail?id=${bookingId}`,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
  }
})
