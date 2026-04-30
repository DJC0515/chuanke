const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { computeUnifiedTab, matchStatusTab, computeOrderReviewQuota } = require('../../../utils/orderUnified')
const { performWechatProfileLogin, handleProfileLoginError } = require('../../../utils/wechatProfileLogin')
const { syncMessageTabBadge } = require('../../../utils/message-badge')
const { isUserManagingMerchant } = require('../../../utils/merchant-context')
const PageCache = require('../../../utils/page-cache')
const { consumeDirty } = require('../../../utils/cache-dirty')
const {
  getProfileAuthorized,
  getMerchantId,
  getCurrentRole,
  getOpenid,
  ensureOpenidOrLogin,
  getUserProfilePreferMemory,
  getUserProfilePreferStorage
} = require('../../../utils/app-session')

const PROFILE_RECENT_ORDERS_CACHE_KEY = PageCache.buildKey('profile:recentOrders', { v: 1 })
const PROFILE_REFRESH_PROFILE_CACHE_KEY = PageCache.buildKey('profile:refreshProfile', { v: 1 })

function mapOrderStatusText(status) {
  if (status === 'unpaid') return '待付款'
  if (status === 'pending_prepare') return '待备货'
  if (status === 'pending_pickup') return '待自提'
  if (status === 'completed') return '已完成'
  if (status === 'cancelled') return '已取消'
  return '处理中'
}

function mapBookingStatusText(status) {
  if (status === 'unpaid') return '待付款'
  if (status === 'pending_confirm') return '待确认'
  if (status === 'confirmed') return '待服务'
  if (status === 'completed') return '已完成'
  if (status === 'cancelled') return '已取消'
  return '处理中'
}

// 「我的」页商品/服务订单预览条数，更多请走对应「查看全部」
const PROFILE_ORDER_PREVIEW_LIMIT = 5
const PROFILE_SHORTCUT_ICONS = {
  orders: '/images/profile-shortcuts/orders.png',
  pending_review: '/images/profile-shortcuts/pending_review.png',
  favorites: '/images/profile-shortcuts/favorites.png',
  follows: '/images/profile-shortcuts/follows.png',
  support: '/images/profile-shortcuts/support.png',
  merchant_dashboard: '/images/profile-shortcuts/merchant_dashboard.png'
}

