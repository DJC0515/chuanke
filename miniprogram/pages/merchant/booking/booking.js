const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { guardRole } = require('../../../utils/role-guard')
const { resolveMerchantId, getMerchantId } = require('../../../utils/app-session')
const PageCache = require('../../../utils/page-cache')

const STATUS_TEXT_MAP = {
  unpaid: '待支付',
  pending_confirm: '待确认',
  confirmed: '已确认',
  pending_completion: '待买家确认',
  completed: '已完成',
  cancelled: '已取消'
}

const STATUS_CLASS_MAP = {
  unpaid: 'status-unpaid',
  pending_confirm: 'status-pending',
  confirmed: 'status-confirmed',
  pending_completion: 'status-pending',
  completed: 'status-completed',
  cancelled: 'status-cancelled'
}

const ACTION_LOADING_TEXT_MAP = {
  confirm: '确认预约中...',
  reject: '拒绝预约中...',
  complete: '标记完成中...'
}

const ACTION_SUCCESS_TEXT_MAP = {
  confirm: '预约已确认',
  reject: '预约已拒绝',
  complete: '已通知买家'
}

Page({
  data: {
    merchantId: '',
    status: 'all',
    statusTabs: [
      { label: '全部', value: 'all' },
      { label: '待确认', value: 'pending_confirm' },
      { label: '已确认', value: 'confirmed' },
      { label: '已完成', value: 'completed' },
      { label: '已取消', value: 'cancelled' }
    ],
    list: [],
    page: 1,
    pageSize: 10,
    hasMore: true,
    loading: false,
    entered: false,
    actionSubmittingKey: '',
    navigating: false,
    showDetail: false,
    currentBooking: null,
    showRejectDialog: false,
    rejectReason: '',
    actionDialogVisible: false,
    actionDialogType: '',
    actionDialogBookingId: '',
    actionDialogTitle: '',
    actionDialogMessage: '',
    shopName: ''
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const app = getApp()
    const merchantId = resolveMerchantId(app, options.merchantId)
    const initStatus = String(options.status || '').trim()
    const allowed = new Set(['all', 'pending_confirm', 'confirmed', 'completed', 'cancelled'])
    const next = { merchantId }
    if (initStatus && allowed.has(initStatus)) next.status = initStatus
    this.setData(next)
    if (merchantId) getApp().setMerchantId(merchantId)
    const forceRefresh = String(options.forceRefresh || options.refresh || '').trim() === '1'

    const cacheKey = PageCache.buildKey('merchant:booking:list', {
      v: 1,
      merchantId: String(merchantId || '').trim(),
      status: String(next.status || 'all')
    })
    const cached = PageCache.getEvenIfStale(cacheKey)
    if (!forceRefresh && cached && Array.isArray(cached.list)) {
      this.setData({ shopName: String(cached.shopName || ''), list: cached.list, page: Number(cached.page || 1) || 1, hasMore: !!cached.hasMore })
      this.loadShopMetaThenList({ force: false })
    } else {
      this.loadShopMetaThenList({ force: false })
    }
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    if (this.data.navigating) { this.setData({ navigating: false }) }
    if (this.data.actionSubmittingKey) { this.setData({ actionSubmittingKey: '' }) }
    if (!this.data.entered) { this.setData({ entered: true }); return }
    const nextMerchantId = getMerchantId(getApp())
    if (!nextMerchantId) return
    if (nextMerchantId !== this.data.merchantId) {
      this.setData({ merchantId: nextMerchantId })
      if (nextMerchantId) getApp().setMerchantId(nextMerchantId)
    }
    // 每次回到此页都强制刷新
    this.loadShopMetaThenList({ force: false })
  },

  onPullDownRefresh() {
    this.loadShopMetaThenList({ force: true }).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) this.loadList(false)
  },

  async loadShopMetaThenList(options = {}) {
    const mid = String(this.data.merchantId || '').trim()
    if (!mid) {
      this.setData({ shopName: '' })
      return
    }
    const { force = false } = options
    const metaKey = PageCache.buildKey('merchant:shopMeta', { v: 1, merchantId: mid })
    if (!force) {
      const cachedMeta = PageCache.get(metaKey)
      if (cachedMeta && cachedMeta.shopName) {
        this.setData({ shopName: String(cachedMeta.shopName || '本店') })
        this.loadList(true)
        return
      }
    }
    const res = await call('merchant', { action: 'getById', merchantId: mid }, { showError: false })
    let shopName = ''
    if (res && res.code === 0 && res.data) {
      shopName = String(res.data.name || '').trim()
    }
    this.setData({ shopName: shopName || '本店' })
    PageCache.set(metaKey, { shopName: shopName || '本店' })
    this.loadList(true)
  },

  onMessageTap() {
    const mid = String(this.data.merchantId || '').trim()
    if (!mid) return
    wx.navigateTo({
      url: `/pages/merchant/buyer-messages/buyer-messages?merchantId=${encodeURIComponent(mid)}`
    })
  },

  onStatusChange(e) {
    const status = e.currentTarget.dataset.value || 'all'
    if (status === this.data.status) return
    this.setData({ status })
    const cacheKey = PageCache.buildKey('merchant:booking:list', {
      v: 1,
      merchantId: String(this.data.merchantId || '').trim(),
      status: String(status || 'all')
    })
    const cached = PageCache.get(cacheKey)
    if (cached && Array.isArray(cached.list)) {
      this.setData({
        shopName: String(cached.shopName || this.data.shopName || ''),
        list: cached.list,
        page: Number(cached.page || 1) || 1,
        hasMore: !!cached.hasMore
      })
      return
    }
    this.loadList(true)
  },

  async loadList(refresh) {
    if (this.data.loading) return
    if (!this.data.merchantId) {
      wx.showToast({ title: '未获取到店铺信息，请从商户工作台进入', icon: 'none' })
      return
    }
    this.setData({ loading: true })
    const page = refresh ? 1 : this.data.page

    try {
      const res = await call('booking', {
        action: 'getMerchantBookings',
        merchantId: this.data.merchantId,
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
          paymentMethodText: '微信支付'
        }))
        const nextList = refresh ? append : this.data.list.concat(append)
        this.setData({
          list: nextList,
          page: page + 1,
          hasMore: res.data.hasMore
        })
        const cacheKey = PageCache.buildKey('merchant:booking:list', {
          v: 1,
          merchantId: String(this.data.merchantId || '').trim(),
          status: String(this.data.status || 'all')
        })
        PageCache.set(cacheKey, {
          shopName: this.data.shopName || '本店',
          list: nextList,
          page: page + 1,
          hasMore: !!res.data.hasMore
        })
      }
    } finally {
      this.setData({ loading: false })
    }
  },

  onConfirmTap(e) {
    if (this.data.actionSubmittingKey) return
    const id = e.currentTarget.dataset.id || ''
    if (!id) return
    this.setData({
      actionDialogVisible: true,
      actionDialogType: 'confirm',
      actionDialogBookingId: id,
      actionDialogTitle: '确认预约',
      actionDialogMessage: '确认后预约将进入“已确认”状态，是否继续？'
    })
  },

  onRejectTap(e) {
    if (this.data.actionSubmittingKey) return
    const id = e.currentTarget.dataset.id || ''
    if (!id) return
    const currentBooking = this.data.list.find((item) => item._id === id) || null
    if (!currentBooking) {
      wx.showToast({ title: '预约数据异常，请刷新后重试', icon: 'none' })
      return
    }
    this.setData({
      showRejectDialog: true,
      rejectReason: '',
      currentBooking
    })
  },

  onCompleteTap(e) {
    if (this.data.actionSubmittingKey) return
    const id = e.currentTarget.dataset.id || ''
    if (!id) return
    this.setData({
      actionDialogVisible: true,
      actionDialogType: 'complete',
      actionDialogBookingId: id,
      actionDialogTitle: '通知买家确认完成',
      actionDialogMessage: '将通知买家确认服务是否已完成，买家确认后订单才会标记为完成。是否继续？'
    })
  },

  // 状态变更二次确认：统一使用 van-dialog，避免误触触发状态流转
  onActionDialogConfirm() {
    const action = this.data.actionDialogType
    const bookingId = this.data.actionDialogBookingId
    this.setData({
      actionDialogVisible: false,
      actionDialogType: '',
      actionDialogBookingId: ''
    })
    if (!action || !bookingId) return
    this.updateStatus(action, bookingId)
  },

  onActionDialogCancel() {
    this.setData({
      actionDialogVisible: false,
      actionDialogType: '',
      actionDialogBookingId: ''
    })
  },

  onActionDialogClose(e) {
    const action = e.detail
    if (action !== 'confirm') {
      this.onActionDialogCancel()
    }
  },

  async updateStatus(action, bookingId, extraData = {}) {
    const submitKey = `${action}:${bookingId}`
    if (this.data.actionSubmittingKey) return
    this.setData({ actionSubmittingKey: submitKey })
    try {
      const res = await call('booking', {
        action,
        bookingId,
        merchantId: this.data.merchantId,
        ...extraData
      }, { loading: true, loadingText: ACTION_LOADING_TEXT_MAP[action] || '处理中...' })

      if (res && res.code === 0) {
        wx.showToast({ title: ACTION_SUCCESS_TEXT_MAP[action] || '操作成功', icon: 'success' })
        // 即时本地更新
        const nextStatus = action === 'confirm' ? 'confirmed'
          : (action === 'reject' ? 'cancelled' : (action === 'complete' ? 'pending_completion' : ''))
        const list = (this.data.list || []).map((item) => {
          if (String(item._id) !== bookingId) return item
          return {
            ...item,
            status: nextStatus,
            statusText: STATUS_TEXT_MAP[nextStatus] || nextStatus,
            statusClass: STATUS_CLASS_MAP[nextStatus] || 'status-default'
          }
        })
        this.setData({
          list,
          showDetail: false,
          showRejectDialog: false
        })
        // 后台静默同步
        this.loadList(true)
      } else {
        wx.showToast({ title: (res && res.message) || '操作失败，请重试', icon: 'none' })
      }
    } catch (e) {
      wx.showToast({ title: '网络异常，请重试', icon: 'none' })
    } finally {
      this.setData({ actionSubmittingKey: '' })
    }
  },

  onCardTap(e) {
    const id = e.currentTarget.dataset.id || ''
    if (!id) return
    const currentBooking = this.data.list.find((item) => item._id === id) || null
    if (!currentBooking) return
    this.setData({
      showDetail: true,
      currentBooking
    })
  },

  onOpenDetailPage() {
    if (this.data.navigating) return
    const booking = this.data.currentBooking
    if (!booking) return
    this.setData({ navigating: true })
    wx.navigateTo({
      url: `/pages/merchant/booking-detail/detail?id=${booking._id}&merchantId=${this.data.merchantId}`,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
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

  closeDetail() {
    this.setData({
      showDetail: false,
      currentBooking: null
    })
  },

  closeRejectDialog() {
    this.setData({
      showRejectDialog: false,
      rejectReason: ''
    })
  },

  onRejectReasonInput(e) {
    this.setData({ rejectReason: e.detail.value })
  },

  noop() {},

  submitReject() {
    if (this.data.actionSubmittingKey) return
    const booking = this.data.currentBooking
    if (!booking) return
    const reason = (this.data.rejectReason || '').trim()
    if (!reason) {
      wx.showToast({ title: '请输入拒绝原因', icon: 'none' })
      return
    }
    this.updateStatus('reject', booking._id, { reason })
  }
})
