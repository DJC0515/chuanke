const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')

const CONTENT_PREVIEW_LEN = 96
const SEARCH_DEBOUNCE_MS = 400

function stripUiFlags(row) {
  if (!row) return row
  const out = { ...row }
  delete out._checked
  delete out._contentDisplay
  delete out._contentNeedExpand
  delete out._contentExpanded
  delete out._busy
  return out
}

function decorateItem(row, selectedIdList) {
  const content = String((row && row.content) || '')
  const needExpand = content.length > CONTENT_PREVIEW_LEN
  const expanded = row._contentExpanded === true
  const displayContent = !needExpand || expanded ? content : `${content.slice(0, CONTENT_PREVIEW_LEN)}…`
  return {
    ...row,
    _checked: selectedIdList.indexOf(String(row.id || '')) >= 0,
    _contentDisplay: displayContent,
    _contentNeedExpand: needExpand && !expanded,
    _contentExpanded: expanded
  }
}

Page({
  data: {
    list: [],
    loading: false,
    loadingMore: false,
    page: 1,
    pageSize: 15,
    hasMore: true,
    total: 0,
    keywordInput: '',
    /** all | visible | hidden | pending */
    statusFilter: 'visible',
    selectedIdList: [],
    selectedCount: 0,
    searchTimer: null
  },

  onLoad() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    this.loadList(true)
  },

  onShow() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
  },

  onUnload() {
    if (this.data.searchTimer) {
      clearTimeout(this.data.searchTimer)
    }
  },

  onPullDownRefresh() {
    this.loadList(true).finally(() => wx.stopPullDownRefresh())
  },

  onScrollToLower() {
    if (this.data.hasMore && !this.data.loading && !this.data.loadingMore) {
      this.loadList(false)
    }
  },

  onSearchInput(e) {
    const keywordInput = String(e.detail.value || '')
    this.setData({ keywordInput })
    if (this.data.searchTimer) clearTimeout(this.data.searchTimer)
    const t = setTimeout(() => {
      this.loadList(true)
    }, SEARCH_DEBOUNCE_MS)
    this.setData({ searchTimer: t })
  },

  onSearchConfirm() {
    if (this.data.searchTimer) clearTimeout(this.data.searchTimer)
    this.loadList(true)
  },

  onFilterTap(e) {
    const statusFilter = String(e.currentTarget.dataset.f || 'visible')
    if (statusFilter === this.data.statusFilter) return
    this.setData({ statusFilter, selectedIdList: [], selectedCount: 0 })
    this.loadList(true)
  },

  onToggleSelect(e) {
    const id = String(e.currentTarget.dataset.id || '').trim()
    if (!id) return
    let selectedIdList = (this.data.selectedIdList || []).slice()
    const idx = selectedIdList.indexOf(id)
    if (idx >= 0) selectedIdList.splice(idx, 1)
    else selectedIdList.push(id)
    const list = (this.data.list || []).map((row) =>
      decorateItem({ ...stripUiFlags(row), _contentExpanded: row._contentExpanded }, selectedIdList)
    )
    this.setData({
      selectedIdList,
      selectedCount: selectedIdList.length,
      list
    })
  },

  onExpandContentTap(e) {
    const id = String(e.currentTarget.dataset.id || '').trim()
    if (!id) return
    const selectedIdList = this.data.selectedIdList || []
    const list = (this.data.list || []).map((row) => {
      const base = stripUiFlags(row)
      const expanded = String(row.id) === id ? true : row._contentExpanded === true
      return decorateItem({ ...base, _contentExpanded: expanded }, selectedIdList)
    })
    this.setData({ list })
  },

  onPreviewImageTap(e) {
    const urls = e.currentTarget.dataset.urls
    const current = e.currentTarget.dataset.current
    if (!urls || !urls.length) return
    wx.previewImage({ current, urls })
  },

  /** 行内「操作」下拉 */
  onRowActionTap(e) {
    const id = String(e.currentTarget.dataset.id || '').trim()
    if (!id) return
    const item = (this.data.list || []).find((x) => String(x.id) === id)
    if (!item) return
    const items = []
    if (!item.hiddenFromPublic) items.push('前台隐藏')
    else items.push('恢复展示')
    items.push('删除评价')
    wx.showActionSheet({
      itemList: items,
      success: (res) => {
        const choice = items[res.tapIndex]
        if (choice === '前台隐藏') this.applyHidden(id, true)
        else if (choice === '恢复展示') this.applyHidden(id, false)
        else if (choice === '删除评价') this.confirmDeleteOne(id)
      }
    })
  },

  confirmDeleteOne(reviewId) {
    wx.showModal({
      title: '删除评价',
      content: '确定要彻底删除此评价吗？此操作不可逆，并将重新计算相关商品、服务与店铺的评分。',
      confirmText: '删除',
      confirmColor: '#e54d42',
      success: (res) => {
        if (res.confirm) this.applyDelete([reviewId])
      }
    })
  },

  async applyHidden(id, hidden) {
    const list = (this.data.list || []).map((row) => {
      if (row.id !== id) return row
      return { ...row, _busy: true }
    })
    this.setData({ list })
    const cloudRes = await call(
      'review',
      { action: 'adminSetReviewHidden', reviewId: id, hidden },
      { showError: true, loading: true, loadingText: '处理中...' }
    )
    if (cloudRes && cloudRes.code === 0) {
      this.loadList(true)
    } else {
      this.setData({
        list: (this.data.list || []).map((row) => ({ ...row, _busy: false }))
      })
    }
  },

  async applyDelete(ids) {
    if (!ids || !ids.length) return
    const res = await call(
      'review',
      { action: 'adminDeleteReview', reviewId: ids[0] },
      { showError: true, loading: true, loadingText: '删除中...' }
    )
    if (res && res.code === 0) {
      const nextSel = (this.data.selectedIdList || []).filter((x) => x !== ids[0])
      this.setData({ selectedIdList: nextSel, selectedCount: nextSel.length })
      this.loadList(true)
    }
  },

  onBatchHideTap() {
    this.runBatch('hide', '批量隐藏', '确定隐藏已选评价？前台将不再展示，评分将重算。')
  },

  onBatchRestoreTap() {
    this.runBatch('restore', '批量恢复', '确定恢复已选评价在前台的展示？评分将重算。')
  },

  onBatchDeleteTap() {
    wx.showModal({
      title: '批量删除',
      content: `将彻底删除已选的 ${this.data.selectedCount} 条评价，此操作不可逆，并将重新计算评分。是否继续？`,
      confirmText: '删除',
      confirmColor: '#e54d42',
      success: (res) => {
        if (res.confirm) this.runBatchDelete()
      }
    })
  },

  runBatch(operation, title, content) {
    const ids = (this.data.selectedIdList || []).slice()
    if (!ids.length) return
    wx.showModal({
      title,
      content,
      success: async (res) => {
        if (!res.confirm) return
        const r = await call(
          'review',
          { action: 'adminBatchReviewOps', operation, reviewIds: ids },
          { showError: true, loading: true, loadingText: '处理中...' }
        )
        if (r && r.code === 0) {
          const processed = Number(r.data && r.data.processed) || 0
          wx.showToast({ title: `已处理 ${processed} 条`, icon: 'none' })
          this.setData({ selectedIdList: [], selectedCount: 0 })
          this.loadList(true)
        }
      }
    })
  },

  async runBatchDelete() {
    const ids = (this.data.selectedIdList || []).slice()
    if (!ids.length) return
    const r = await call(
      'review',
      { action: 'adminBatchReviewOps', operation: 'delete', reviewIds: ids },
      { showError: true, loading: true, loadingText: '删除中...' }
    )
    if (r && r.code === 0) {
      const processed = Number(r.data && r.data.processed) || 0
      wx.showToast({ title: `已删除 ${processed} 条`, icon: 'none' })
      this.setData({ selectedIdList: [], selectedCount: 0 })
      this.loadList(true)
    }
  },

  /** 拉取列表 */
  async loadList(reset) {
    if (reset) {
      if (this.data.loading) return
      this.setData({ loading: true, page: 1, hasMore: true })
    } else {
      if (this.data.loadingMore || !this.data.hasMore) return
      this.setData({ loadingMore: true })
    }

    const page = reset ? 1 : this.data.page
    const pageSize = this.data.pageSize
    const keyword = String(this.data.keywordInput || '').trim()
    const statusFilter = this.data.statusFilter
    let selectedIdList = (this.data.selectedIdList || []).slice()

    try {
      const res = await call(
        'review',
        {
          action: 'adminListReviews',
          page,
          pageSize,
          keyword,
          statusFilter
        },
        { showError: true, loading: false }
      )
      if (!res || res.code !== 0 || !res.data) {
        if (reset) this.setData({ list: [], total: 0 })
        this.setData({ loading: false, loadingMore: false })
        return
      }
      const chunk = Array.isArray(res.data.list) ? res.data.list : []
      const total = Number(res.data.total || 0)
      const hasMore = !!res.data.hasMore
      const expandedMap = {}
      ;(this.data.list || []).forEach((r) => {
        if (r && r.id && r._contentExpanded) expandedMap[r.id] = true
      })
      let merged
      if (reset) {
        merged = chunk
      } else {
        const prevClean = (this.data.list || []).map(stripUiFlags)
        merged = prevClean.concat(chunk)
      }
      const idSet = new Set(merged.map((r) => r.id))
      selectedIdList = selectedIdList.filter((id) => idSet.has(id))
      const list = merged.map((row) =>
        decorateItem({ ...row, _contentExpanded: !!expandedMap[row.id] }, selectedIdList)
      )
      this.setData({
        list,
        total,
        hasMore,
        page: hasMore ? page + 1 : page,
        loading: false,
        loadingMore: false,
        selectedIdList,
        selectedCount: selectedIdList.length
      })
    } catch (err) {
      this.setData({ loading: false, loadingMore: false })
    }
  }
})
