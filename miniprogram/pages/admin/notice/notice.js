const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')
const { resolveMerchantId } = require('../../../utils/app-session')

function defaultForm() {
  return {
    id: '',
    text: '',
    tag: '',
    priority: '0',
    publishTime: '',
    startTime: '',
    endTime: '',
    enabled: true
  }
}

function normalizeItem(item, index) {
  const text = String(item?.text || '').trim()
  if (!text) return null
  return {
    id: String(item?.id || `notice_${index + 1}`),
    text,
    tag: String(item?.tag || '').trim(),
    priority: Number(item?.priority || 0),
    publishTime: String(item?.publishTime || '').trim(),
    startTime: String(item?.startTime || '').trim(),
    endTime: String(item?.endTime || '').trim(),
    enabled: item?.enabled !== false,
    order: index
  }
}

function sortNoticeItems(list = []) {
  return list
    .slice()
    .sort((a, b) => {
      const pA = Number(a?.priority || 0)
      const pB = Number(b?.priority || 0)
      if (pB !== pA) return pB - pA
      const oA = Number(a?.order || 0)
      const oB = Number(b?.order || 0)
      return oA - oB
    })
    .map((item, index) => ({ ...item, order: index }))
}

Page({
  data: {
    scope: 'platform',
    merchantId: '',
    loading: false,
    saving: false,
    enabled: true,
    noticeItems: [],
    editorVisible: false,
    deleteDialogVisible: false,
    pendingDeleteIndex: -1,
    editingIndex: -1,
    editorAdvanced: false,
    tagOptions: ['紧急', '活动', '通知'],
    form: defaultForm()
  },

  onLoad(options) {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    const merchantId = resolveMerchantId(getApp(), options && options.merchantId)
    this.setData({ merchantId })
    this.loadConfig()
  },

  onScopeChange(e) {
    if (this.data.loading || this.data.saving) return
    const scope = String(e.currentTarget.dataset.scope || 'platform')
    if (scope === this.data.scope) return
    this.setData({
      scope,
      enabled: true,
      noticeItems: [],
      editorVisible: false,
      editingIndex: -1,
      editorAdvanced: false,
      form: defaultForm()
    })
    this.loadConfig()
  },

  onMerchantIdInput(e) {
    this.setData({ merchantId: String(e.detail.value || '').trim() })
  },

  onMerchantIdConfirm() {
    this.onLoadTap()
  },

  onLoadTap() {
    wx.hideKeyboard()
    this.loadConfig()
  },

  onEnabledChange(e) {
    this.setData({ enabled: !!e.detail.value })
  },

  async loadConfig() {
    if (this.data.loading) return
    if (this.data.scope === 'merchant' && !this.data.merchantId) {
      wx.showToast({ title: '请先输入merchantId', icon: 'none' })
      return
    }

    this.setData({ loading: true })
    const action = this.data.scope === 'platform' ? 'getHomeNoticeAdmin' : 'getMerchantNoticeAdmin'
    const payload = this.data.scope === 'platform'
      ? { action }
      : { action, merchantId: this.data.merchantId }
    const res = await call('system', payload, { showError: true, loading: true, loadingText: '加载配置中...' })
    this.setData({ loading: false })
    if (!(res && res.code === 0 && res.data)) return
    const items = (Array.isArray(res.data.noticeItems) ? res.data.noticeItems : [])
      .map((item, index) => normalizeItem(item, index))
      .filter((item) => !!item)
    this.setData({
      enabled: !!res.data.enabled,
      noticeItems: sortNoticeItems(items)
    })
  },

  onAddTap() {
    this.setData({
      editorVisible: true,
      editingIndex: -1,
      editorAdvanced: false,
      form: defaultForm()
    })
  },

  onEditTap(e) {
    const index = Number(e.currentTarget.dataset.index)
    const target = this.data.noticeItems[index]
    if (!target) return
    this.setData({
      editorVisible: true,
      editingIndex: index,
      editorAdvanced: !!(target.publishTime || target.startTime || target.endTime),
      form: {
        id: target.id,
        text: target.text,
        tag: target.tag,
        priority: String(target.priority || 0),
        publishTime: target.publishTime,
        startTime: target.startTime,
        endTime: target.endTime,
        enabled: target.enabled !== false
      }
    })
  },

  onDeleteTap(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (!(index >= 0 && index < (this.data.noticeItems || []).length)) return
    this.setData({
      deleteDialogVisible: true,
      pendingDeleteIndex: index
    })
  },

  // 公告删除不可恢复，统一二次确认
  onDeleteDialogConfirm() {
    const index = Number(this.data.pendingDeleteIndex)
    this.setData({
      deleteDialogVisible: false,
      pendingDeleteIndex: -1
    })
    const list = (this.data.noticeItems || []).slice()
    if (!(index >= 0 && index < list.length)) return
    list.splice(index, 1)
    this.setData({
      noticeItems: sortNoticeItems(list)
    })
  },

  onDeleteDialogCancel() {
    this.setData({
      deleteDialogVisible: false,
      pendingDeleteIndex: -1
    })
  },

  onDeleteDialogClose(e) {
    const action = e.detail
    if (action !== 'confirm') {
      this.onDeleteDialogCancel()
    }
  },

  onToggleItemEnabledTap(e) {
    const index = Number(e.currentTarget.dataset.index)
    const list = (this.data.noticeItems || []).slice()
    const item = list[index]
    if (!item) return
    list[index] = { ...item, enabled: item.enabled === false }
    this.setData({ noticeItems: sortNoticeItems(list) })
  },

  onMoveUpTap(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (!(index > 0)) return
    const list = (this.data.noticeItems || []).slice()
    const current = list[index]
    list[index] = list[index - 1]
    list[index - 1] = current
    this.setData({
      noticeItems: list.map((item, idx) => ({ ...item, order: idx }))
    })
  },

  onMoveDownTap(e) {
    const index = Number(e.currentTarget.dataset.index)
    const list = (this.data.noticeItems || []).slice()
    if (!(index >= 0 && index < list.length - 1)) return
    const current = list[index]
    list[index] = list[index + 1]
    list[index + 1] = current
    this.setData({
      noticeItems: list.map((item, idx) => ({ ...item, order: idx }))
    })
  },

  onEditorClose() {
    this.setData({
      editorVisible: false,
      editingIndex: -1,
      editorAdvanced: false,
      form: defaultForm()
    })
  },

  onToggleAdvancedTap() {
    this.setData({ editorAdvanced: !this.data.editorAdvanced })
  },

  onFormTextInput(e) {
    this.setData({ 'form.text': String(e.detail.value || '') })
  },

  onFormTagInput(e) {
    this.setData({ 'form.tag': String(e.detail.value || '') })
  },

  onFormTagSelect(e) {
    const value = String(e.currentTarget.dataset.value || '')
    this.setData({ 'form.tag': value })
  },

  onFormPriorityInput(e) {
    this.setData({ 'form.priority': String(e.detail.value || '0') })
  },

  onFormPublishTimeInput(e) {
    this.setData({ 'form.publishTime': String(e.detail.value || '') })
  },

  onFormStartTimeInput(e) {
    this.setData({ 'form.startTime': String(e.detail.value || '') })
  },

  onFormEndTimeInput(e) {
    this.setData({ 'form.endTime': String(e.detail.value || '') })
  },

  onFormEnabledChange(e) {
    this.setData({ 'form.enabled': !!e.detail.value })
  },

  onEditorSubmit() {
    const text = String(this.data.form.text || '').trim()
    if (!text) {
      wx.showToast({ title: '公告内容不能为空', icon: 'none' })
      return
    }
    const priority = Number(String(this.data.form.priority || '0').trim() || 0)
    const nextItem = {
      id: String(this.data.form.id || `notice_${Date.now()}`),
      text,
      tag: String(this.data.form.tag || '').trim(),
      priority: Number.isFinite(priority) ? priority : 0,
      publishTime: String(this.data.form.publishTime || '').trim(),
      startTime: String(this.data.form.startTime || '').trim(),
      endTime: String(this.data.form.endTime || '').trim(),
      enabled: this.data.form.enabled !== false
    }
    const list = (this.data.noticeItems || []).slice()
    if (this.data.editingIndex >= 0 && this.data.editingIndex < list.length) {
      list[this.data.editingIndex] = nextItem
    } else {
      list.push(nextItem)
    }
    const sortedList = sortNoticeItems(list)
    this.setData({
      noticeItems: sortedList,
      enabled: this.data.enabled || sortedList.length > 0,
      editorVisible: false,
      editingIndex: -1,
      editorAdvanced: false,
      form: defaultForm()
    })
  },

  async onSaveTap() {
    if (this.data.saving || this.data.loading) return
    if (this.data.scope === 'merchant' && !this.data.merchantId) {
      wx.showToast({ title: '请先输入merchantId', icon: 'none' })
      return
    }

    this.setData({ saving: true })
    const action = this.data.scope === 'platform' ? 'setHomeNotice' : 'setMerchantNotice'
    const payload = {
      action,
      enabled: this.data.enabled,
      noticeItems: sortNoticeItems(this.data.noticeItems || []).map((item, index) => ({
        id: String(item.id || `notice_${index + 1}`),
        text: String(item.text || '').trim(),
        tag: String(item.tag || '').trim(),
        priority: Number(item.priority || 0),
        publishTime: String(item.publishTime || '').trim(),
        startTime: String(item.startTime || '').trim(),
        endTime: String(item.endTime || '').trim(),
        enabled: item.enabled !== false,
        order: index
      }))
    }
    if (this.data.scope === 'merchant') {
      payload.merchantId = this.data.merchantId
    }
    const res = await call('system', payload, {
      showError: true,
      loading: true,
      loadingText: '保存配置中...'
    })
    this.setData({ saving: false })
    if (!(res && res.code === 0)) return
    wx.showToast({ title: '公告配置已保存', icon: 'success' })
    this.loadConfig()
  },

  noop() {}
})