Page({
  data: {
    role: 'user',
    accountRole: 'user',
    loggedIn: false,
    loginLoading: false,
    userMenus: [
      { name: '我的订单', path: '/pages/order/list/list?refresh=1' },
      { name: '我的收藏', path: '/pages/profile/favorites/favorites' },
      { name: '我的关注', path: '/pages/profile/follows/follows' },
      { name: '联系客服', path: '/pages/support/contact/contact' }
    ],
    merchantMenus: [
      { name: '商户工作台', path: '/pages/merchant/dashboard/dashboard' },
      { name: '商品管理', path: '/pages/merchant/products/products' },
      { name: '商户订单管理', path: '/pages/merchant/order/order?refresh=1' },
      { name: '商户预约管理', path: '/pages/merchant/order/order', query: 'kind=service&refresh=1' },
      { name: '商户订单核销', path: '/pages/merchant/verify-order/verify-order' },
      { name: '经营与履约说明', path: '/pages/merchant/guide/guide' },
      { name: '联系客服', path: '/pages/support/contact/contact' }
    ],
    adminMenus: [
      { name: '首页轮播', path: '/pages/admin/banners/banners' },
      { name: '公告维护', path: '/pages/admin/notice/notice' },
      { name: '客服信息设置', path: '/pages/admin/contact/contact' },
      { name: '联系客服（查看）', path: '/pages/support/contact/contact' }
    ],
    userShortcuts: [
      { key: 'orders', name: '我的订单', iconText: '单', path: '/pages/order/list/list?refresh=1' },
      { key: 'pending_review', name: '待评价', iconText: '评', path: '/pages/order/list/list?tab=pending_review&refresh=1' },
      { key: 'favorites', name: '我的收藏', iconText: '藏', path: '/pages/profile/favorites/favorites' },
      { key: 'follows', name: '我的关注', iconText: '注', path: '/pages/profile/follows/follows' },
      { key: 'support', name: '联系客服', iconText: '服', path: '/pages/support/contact/contact' }
    ],
    /** 用户端宫格入口（含商户专属「商户工作台」） */
    displayShortcuts: [
      { key: 'orders', name: '我的订单', iconText: '单', path: '/pages/order/list/list?refresh=1' },
      { key: 'pending_review', name: '待评价', iconText: '评', path: '/pages/order/list/list?tab=pending_review&refresh=1' },
      { key: 'favorites', name: '我的收藏', iconText: '藏', path: '/pages/profile/favorites/favorites' },
      { key: 'follows', name: '我的关注', iconText: '注', path: '/pages/profile/follows/follows' },
      { key: 'support', name: '联系客服', iconText: '服', path: '/pages/support/contact/contact' }
    ],
    orderTabs: [
      { id: 'all', name: '全部' },
      { id: 'unpaid', name: '待付款' },
      { id: 'pending_pickup', name: '待自提' },
      { id: 'pending_review', name: '待评价' },
      { id: 'completed', name: '已完成' },
      { id: 'cancelled', name: '已取消' }
    ],
    // 商品+服务混合预览，与「我的订单」列表页一致按时间倒序
    activeMixedOrderTab: 'all',
    mixedOrderList: [],
    displayedMixedOrders: [],
    menus: [],
    navigating: false,
    loggingOut: false,
    switchingRole: false,
    /** 与 app.globalData.adminUserPreviewMode 同步，供 WXML 展示学生端「我的」 */
    adminUserPreviewMode: false,
    userNickName: '',
    userAvatarUrl: '',
    agreedConsent: false,
    // 编辑资料弹层
    editProfileVisible: false,
    editAvatarTemp: '',
    editNickName: '',
    editProfileSaving: false
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 })
    }
    if (this.data.navigating) {
      this.setData({ navigating: false })
    }
    syncMessageTabBadge().catch(() => {})
    const app = getApp()
    const pMem = getUserProfilePreferMemory(app)
    const profileRole = String((pMem && pMem.role) || 'user')
    const adminPreview = !!(app.globalData && app.globalData.adminUserPreviewMode)
    // 管理员账号强制保持管理员模式，避免误切到其他端（用户端预览时不纠正）
    if (profileRole === 'admin' && getCurrentRole(app) !== 'admin' && !adminPreview) {
      app.setRole('admin')
    }
    // 非「用户端预览」时仍跳转管理控制台；预览中学生端「我的」与订单与真实用户一致
    if (profileRole === 'admin' && !adminPreview) {
      wx.navigateTo({ url: '/pages/admin/dashboard/dashboard' })
      return
    }
    const role = profileRole === 'admin' && !adminPreview ? 'admin' : getCurrentRole(app)
    this.setData({
      role,
      accountRole: profileRole,
      adminUserPreviewMode: adminPreview,
      displayShortcuts: this.buildDisplayShortcuts(profileRole)
    })

    // 优先用缓存的“最近订单”快速渲染，避免每次切回都等接口
    const cachedOrders = PageCache.get(PROFILE_RECENT_ORDERS_CACHE_KEY)
    if (cachedOrders && Array.isArray(cachedOrders.mixedOrderList)) {
      this.setData({ mixedOrderList: cachedOrders.mixedOrderList })
      this.applyMixedOrderFilter()
    }
    // 若发生过下单/预约/支付等写操作，则即使命中缓存也强制刷新一次
    const shouldForceReloadOrders = consumeDirty('profile:recentOrders') > 0

    // 用户资料刷新做节流：5 分钟内不重复 refreshUserProfile
    const shouldRefreshProfile = !PageCache.get(PROFILE_REFRESH_PROFILE_CACHE_KEY)
    const refreshJob = shouldRefreshProfile
      ? app.refreshUserProfile().then(() => PageCache.set(PROFILE_REFRESH_PROFILE_CACHE_KEY, { ok: true }))
      : Promise.resolve(null)

    refreshJob.then(() => {
      this.syncProfileView()
      if (profileRole !== 'admin' || adminPreview) {
        // 若订单缓存未命中，再拉一次；命中则不阻塞
        if (!cachedOrders || shouldForceReloadOrders) this.loadRecentOrders()
      }
    }).catch(() => {
      this.syncProfileView()
      if (profileRole !== 'admin' || adminPreview) {
        if (!cachedOrders || shouldForceReloadOrders) this.loadRecentOrders()
      }
    })
  },

  /** 用户端顶部宫格：仅商户账号追加「商户工作台」 */
  buildDisplayShortcuts(accountRole) {
    const base = [
      { key: 'orders', name: '我的订单', iconSrc: PROFILE_SHORTCUT_ICONS.orders, path: '/pages/order/list/list?refresh=1' },
      { key: 'pending_review', name: '待评价', iconSrc: PROFILE_SHORTCUT_ICONS.pending_review, path: '/pages/order/list/list?tab=pending_review&refresh=1' },
      { key: 'favorites', name: '我的收藏', iconSrc: PROFILE_SHORTCUT_ICONS.favorites, path: '/pages/profile/favorites/favorites' },
      { key: 'follows', name: '我的关注', iconSrc: PROFILE_SHORTCUT_ICONS.follows, path: '/pages/profile/follows/follows' },
      { key: 'support', name: '联系客服', iconSrc: PROFILE_SHORTCUT_ICONS.support, path: '/pages/support/contact/contact' }
    ]
    if (accountRole === 'merchant') {
      return base.concat([
        {
          key: 'merchant_dashboard',
          name: '商户工作台',
          iconSrc: PROFILE_SHORTCUT_ICONS.merchant_dashboard,
          path: '/pages/merchant/dashboard/dashboard'
        }
      ])
    }
    return base
  },

  syncProfileView() {
    const app = getApp()
    const profileAuthorized = getProfileAuthorized(app)
    const p = getUserProfilePreferMemory(app)
    const nick = String((p && p.nickName) || '').trim()
    const avatar = String((p && p.avatarUrl) || '').trim()
    const profileRole = String((p && p.role) || 'user')
    this.setData({
      loggedIn: profileAuthorized,
      userNickName: nick || '微信用户',
      userAvatarUrl: avatar || 'https://dummyimage.com/120x120/e8ecf1/8899aa&text=用户',
      displayShortcuts: this.buildDisplayShortcuts(profileRole)
    })
  },

  /** 占位：阻止事件穿透到遮罩 */
  noop() {},

  /** 打开编辑资料弹层 */
  onEditProfileOpen() {
    const cached = getUserProfilePreferStorage(getApp())
    const nick = String((cached && cached.nickName) || '').trim()
    this.setData({
      editProfileVisible: true,
      editAvatarTemp: '',
      editNickName: nick
    })
  },

  /** 关闭编辑弹层 */
  onEditProfileClose() {
    if (this.data.editProfileSaving) return
    this.setData({ editProfileVisible: false, editAvatarTemp: '' })
  },

  /** 弹层内选择头像 */
  onEditChooseAvatar(e) {
    const url = (e.detail && e.detail.avatarUrl) || ''
    if (url) this.setData({ editAvatarTemp: url })
  },

  /** 弹层内输入昵称 */
  onEditNickInput(e) {
    this.setData({ editNickName: String(e.detail.value || '') })
  },

  /** 保存编辑后的头像与昵称 */
  async onEditProfileSave() {
    if (this.data.editProfileSaving) return
    const nickName = String(this.data.editNickName || '').trim()
    const avatarTemp = String(this.data.editAvatarTemp || '').trim()
    const prev = getUserProfilePreferStorage(getApp())
    let avatarUrl = String((prev && prev.avatarUrl) || '').trim()

    if (!nickName) {
      wx.showToast({ title: '请填写昵称', icon: 'none' })
      return
    }
    if (!avatarTemp && !avatarUrl) {
      wx.showToast({ title: '请选择头像', icon: 'none' })
      return
    }
    if (!wx.cloud) {
      wx.showToast({ title: '云能力未初始化', icon: 'none' })
      return
    }

    this.setData({ editProfileSaving: true })
    try {
      if (avatarTemp) {
        if (!avatarTemp.startsWith('cloud://')) {
          // 压缩后再上传，减少体积与等待时间（失败则仍用原图）
          let filePath = avatarTemp
          if (typeof wx.compressImage === 'function') {
            filePath = await new Promise((resolve) => {
              wx.compressImage({
                src: avatarTemp,
                quality: 78,
                success: (res) => resolve((res && res.tempFilePath) || avatarTemp),
                fail: () => resolve(avatarTemp)
              })
            })
          }
          const up = await wx.cloud.uploadFile({
            cloudPath: `avatars/${Date.now()}_${Math.random().toString(36).slice(2, 10)}.jpg`,
            filePath
          })
          if (!up || !up.fileID) {
            wx.showToast({ title: '头像上传失败', icon: 'none' })
            return
          }
          avatarUrl = up.fileID
        } else {
          avatarUrl = avatarTemp
        }
      }

      const profile = await getApp().updateUserProfile({
        nickName,
        avatarUrl,
        gender: prev.gender !== undefined && prev.gender !== null ? Number(prev.gender) : 0,
        country: String(prev.country || ''),
        province: String(prev.province || ''),
        city: String(prev.city || ''),
        language: String(prev.language || '')
      })
      if (profile) {
        // updateUserProfile 已写入 globalData 与 Storage，无需再 await refreshUserProfile（避免多一次云函数）
        this.setData({ editProfileVisible: false, editAvatarTemp: '' })
        this.syncProfileView()
        wx.showToast({ title: '已保存', icon: 'success' })
      } else {
        wx.showToast({ title: '保存失败，请重试', icon: 'none' })
      }
    } catch (err) {
      wx.showToast({ title: (err && err.errMsg) || '保存失败', icon: 'none' })
    } finally {
      this.setData({ editProfileSaving: false })
    }
  },

  /** 用户勾选同意授权（与登录页一致） */
  onConsentChange(e) {
    const values = e.detail.value || []
    this.setData({ agreedConsent: values.indexOf('agree') >= 0 })
  },

  /** 与 pages/auth/login 相同：getUserProfile 自动获取头像昵称 */
  async onWechatLoginTap() {
    if (this.data.loginLoading) return
    if (!this.data.agreedConsent) {
      wx.showToast({ title: '请先勾选同意授权', icon: 'none' })
      return
    }
    this.setData({ loginLoading: true })
    try {
      const profile = await performWechatProfileLogin()
      if (profile) {
        this.setData({ agreedConsent: false })
        this.syncProfileView()
        wx.showToast({ title: '登录成功', icon: 'success' })
      }
    } catch (err) {
      handleProfileLoginError(err)
    } finally {
      this.setData({ loginLoading: false })
    }
  },

  async tryEnterMerchantMode(app) {
    if (this.data.switchingRole) return
    this.setData({ switchingRole: true })
    const { call } = require('../../../utils/request')
    const res = await call('merchant', { action: 'getMyMerchantAccess' }, { showError: false })
    if (!(res && res.code === 0 && res.data && res.data.canEnterMerchant)) {
      const status = String((res && res.data && res.data.status) || 'none')
      if (status === 'pending') {
        wx.showToast({ title: '商户权限线下审核中，请耐心等待', icon: 'none' })
      } else if (status === 'rejected') {
        wx.showToast({ title: '商户权限未开通，请联系管理员', icon: 'none' })
      } else {
        wx.showToast({ title: '请联系管理员线下审核开通商户权限', icon: 'none' })
      }
      app.setRole('user')
      this.setData({
        role: 'user',
        switchingRole: false
      })
      return
    }
    const merchantId = String(
      res.data.defaultMerchantId || res.data.merchantId || getMerchantId(app) || ''
    ).trim()
    if (merchantId) app.setMerchantId(merchantId)
    app.setRole('merchant')
    this.setData({
      role: 'merchant'
    })
    wx.showToast({ title: '已切换商户模式', icon: 'none' })
    wx.reLaunch({
      url: `/pages/merchant/dashboard/dashboard?merchantId=${merchantId}`,
      complete: () => {
        this.setData({ switchingRole: false })
      }
    })
  },

  onMenuTap(e) {
    if (this.data.navigating) return
    const path = e.currentTarget.dataset.path || ''
    if (!path) {
      wx.showToast({ title: '功能入口配置异常，请联系管理员', icon: 'none' })
      return
    }
    if (this.data.role === 'merchant' && path.indexOf('/pages/merchant/') === 0) {
      const merchantId = getMerchantId(getApp())
      const extraQuery = String(e.currentTarget.dataset.query || '').trim()
      this.setData({ navigating: true })
      let url = `${path}?merchantId=${encodeURIComponent(merchantId)}`
      if (extraQuery) url += `&${extraQuery}`
      wx.navigateTo({
        url,
        fail: () => {
          this.setData({ navigating: false })
        }
      })
      return
    }
    this.setData({ navigating: true })
    wx.navigateTo({
      url: path,
      fail: () => {
        this.setData({ navigating: false })
      }
    })
  },

  onShortcutTap(e) {
    const path = String(e.currentTarget.dataset.path || '')
    if (!path) return
    // 商户账号：从「我的」宫格进商户页，与原先点「商户模式」一致，校验权限并 reLaunch 工作台
    if (path.indexOf('/pages/merchant/') === 0 && this.data.accountRole === 'merchant') {
      if (path === '/pages/merchant/dashboard/dashboard') {
        this.tryEnterMerchantMode(getApp())
        return
      }
      const merchantId = getMerchantId(getApp())
      this.setData({ navigating: true })
      wx.navigateTo({
        url: `${path}?merchantId=${encodeURIComponent(merchantId)}`,
        fail: () => this.setData({ navigating: false })
      })
      return
    }
    this.onMenuTap({ currentTarget: { dataset: { path } } })
  },

  onMixedOrderTabTap(e) {
    const tab = String(e.currentTarget.dataset.tab || 'all')
    if (tab === this.data.activeMixedOrderTab) return
    this.setData({ activeMixedOrderTab: tab })
    this.applyMixedOrderFilter()
  },

  applyTabFilter(list, tab) {
    const arr = list || []
    if (tab === 'all') return arr
    return arr.filter((x) => matchStatusTab(x, tab))
  },

  applyMixedOrderFilter() {
    const tab = this.data.activeMixedOrderTab
    const list = this.data.mixedOrderList || []
    const filtered = this.applyTabFilter(list, tab)
    this.setData({
      displayedMixedOrders: filtered.slice(0, PROFILE_ORDER_PREVIEW_LIMIT)
    })
  },

  async loadRecentOrders() {
    const [orderRes, bookingRes] = await Promise.all([
      call('order', {
        action: 'getList',
        status: 'all',
        page: 1,
        pageSize: 20
      }, { showError: false }),
      call('booking', {
        action: 'getList',
        status: 'all',
        page: 1,
        pageSize: 20
      }, { showError: false })
    ])

    const orderList = (orderRes && orderRes.code === 0 ? (orderRes.data.list || []) : []).map((item) => {
      const first = (item.items && item.items[0]) || {}
      const items = item.items || []
      const reviewQuota = computeOrderReviewQuota(items)
      const unifiedTab = computeUnifiedTab({
        bizType: 'order',
        status: String(item.status || ''),
        reviewed: Boolean(item.reviewed),
        items,
        reviewQuota,
        reviewSubmitCount: Number(item.reviewSubmitCount || 0)
      })
      const canReorder = !!String(first.productId || first.itemId || first.id || '')
      return {
        id: String(item._id || ''),
        bizType: 'order',
        detailPath: `/pages/order/detail/detail?id=${String(item._id || '')}`,
        orderNo: String(item.orderNo || ''),
        merchantId: String(item.merchantId || ''),
        merchantName: String(item.merchantName || '校园店铺'),
        createTime: String(item.createTime || '').replace('T', ' ').slice(0, 16),
        unifiedTab,
        statusText: unifiedTab === 'pending_review' ? '待评价' : mapOrderStatusText(item.status),
        itemName: String(first.name || '商品'),
        itemImage: String(first.image || 'https://dummyimage.com/200x200/f1f2f5/a1a9b5&text=goods'),
        totalText: fenToYuan(item.totalAmount || 0),
        firstItemId: String(first.productId || first.itemId || first.id || ''),
        actionText: '再次购买',
        payLabel: '实付',
        typeLabel: '商品',
        showReorder: canReorder && (unifiedTab === 'cancelled' || unifiedTab === 'completed'),
        showContactSeller: unifiedTab === 'pending_pickup'
      }
    })

    const bookingList = (bookingRes && bookingRes.code === 0 ? (bookingRes.data.list || []) : []).map((item) => {
      const cover = 'https://dummyimage.com/200x200/f1f2f5/a1a9b5&text=service'
      const reviewed = Boolean(item.reviewed)
      const unifiedTab = computeUnifiedTab({
        bizType: 'booking',
        status: String(item.status || ''),
        reviewed
      })
      const canReorder = !!String(item.serviceId || '')
      return {
        id: String(item._id || ''),
        bizType: 'booking',
        detailPath: `/pages/booking/detail/detail?id=${String(item._id || '')}`,
        orderNo: String(item.bookingNo || ''),
        merchantId: String(item.merchantId || ''),
        merchantName: String(item.merchantName || '校园服务商'),
        createTime: String(item.createTime || '').replace('T', ' ').slice(0, 16),
        unifiedTab,
        statusText: unifiedTab === 'pending_review' ? '待评价' : mapBookingStatusText(item.status),
        itemName: String(item.serviceName || '服务预约'),
        itemImage: cover,
        totalText: fenToYuan(item.price || 0),
        firstItemId: String(item.serviceId || ''),
        actionText: '再次预约',
        payLabel: '实付',
        typeLabel: '服务',
        showReorder: canReorder && (unifiedTab === 'cancelled' || unifiedTab === 'completed'),
        showContactSeller: unifiedTab === 'pending_pickup'
      }
    })

    const sortByTime = (a, b) => {
      const ta = new Date(String(a.createTime || '').replace(/-/g, '/')).getTime() || 0
      const tb = new Date(String(b.createTime || '').replace(/-/g, '/')).getTime() || 0
      return tb - ta
    }
    const merged = orderList.concat(bookingList).sort(sortByTime)
    this.setData({ mixedOrderList: merged })
    this.applyMixedOrderFilter()
    PageCache.set(PROFILE_RECENT_ORDERS_CACHE_KEY, { mixedOrderList: merged })
  },

  findOrderRecordById(id) {
    const pid = String(id || '')
    return (this.data.mixedOrderList || []).find((item) => item.id === pid)
  },

  onOrderDetailTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    const record = this.findOrderRecordById(id)
    if (!record || !record.detailPath) return
    wx.navigateTo({ url: record.detailPath })
  },

  onViewAllOrdersTap() {
    wx.navigateTo({ url: '/pages/order/list/list?refresh=1' })
  },

  async onContactSellerTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const biz = String(e.currentTarget.dataset.biz || '')
    if (!id) return
    const record = this.findOrderRecordById(id)
    if (!record) return
    const merchantId = String(record.merchantId || '').trim()
    if (!merchantId) {
      wx.showToast({ title: '暂时无法联系卖家', icon: 'none' })
      return
    }
    const app = getApp()
    if (isUserManagingMerchant(app, merchantId)) {
      wx.showToast({
        title: '这是您管理的店铺，请用买家账号联系；无法与自己私聊',
        icon: 'none',
        duration: 3200
      })
      return
    }
    const ok = await ensureOpenidOrLogin(app)
    if (!ok) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      return
    }
    const shopLabel = String(record.merchantName || '').trim()
    let url = `/pages/message/chat/chat?merchantId=${encodeURIComponent(merchantId)}`
    if (biz === 'order') {
      const pid = String(record.firstItemId || '').trim()
      if (pid) url += `&productId=${encodeURIComponent(pid)}`
    }
    if (shopLabel) url += `&merchantName=${encodeURIComponent(shopLabel)}`
    wx.navigateTo({ url })
  },

  onReorderTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const order = this.findOrderRecordById(id)
    if (!order) return
    if (order.bizType === 'booking') {
      if (!order.firstItemId) {
        wx.showToast({ title: '未找到服务信息', icon: 'none' })
        return
      }
      wx.navigateTo({
        url: `/pages/service/detail/detail?id=${order.firstItemId}`
      })
      return
    }
    if (!order.firstItemId) {
      wx.showToast({ title: '未找到商品信息', icon: 'none' })
      return
    }
    wx.navigateTo({
      url: `/pages/product/detail/detail?id=${order.firstItemId}`
    })
  },

  async onLogoutTap() {
    if (this.data.loggingOut) return
    this.setData({ loggingOut: true })
    try {
      await getApp().logout()
      wx.reLaunch({ url: '/pages/auth/login/login' })
    } finally {
      this.setData({ loggingOut: false })
    }
  }
})
