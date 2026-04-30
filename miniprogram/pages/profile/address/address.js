const ADDRESS_KEY = 'userAddresses'
const ADDRESS_LIMIT = 10

function getAddressList() {
  const list = wx.getStorageSync(ADDRESS_KEY) || []
  return Array.isArray(list) ? list : []
}

function sortAddressList(list) {
  return (list || []).slice().sort((a, b) => {
    const aDefault = a && a.isDefault ? 1 : 0
    const bDefault = b && b.isDefault ? 1 : 0
    return bDefault - aDefault
  })
}

function saveAddressList(list) {
  wx.setStorageSync(ADDRESS_KEY, sortAddressList(list || []))
}

function normalizePhone(value) {
  return String(value || '').replace(/\D/g, '').slice(0, 11)
}

function maskPhone(phone) {
  const value = normalizePhone(phone)
  if (value.length !== 11) return value
  return `${value.slice(0, 3)}****${value.slice(7)}`
}

function buildAddressText(item) {
  const name = String(item?.name || '').trim()
  const phone = String(item?.phone || '').trim()
  const detail = String(item?.detail || '').trim()
  return `${name} ${phone}\n${detail}`.trim()
}

Page({
  data: {
    list: [],
    loaded: false,
    showForm: false,
    editingId: '',
    formName: '',
    formPhone: '',
    formDetail: '',
    formDefault: false,
    submitting: false,
    deleteDialogVisible: false,
    pendingDeleteId: ''
  },

  onLoad() {
    wx.showToast({ title: '当前校内配送未开放，地址仅作资料维护', icon: 'none' })
  },

  onShow() {
    this.loadList()
  },

  loadList() {
    const list = sortAddressList(getAddressList()).map((item) => ({
      ...item,
      displayPhone: maskPhone(item.phone)
    }))
    this.setData({ list, loaded: true })
  },

  onAddTap() {
    if ((this.data.list || []).length >= ADDRESS_LIMIT) {
      wx.showToast({ title: `最多可保存${ADDRESS_LIMIT}条地址`, icon: 'none' })
      return
    }
    this.setData({
      showForm: true,
      editingId: '',
      formName: '',
      formPhone: '',
      formDetail: '',
      formDefault: this.data.list.length === 0
    })
  },

  onEditTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const target = this.data.list.find((item) => item.id === id)
    if (!target) return
    this.setData({
      showForm: true,
      editingId: id,
      formName: target.name || '',
      formPhone: target.phone || '',
      formDetail: target.detail || '',
      formDefault: !!target.isDefault
    })
  },

  onDeleteTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const target = (this.data.list || []).find((item) => item.id === id)
    if (!target) return
    this.setData({
      deleteDialogVisible: true,
      pendingDeleteId: id
    })
  },

  // 地址删除属于不可逆操作，统一使用对话框确认
  onDeleteDialogConfirm() {
    const id = String(this.data.pendingDeleteId || '')
    this.setData({ deleteDialogVisible: false, pendingDeleteId: '' })
    if (!id) return
    const current = this.data.list || []
    const target = current.find((item) => item.id === id)
    if (!target) return
    let next = current.filter((item) => item.id !== id)
    if (target.isDefault && next.length > 0) {
      next = next.map((item, index) => ({ ...item, isDefault: index === 0 }))
    }
    saveAddressList(next)
    this.loadList()
    wx.showToast({ title: '已删除', icon: 'none' })
  },

  onDeleteDialogCancel() {
    this.setData({ deleteDialogVisible: false, pendingDeleteId: '' })
  },

  onDeleteDialogClose(e) {
    const action = e.detail
    if (action !== 'confirm') {
      this.onDeleteDialogCancel()
    }
  },

  onSetDefaultTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const current = this.data.list || []
    const next = current.map((item) => ({ ...item, isDefault: item.id === id }))
    saveAddressList(next)
    this.loadList()
    wx.showToast({ title: '已设为默认地址', icon: 'none' })
  },

  onCopyTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const target = (this.data.list || []).find((item) => item.id === id)
    if (!target) return
    const text = buildAddressText(target)
    if (!text) return
    wx.setClipboardData({
      data: text,
      success: () => wx.showToast({ title: '地址信息已复制', icon: 'none' })
    })
  },

  onNameInput(e) {
    this.setData({ formName: String(e.detail.value || '').trim() })
  },

  onPhoneInput(e) {
    this.setData({ formPhone: normalizePhone(e.detail.value) })
  },

  onDetailInput(e) {
    this.setData({ formDetail: String(e.detail.value || '').trim() })
  },

  onDefaultChange(e) {
    this.setData({ formDefault: !!e.detail.value })
  },

  onCloseForm() {
    if (this.data.submitting) return
    this.setData({ showForm: false })
  },

  onFormContainerTap() {},

  onSubmitTap() {
    if (this.data.submitting) return
    const name = this.data.formName
    const phone = normalizePhone(this.data.formPhone)
    const detail = this.data.formDetail
    if (!name) {
      wx.showToast({ title: '请填写联系人', icon: 'none' })
      return
    }
    if (phone.length !== 11) {
      wx.showToast({ title: '请填写11位手机号', icon: 'none' })
      return
    }
    if (!detail) {
      wx.showToast({ title: '请填写详细地址', icon: 'none' })
      return
    }
    this.setData({ submitting: true })
    try {
      const current = getAddressList()
      const id = this.data.editingId || `addr_${Date.now()}`
      const item = {
        id,
        name,
        phone,
        detail,
        isDefault: !!this.data.formDefault
      }
      let next = []
      if (this.data.editingId) {
        next = current.map((x) => (x.id === id ? item : x))
      } else {
        next = [item].concat(current)
      }
      if (item.isDefault) {
        next = next.map((x) => ({ ...x, isDefault: x.id === id }))
      } else if (!next.some((x) => x.isDefault)) {
        next = next.map((x, index) => ({ ...x, isDefault: index === 0 }))
      }
      saveAddressList(next)
      this.setData({ showForm: false })
      this.loadList()
      wx.showToast({ title: this.data.editingId ? '已保存' : '已新增', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  }
})
