const { syncMessageTabBadge, clearMessageTabBadge } = require('./utils/message-badge')
const { getMerchantId, getCurrentRole, getProfileAuthorized } = require('./utils/app-session')

App({
  globalData: {
    userInfo: null,
    isLoggedIn: false,
    profileAuthorized: false,
    loginRedirecting: false,
    openid: '',
    currentRole: 'user',
    /** 当前商户店铺 ID，未设置为空字符串（不再静默默认为演示店） */
    merchantId: '',
    /** 登录/资料接口返回的可管理店铺列表，减少重复请求 getMyMerchantAccess */
    shops: [],
    /** 从发布/编辑页返回时由 goods-edit 置 true，商品管理页 onShow 拉新列表 */
    merchantGoodsListDirty: false,
    /**
     * 管理员「用户端预览」：为 true 时界面按学生端展示（getCurrentRole 视为 user），
     * 账号仍为 admin，退出预览即可回管理后台，无需换号。
     */
    adminUserPreviewMode: false
  },

  onLaunch() {
    if (wx.cloud) {
      wx.cloud.init({
        // 与云开发控制台「环境 ID」一致（当前：cloud1-7geo0hzn7e6540d5）
        env: 'cloud1-7geo0hzn7e6540d5',
        traceUser: true
      })
    }

    // 读取本地角色，默认普通用户
    const savedRole = wx.getStorageSync('currentRole')
    this.globalData.currentRole = (savedRole === 'merchant' || savedRole === 'admin') ? savedRole : 'user'

    const savedMerchantId = wx.getStorageSync('merchantId')
    this.globalData.merchantId = savedMerchantId ? String(savedMerchantId).trim() : ''
    const savedShops = wx.getStorageSync('shops')
    this.globalData.shops = Array.isArray(savedShops) ? savedShops : []

    // 先读取缓存用户信息，提升冷启动体验
    const cachedProfile = wx.getStorageSync('userProfile') || null
    const cachedAuthorized = Boolean(wx.getStorageSync('profileAuthorized'))
    if (cachedProfile) {
      this.globalData.userInfo = cachedProfile
      this.globalData.isLoggedIn = Boolean(String(cachedProfile.nickName || '').trim())
    }
    this.globalData.profileAuthorized = cachedAuthorized

    // 启动后静默登录，获取 openid 与用户基础信息；登录完成后同步消息 Tab 角标
    this.ensureLogin()
      .then(() => syncMessageTabBadge())
      .catch(() => {})
  },

  onShow() {
    // 首次 onShow 紧跟 onLaunch，跳过避免与 ensureLogin 重复；之后从后台回前台时隔 45 秒内不重复拉登录
    if (!this._appHasShownOnce) {
      this._appHasShownOnce = true
      return
    }
    const now = Date.now()
    const minGap = 45 * 1000
    if (this._lastEnsureLoginAt && now - this._lastEnsureLoginAt < minGap) {
      syncMessageTabBadge().catch(() => {})
      return
    }
    this.ensureLogin()
    syncMessageTabBadge().catch(() => {})
  },

  setRole(role) {
    const nextRole = (role === 'merchant' || role === 'admin') ? role : 'user'
    this.globalData.currentRole = nextRole
    wx.setStorageSync('currentRole', nextRole)
  },

  setMerchantId(merchantId) {
    const nextMerchantId = String(merchantId || '').trim()
    if (!nextMerchantId) return
    this.globalData.merchantId = nextMerchantId
    wx.setStorageSync('merchantId', nextMerchantId)
  },

  /** 写入云端返回的店铺列表（与 auth 云函数 shops 字段对齐） */
  setShopsFromAuth(shops) {
    const list = Array.isArray(shops) ? shops : []
    this.globalData.shops = list
    wx.setStorageSync('shops', list)
  },

  /**
   * 仅当资料角色为 admin 时可开启预览（防误触）
   */
  setAdminUserPreviewMode(enabled) {
    const prof = wx.getStorageSync('userProfile') || this.globalData.userInfo || {}
    if (String((prof && prof.role) || '').trim() !== 'admin') {
      this.globalData.adminUserPreviewMode = false
      return
    }
    this.globalData.adminUserPreviewMode = !!enabled
  },

  /** 进入用户端预览：跳转首页 Tab */
  enterAdminUserPreview() {
    const prof = wx.getStorageSync('userProfile') || this.globalData.userInfo || {}
    if (String((prof && prof.role) || '').trim() !== 'admin') return
    this.setAdminUserPreviewMode(true)
    wx.reLaunch({ url: '/pages/index/index' })
  },

  /** 退出预览并回到管理后台 */
  exitAdminUserPreview() {
    this.setAdminUserPreviewMode(false)
    wx.reLaunch({ url: '/pages/admin/dashboard/dashboard' })
  },

  /**
   * 合并云端与本地用户资料：云端 nick/avatar 为空时保留本地（避免 ensureLogin 覆盖刚授权的头像昵称）
   */
  mergeUserProfile(cloudProfile, prevProfile) {
    const p = prevProfile || {}
    const c = cloudProfile || {}
    return {
      ...p,
      ...c,
      role: String(c.role || p.role || 'user'),
      nickName: String(c.nickName || '').trim() || String(p.nickName || '').trim(),
      avatarUrl: String(c.avatarUrl || '').trim() || String(p.avatarUrl || '').trim(),
      gender: c.gender !== undefined && c.gender !== null ? c.gender : p.gender,
      country: c.country || p.country || '',
      province: c.province || p.province || '',
      city: c.city || p.city || '',
      language: c.language || p.language || ''
    }
  },

  /** 从云端拉取最新资料并合并到本地（进入「我的」等场景调用） */
  async refreshUserProfile() {
    const res = await wx.cloud.callFunction({
      name: 'auth',
      data: { action: 'getProfile' }
    }).catch(() => null)
    const result = res && res.result
    if (!result || result.code !== 0 || !result.data) return null
    const prev = wx.getStorageSync('userProfile') || this.globalData.userInfo || {}
    const merged = this.mergeUserProfile(result.data.profile || {}, prev)
    this.globalData.userInfo = merged
    this.globalData.isLoggedIn = true
    this.globalData.profileAuthorized = Boolean(result.data.profileAuthorized)
    wx.setStorageSync('userProfile', merged)
    wx.setStorageSync('profileAuthorized', Boolean(result.data.profileAuthorized))
    if (String(result.data.merchantId || '').trim()) {
      this.setMerchantId(String(result.data.merchantId || '').trim())
    }
    if (result.data && Array.isArray(result.data.shops)) {
      this.setShopsFromAuth(result.data.shops)
    }
    this.setRole(String(merged.role || 'user'))
    return merged
  },

  async ensureLogin() {
    const res = await wx.cloud.callFunction({
      name: 'auth',
      data: { action: 'login' }
    }).catch(() => null)
    const result = res && res.result
    if (!result || result.code !== 0 || !result.data) {
      this._lastEnsureLoginAt = Date.now()
      return null
    }

    const profile = result.data.profile || {}
    const profileAuthorized = Boolean(result.data.profileAuthorized)
    const prev = wx.getStorageSync('userProfile') || this.globalData.userInfo || {}
    const merged = this.mergeUserProfile(profile, prev)
    this.globalData.isLoggedIn = true
    this.globalData.profileAuthorized = profileAuthorized
    this.globalData.openid = String(result.data.openid || '')
    this.globalData.userInfo = merged
    if (String(result.data.merchantId || '').trim()) {
      this.setMerchantId(String(result.data.merchantId || '').trim())
    }
    if (result.data && Array.isArray(result.data.shops)) {
      this.setShopsFromAuth(result.data.shops)
    }

    this.setRole(String(merged.role || 'user'))
    wx.setStorageSync('userProfile', merged)
    wx.setStorageSync('profileAuthorized', profileAuthorized)
    this.redirectToLoginIfNeeded()
    this._lastEnsureLoginAt = Date.now()
    return merged
  },

  async updateUserProfile(userInfo) {
    const payload = {
      nickName: String((userInfo && userInfo.nickName) || '').trim(),
      avatarUrl: String((userInfo && userInfo.avatarUrl) || '').trim(),
      gender: Number((userInfo && userInfo.gender) || 0),
      country: String((userInfo && userInfo.country) || ''),
      province: String((userInfo && userInfo.province) || ''),
      city: String((userInfo && userInfo.city) || ''),
      language: String((userInfo && userInfo.language) || '')
    }
    const res = await wx.cloud.callFunction({
      name: 'auth',
      data: { action: 'updateProfile', profile: payload }
    }).catch(() => null)
    const result = res && res.result
    if (!result || result.code !== 0 || !result.data) return null

    const prev = wx.getStorageSync('userProfile') || {}
    const fromCloud = result.data.profile || {}
    const merged = this.mergeUserProfile({ ...fromCloud, ...payload }, { ...prev, ...payload })
    this.globalData.userInfo = merged
    this.globalData.isLoggedIn = true
    this.globalData.profileAuthorized = true
    if (String(result.data.merchantId || '').trim()) {
      this.setMerchantId(String(result.data.merchantId || '').trim())
    }
    if (result.data && Array.isArray(result.data.shops)) {
      this.setShopsFromAuth(result.data.shops)
    }
    wx.setStorageSync('userProfile', merged)
    wx.setStorageSync('profileAuthorized', true)
    return merged
  },

  async logout() {
    await wx.cloud.callFunction({
      name: 'auth',
      data: { action: 'logout' }
    }).catch(() => null)

    clearMessageTabBadge()

    this.globalData.adminUserPreviewMode = false
    this.globalData.userInfo = null
    this.globalData.isLoggedIn = false
    this.globalData.profileAuthorized = false
    this.globalData.openid = ''
    this.globalData.shops = []
    wx.removeStorageSync('shops')
    this.setRole('user')
    wx.removeStorageSync('userProfile')
    wx.setStorageSync('profileAuthorized', false)
  },

  redirectToLoginIfNeeded() {
    const pages = getCurrentPages()
    const current = pages[pages.length - 1]
    const route = String((current && current.route) || '')
    if (route === 'pages/auth/login/login') return
    if (getProfileAuthorized(this)) return
    if (this.globalData.loginRedirecting) return
    this.globalData.loginRedirecting = true
    wx.navigateTo({
      url: '/pages/auth/login/login',
      complete: () => {
        this.globalData.loginRedirecting = false
      }
    })
  },

  navigateByRole() {
    const role = getCurrentRole(this)
    if (role === 'merchant') {
      const merchantId = getMerchantId(this)
      const q = merchantId ? `?merchantId=${encodeURIComponent(merchantId)}` : ''
      wx.reLaunch({
        url: `/pages/merchant/dashboard/dashboard${q}`
      })
      return
    }
    if (role === 'admin') {
      wx.navigateTo({ url: '/pages/admin/dashboard/dashboard' })
      return
    }
    wx.switchTab({ url: '/pages/index/index' })
  }
})
