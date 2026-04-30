const { call } = require('../../../utils/request')
const { fenToYuan, yuanToFen } = require('../../../utils/price')
const { guardRole } = require('../../../utils/role-guard')
const { refreshMerchantMessageBadge } = require('../../../utils/merchant-message-badge')
const { resolveMerchantId, getMerchantId } = require('../../../utils/app-session')
const PageCache = require('../../../utils/page-cache')

function formatTimeLabel(iso) {
  const s = String(iso || '').trim()
  if (!s) return '-'
  const d = new Date(s)
  if (!Number.isFinite(d.getTime())) return s
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatOverviewView(overview = {}) {
  return {
    withdrawableBalanceText: fenToYuan(overview.withdrawableBalance || 0),
    pendingSettleAmountText: fenToYuan(overview.pendingSettleAmount || 0),
    frozenAmountText: fenToYuan(overview.frozenAmount || 0),
    totalIncomeAmountText: fenToYuan(overview.totalIncomeAmount || 0),
    totalExpenseAmountText: fenToYuan(overview.totalExpenseAmount || 0),
    lastIncomeTimeText: formatTimeLabel(overview.lastIncomeTime || '')
  }
}

Page({
  data: {
    merchantId: '',
    loadingOverview: false,
    loadingList: false,
    messageBadge: 0,
    overview: {
      withdrawableBalance: 0,
      pendingSettleAmount: 0,
      frozenAmount: 0,
      totalIncomeAmount: 0,
      totalExpenseAmount: 0,
      lastIncomeTime: ''
    },
    overviewView: {
      withdrawableBalanceText: '0.00',
      pendingSettleAmountText: '0.00',
      frozenAmountText: '0.00',
      totalIncomeAmountText: '0.00',
      totalExpenseAmountText: '0.00',
      lastIncomeTimeText: '-'
    },
    rangeOptions: [
      { value: 'week', label: '近7天' },
      { value: 'month', label: '近30天' },
      { value: 'quarter', label: '近90天' },
      { value: 'all', label: '全部' }
    ],
    typeOptions: [
      { value: 'all', label: '全部' },
      { value: 'income', label: '收入' },
      { value: 'expense', label: '支出' }
    ],
    withdrawTypeOptions: [
      { value: 'bank', label: '银行卡' },
      { value: 'wechat', label: '微信号' },
      { value: 'alipay', label: '支付宝' }
    ],
    withdrawStatusOptions: [
      { value: 'all', label: '全部状态' },
      { value: 'pending_review', label: '待审核' },
      { value: 'approved', label: '待打款' },
      { value: 'paid', label: '已打款' },
      { value: 'rejected', label: '已驳回' }
    ],
    rangeIndex: 1,
    typeIndex: 0,
    list: [],
    page: 1,
    pageSize: 20,
    hasMore: false,
    submittingWithdraw: false,
    loadingWithdraws: false,
    withdrawTypeIndex: 0,
    withdrawStatusIndex: 0,
    withdrawForm: {
      amountYuan: '',
      accountName: '',
      accountHolder: '',
      accountNo: '',
      remark: ''
    },
    withdrawList: []
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const merchantId = resolveMerchantId(getApp(), options.merchantId)
    this.setData({ merchantId })
    this.reloadAll({ force: false })
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    refreshMerchantMessageBadge(this).catch(() => {})
    const nextId = getMerchantId(getApp())
    if (nextId && nextId !== this.data.merchantId) {
      this.setData({ merchantId: nextId })
      this.reloadAll({ force: false })
      return
    }

    // 返回本页：优先用缓存秒开，后台静默刷新
    const mid = String(this.data.merchantId || '').trim()
    if (mid) {
      const cacheKey = PageCache.buildKey('merchant:finance:all', {
        v: 1,
        merchantId: mid,
        rangeIndex: Number(this.data.rangeIndex || 0),
        typeIndex: Number(this.data.typeIndex || 0),
        withdrawStatusIndex: Number(this.data.withdrawStatusIndex || 0)
      })
      const cached = PageCache.getEvenIfStale(cacheKey)
      if (cached && typeof cached === 'object') {
        this.setData({
          overview: cached.overview || this.data.overview,
          overviewView: cached.overviewView || this.data.overviewView,
          list: Array.isArray(cached.list) ? cached.list : this.data.list,
          page: Number(cached.page || this.data.page || 1) || 1,
          hasMore: !!cached.hasMore,
          withdrawList: Array.isArray(cached.withdrawList) ? cached.withdrawList : this.data.withdrawList
        })
      }
      // 后台静默刷新最新数据
      this.reloadAll({ force: false })
    }
  },

  onPullDownRefresh() {
    this.reloadAll({ force: true }).finally(() => wx.stopPullDownRefresh())
  },

  async reloadAll(options = {}) {
    const { force = false } = options
    const mid = String(this.data.merchantId || '').trim()
    const cacheKey = PageCache.buildKey('merchant:finance:all', {
      v: 1,
      merchantId: mid,
      rangeIndex: Number(this.data.rangeIndex || 0),
      typeIndex: Number(this.data.typeIndex || 0),
      withdrawStatusIndex: Number(this.data.withdrawStatusIndex || 0)
    })

    if (!force && mid) {
      const cached = PageCache.get(cacheKey)
      if (cached && typeof cached === 'object') {
        this.setData({
          overview: cached.overview || this.data.overview,
          overviewView: cached.overviewView || this.data.overviewView,
          list: Array.isArray(cached.list) ? cached.list : this.data.list,
          page: Number(cached.page || this.data.page || 1) || 1,
          hasMore: !!cached.hasMore,
          withdrawList: Array.isArray(cached.withdrawList) ? cached.withdrawList : this.data.withdrawList
        })
        return
      }
    }

    await Promise.all([this.loadOverview(), this.loadLedger(true), this.loadWithdrawList()])

    if (mid) {
      PageCache.set(cacheKey, {
        overview: this.data.overview,
        overviewView: this.data.overviewView,
        list: this.data.list || [],
        page: this.data.page || 1,
        hasMore: !!this.data.hasMore,
        withdrawList: this.data.withdrawList || []
      })
    }
  },

  async loadOverview() {
    if (!this.data.merchantId || this.data.loadingOverview) return
    this.setData({ loadingOverview: true })
    try {
      const res = await call(
        'finance',
        { action: 'getOverview', merchantId: this.data.merchantId },
        { showError: true }
      )
      if (!res || res.code !== 0) return
      const overview = res.data || this.data.overview
      this.setData({
        overview,
        overviewView: formatOverviewView(overview)
      })
    } finally {
      this.setData({ loadingOverview: false })
    }
  },

  onRangeChange(e) {
    const idx = Number(e.detail.value || 0)
    this.setData({ rangeIndex: idx })
    const mid = String(this.data.merchantId || '').trim()
    const cacheKey = PageCache.buildKey('merchant:finance:all', {
      v: 1,
      merchantId: mid,
      rangeIndex: Number(idx || 0),
      typeIndex: Number(this.data.typeIndex || 0),
      withdrawStatusIndex: Number(this.data.withdrawStatusIndex || 0)
    })
    const cached = mid ? PageCache.get(cacheKey) : null
    if (cached && Array.isArray(cached.list)) {
      this.setData({
        overview: cached.overview || this.data.overview,
        overviewView: cached.overviewView || this.data.overviewView,
        list: cached.list,
        page: Number(cached.page || 1) || 1,
        hasMore: !!cached.hasMore,
        withdrawList: Array.isArray(cached.withdrawList) ? cached.withdrawList : this.data.withdrawList
      })
      return
    }
    this.loadLedger(true)
  },

  onTypeChange(e) {
    const idx = Number(e.detail.value || 0)
    this.setData({ typeIndex: idx })
    const mid = String(this.data.merchantId || '').trim()
    const cacheKey = PageCache.buildKey('merchant:finance:all', {
      v: 1,
      merchantId: mid,
      rangeIndex: Number(this.data.rangeIndex || 0),
      typeIndex: Number(idx || 0),
      withdrawStatusIndex: Number(this.data.withdrawStatusIndex || 0)
    })
    const cached = mid ? PageCache.get(cacheKey) : null
    if (cached && Array.isArray(cached.list)) {
      this.setData({
        overview: cached.overview || this.data.overview,
        overviewView: cached.overviewView || this.data.overviewView,
        list: cached.list,
        page: Number(cached.page || 1) || 1,
        hasMore: !!cached.hasMore,
        withdrawList: Array.isArray(cached.withdrawList) ? cached.withdrawList : this.data.withdrawList
      })
      return
    }
    this.loadLedger(true)
  },

  async loadLedger(refresh) {
    if (!this.data.merchantId || this.data.loadingList) return
    const page = refresh ? 1 : this.data.page
    const rangeKey = this.data.rangeOptions[this.data.rangeIndex].value
    const typeFilter = this.data.typeOptions[this.data.typeIndex].value
    this.setData({ loadingList: true })
    try {
      const res = await call(
        'finance',
        {
          action: 'getLedgerList',
          merchantId: this.data.merchantId,
          page,
          pageSize: this.data.pageSize,
          rangeKey,
          typeFilter
        },
        { showError: true }
      )
      if (!res || res.code !== 0) return
      const data = res.data || {}
      const rows = Array.isArray(data.list) ? data.list : []
      const mapped = rows.map((row) => ({
        ...row,
        amountText: fenToYuan(row.amount || 0),
        occurTimeText: formatTimeLabel(row.occurTime || ''),
        directionClass: row.direction === 'income' ? 'money-in' : 'money-out',
        directionSign: row.direction === 'income' ? '+' : '-'
      }))
      this.setData({
        list: refresh ? mapped : this.data.list.concat(mapped),
        page: Number(data.page || page),
        hasMore: Boolean(data.hasMore)
      })

      // 更新缓存（同筛选条件下）
      const mid = String(this.data.merchantId || '').trim()
      if (mid) {
        const cacheKey = PageCache.buildKey('merchant:finance:all', {
          v: 1,
          merchantId: mid,
          rangeIndex: Number(this.data.rangeIndex || 0),
          typeIndex: Number(this.data.typeIndex || 0),
          withdrawStatusIndex: Number(this.data.withdrawStatusIndex || 0)
        })
        PageCache.set(cacheKey, {
          overview: this.data.overview,
          overviewView: this.data.overviewView,
          list: this.data.list || [],
          page: this.data.page || 1,
          hasMore: !!this.data.hasMore,
          withdrawList: this.data.withdrawList || []
        })
      }
    } finally {
      this.setData({ loadingList: false })
    }
  },

  onLoadMoreTap() {
    if (!this.data.hasMore || this.data.loadingList) return
    this.loadLedger(false)
  },

  onWithdrawAmountInput(e) {
    this.setData({ 'withdrawForm.amountYuan': String(e.detail.value || '').replace(/[^\d.]/g, '') })
  },

  onWithdrawNameInput(e) {
    this.setData({ 'withdrawForm.accountName': String(e.detail.value || '') })
  },

  onWithdrawHolderInput(e) {
    this.setData({ 'withdrawForm.accountHolder': String(e.detail.value || '') })
  },

  onWithdrawAccountInput(e) {
    this.setData({ 'withdrawForm.accountNo': String(e.detail.value || '').trim() })
  },

  onWithdrawRemarkInput(e) {
    this.setData({ 'withdrawForm.remark': String(e.detail.value || '') })
  },

  onWithdrawTypeChange(e) {
    this.setData({ withdrawTypeIndex: Number(e.detail.value || 0) })
  },

  onWithdrawStatusChange(e) {
    const idx = Number(e.detail.value || 0)
    this.setData({ withdrawStatusIndex: idx }, () => {
      const mid = String(this.data.merchantId || '').trim()
      const cacheKey = PageCache.buildKey('merchant:finance:all', {
        v: 1,
        merchantId: mid,
        rangeIndex: Number(this.data.rangeIndex || 0),
        typeIndex: Number(this.data.typeIndex || 0),
        withdrawStatusIndex: Number(idx || 0)
      })
      const cached = mid ? PageCache.get(cacheKey) : null
      if (cached && Array.isArray(cached.withdrawList)) {
        this.setData({
          overview: cached.overview || this.data.overview,
          overviewView: cached.overviewView || this.data.overviewView,
          list: Array.isArray(cached.list) ? cached.list : this.data.list,
          page: Number(cached.page || this.data.page || 1) || 1,
          hasMore: !!cached.hasMore,
          withdrawList: cached.withdrawList
        })
        return
      }
      this.loadWithdrawList()
    })
  },

  fillWithdrawAll() {
    this.setData({
      'withdrawForm.amountYuan': this.data.overviewView.withdrawableBalanceText
    })
  },

  async onSubmitWithdrawTap() {
    if (this.data.submittingWithdraw) return
    const type = this.data.withdrawTypeOptions[this.data.withdrawTypeIndex].value
    const form = this.data.withdrawForm || {}
    const applyAmount = yuanToFen(form.amountYuan)
    if (applyAmount <= 0) {
      wx.showToast({ title: '请输入正确提现金额', icon: 'none' })
      return
    }
    this.setData({ submittingWithdraw: true })
    try {
      const res = await call(
        'finance',
        {
          action: 'applyWithdraw',
          merchantId: this.data.merchantId,
          applyAmount,
          accountType: type,
          accountName: form.accountName,
          accountHolder: form.accountHolder,
          accountNo: form.accountNo,
          remark: form.remark
        },
        { loading: true, loadingText: '提交中...', showError: true }
      )
      if (!res || res.code !== 0) return
      wx.showToast({ title: '提现申请已提交', icon: 'success' })
      this.setData({
        withdrawForm: {
          amountYuan: '',
          accountName: form.accountName,
          accountHolder: form.accountHolder,
          accountNo: form.accountNo,
          remark: ''
        }
      })
      await Promise.all([this.loadOverview(), this.loadWithdrawList(), this.loadLedger(true)])
    } finally {
      this.setData({ submittingWithdraw: false })
    }
  },

  async loadWithdrawList() {
    if (!this.data.merchantId || this.data.loadingWithdraws) return
    this.setData({ loadingWithdraws: true })
    try {
      const statusFilter = this.data.withdrawStatusOptions[this.data.withdrawStatusIndex].value
      const res = await call(
        'finance',
        {
          action: 'getWithdrawList',
          merchantId: this.data.merchantId,
          page: 1,
          pageSize: 10,
          statusFilter
        },
        { showError: true }
      )
      if (!res || res.code !== 0) return
      const rows = Array.isArray(res.data && res.data.list) ? res.data.list : []
      this.setData({
        withdrawList: rows.map((row) => ({
          ...row,
          applyAmountText: fenToYuan(row.applyAmount || 0),
          arrivalAmountText: fenToYuan(row.arrivalAmount || 0),
          createTimeText: formatTimeLabel(row.createTime || ''),
          paidTimeText: formatTimeLabel(row.paidTime || '')
        }))
      })

      const mid = String(this.data.merchantId || '').trim()
      if (mid) {
        const cacheKey = PageCache.buildKey('merchant:finance:all', {
          v: 1,
          merchantId: mid,
          rangeIndex: Number(this.data.rangeIndex || 0),
          typeIndex: Number(this.data.typeIndex || 0),
          withdrawStatusIndex: Number(this.data.withdrawStatusIndex || 0)
        })
        PageCache.set(cacheKey, {
          overview: this.data.overview,
          overviewView: this.data.overviewView,
          list: this.data.list || [],
          page: this.data.page || 1,
          hasMore: !!this.data.hasMore,
          withdrawList: this.data.withdrawList || []
        })
      }
    } finally {
      this.setData({ loadingWithdraws: false })
    }
  }
})
