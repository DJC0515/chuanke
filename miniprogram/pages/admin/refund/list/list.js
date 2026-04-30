const { call } = require('../../../../utils/request')
const { guardRole } = require('../../../../utils/role-guard')
const { fenToYuan } = require('../../../../utils/price')
const { getAdminStatusLabel, REFUND_STATUS } = require('../../../../utils/refund-status')

Page({
  data: {
    status: 'all',
    statusTabs: [
      { label: '全部', value: 'all' },
      { label: '待仲裁', value: 'arbitration' },
      { label: '已完结', value: 'done' }
    ],
    list: [],
    page: 1,
    pageSize: 20,
    hasMore: true,
    loading: false,
    arbitratingId: ''
  },

  onLoad() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    this.loadList(true)
  },

  onShow() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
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
    this.setData({ status, page: 1, list: [], hasMore: true })
    this.loadList(true)
  },

  async loadList(refresh) {
    if (this.data.loading) return
    this.setData({ loading: true })
    const page = refresh ? 1 : this.data.page
    try {
      const res = await call('refund', {
        action: 'adminListArbitrations',
        status: this.data.status,
        page,
        pageSize: this.data.pageSize
      })
      if (res && res.code === 0) {
        const mapped = (res.data.list || []).map(mapArbitrationRow)
        const nextList = refresh ? mapped : this.data.list.concat(mapped)
        this.setData({
          list: nextList,
          page: page + 1,
          hasMore: res.data.hasMore
        })
      }
    } finally { this.setData({ loading: false }) }
  },

  async onArbitrateTap(e) {
    const orderId = String(e.currentTarget.dataset.id || '')
    if (!orderId || this.data.arbitratingId) return
    this.setData({ arbitratingId: orderId })

    wx.showActionSheet({
      itemList: ['支持买家退款', '驳回买家申请（支持商家）'],
      success: async (res) => {
        const decision = res.tapIndex === 0 ? 'approve_user' : 'approve_merchant'
        const label = res.tapIndex === 0 ? '支持买家退款' : '驳回买家申请'
        try {
          const resp = await call('refund', {
            action: 'adminArbitrate',
            orderId,
            decision
          }, { loading: true, loadingText: '提交中...' })
          if (resp && resp.code === 0) {
            wx.showToast({ title: '仲裁已完成', icon: 'success' })
            this.loadList(true)
          } else {
            wx.showToast({ title: resp?.message || '操作失败', icon: 'none' })
          }
        } finally { this.setData({ arbitratingId: '' }) }
      },
      fail: () => { this.setData({ arbitratingId: '' }) }
    })
  },

  onDetailTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    wx.navigateTo({ url: `/pages/admin/refund/detail/detail?orderId=${id}` })
  }
})

function mapArbitrationRow(raw) {
  const now = Date.now()
  const deadlineMs = raw.refundArbitrationDeadline ? new Date(raw.refundArbitrationDeadline).getTime() : 0
  const hoursRemaining = deadlineMs ? Math.max(0, (deadlineMs - now) / 3600000) : null
  const isUrgent = hoursRemaining != null && hoursRemaining < 2
  const statusLabel = getAdminStatusLabel(raw.refundApplyStatus, hoursRemaining)
  const items = Array.isArray(raw.items) ? raw.items : []
  const firstItem = items[0] || {}

  return {
    ...raw,
    _id: String(raw._id || ''),
    orderNo: String(raw.orderNo || ''),
    merchantName: String(raw.merchantName || ''),
    statusLabel,
    isUrgent,
    isArbitrating: raw.refundApplyStatus === REFUND_STATUS.PLATFORM_ARBITRATION,
    itemName: String(firstItem.name || '商品'),
    refundAmountText: Number(raw.refundRequestedAmount || 0) > 0 ? fenToYuan(raw.refundRequestedAmount || 0) : '',
    refundReason: String(raw.refundReason || ''),
    arbitrationReason: String(raw.refundArbitrationReason || ''),
    hoursRemaining: hoursRemaining != null ? hoursRemaining.toFixed(1) : '--',
    applyTimeText: raw.refundArbitrationTime ? formatShort(raw.refundArbitrationTime) : (raw.refundApplyTime ? formatShort(raw.refundApplyTime) : '')
  }
}

function formatShort(t) {
  const s = String(t || '').replace('T', ' ').slice(0, 16)
  return s || ''
}
