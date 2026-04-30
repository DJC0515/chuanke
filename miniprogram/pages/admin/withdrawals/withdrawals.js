const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')
const { fenToYuan } = require('../../../utils/price')

function formatTimeLabel(iso) {
  const s = String(iso || '').trim()
  if (!s) return '-'
  const d = new Date(s)
  if (!Number.isFinite(d.getTime())) return s
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

Page({
  data: {
    list: [],
    loading: false,
    statusPickerIndex: 0,
    statusLabels: [
      { value: 'all', label: '全部状态' },
      { value: 'pending_review', label: '待审核' },
      { value: 'approved', label: '待打款' },
      { value: 'paid', label: '已打款' },
      { value: 'rejected', label: '已驳回' }
    ],
    actingId: ''
  },

  onLoad() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    this.loadList()
  },

  onShow() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    this.loadList()
  },

  onPullDownRefresh() {
    this.loadList().finally(() => wx.stopPullDownRefresh())
  },

  onStatusFilterChange(e) {
    const idx = Number(e.detail.value || 0)
    this.setData({ statusPickerIndex: idx })
    this.loadList()
  },

  async loadList() {
    if (this.data.loading) return
    this.setData({ loading: true })
    try {
      const statusFilter = this.data.statusLabels[this.data.statusPickerIndex].value
      const res = await call(
        'finance',
        {
          action: 'adminListWithdrawals',
          page: 1,
          pageSize: 30,
          statusFilter
        },
        { showError: true }
      )
      if (!res || res.code !== 0) return
      const rows = Array.isArray(res.data && res.data.list) ? res.data.list : []
      this.setData({
        list: rows.map((row) => ({
          ...row,
          applyAmountText: fenToYuan(row.applyAmount || 0),
          arrivalAmountText: fenToYuan(row.arrivalAmount || 0),
          createTimeText: formatTimeLabel(row.createTime),
          reviewTimeText: formatTimeLabel(row.reviewTime),
          paidTimeText: formatTimeLabel(row.paidTime)
        }))
      })
    } finally {
      this.setData({ loading: false })
    }
  },

  onCopyTradeNoTap(e) {
    const tradeNo = String(e.currentTarget.dataset.tradeNo || '').trim()
    if (!tradeNo) {
      wx.showToast({ title: '暂无打款单号', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: tradeNo,
      success: () => wx.showToast({ title: '打款单号已复制', icon: 'success' }),
      fail: () => wx.showToast({ title: '复制失败', icon: 'none' })
    })
  },

  onApproveTap(e) {
    const withdrawId = String(e.currentTarget.dataset.id || '')
    if (!withdrawId) return
    wx.showModal({
      title: '审核通过',
      content: '确认该提现申请资料无误，进入待打款状态？',
      success: async (r) => {
        if (!r.confirm) return
        this.setData({ actingId: withdrawId })
        try {
          const res = await call('finance', { action: 'adminApproveWithdrawal', withdrawId }, { showError: true })
          if (!res || res.code !== 0) return
          wx.showToast({ title: '已通过审核', icon: 'success' })
          await this.loadList()
        } finally {
          this.setData({ actingId: '' })
        }
      }
    })
  },

  onRejectTap(e) {
    const withdrawId = String(e.currentTarget.dataset.id || '')
    if (!withdrawId) return
    wx.showModal({
      title: '驳回提现',
      editable: true,
      placeholderText: '请输入驳回原因',
      success: async (r) => {
        const rejectReason = String(r.content || '').trim()
        if (!r.confirm) return
        if (!rejectReason) {
          wx.showToast({ title: '请填写驳回原因', icon: 'none' })
          return
        }
        this.setData({ actingId: withdrawId })
        try {
          const res = await call(
            'finance',
            { action: 'adminRejectWithdrawal', withdrawId, rejectReason },
            { showError: true }
          )
          if (!res || res.code !== 0) return
          wx.showToast({ title: '已驳回', icon: 'success' })
          await this.loadList()
        } finally {
          this.setData({ actingId: '' })
        }
      }
    })
  },

  onPaidTap(e) {
    const withdrawId = String(e.currentTarget.dataset.id || '')
    if (!withdrawId) return
    wx.showModal({
      title: '确认打款',
      editable: true,
      placeholderText: '可选填写打款单号，留空自动生成',
      success: async (r) => {
        if (!r.confirm) return
        const tradeNo = String(r.content || '').trim()
        this.setData({ actingId: withdrawId })
        try {
          const res = await call(
            'finance',
            { action: 'adminMarkWithdrawalPaid', withdrawId, tradeNo },
            { showError: true }
          )
          if (!res || res.code !== 0) return
          wx.showToast({ title: '已记为打款成功', icon: 'success' })
          await this.loadList()
        } finally {
          this.setData({ actingId: '' })
        }
      }
    })
  }
})
