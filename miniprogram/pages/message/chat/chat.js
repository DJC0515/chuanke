const { call } = require('../../../utils/request')
const { syncMessageTabBadge } = require('../../../utils/message-badge')
const { safeDecodeURIComponent } = require('../../../utils/safe-string')
const { getUserProfilePreferMemory, getOpenid, ensureOpenidOrLogin } = require('../../../utils/app-session')
const PageCache = require('../../../utils/page-cache')

/** 本侧发言头像占位（微信头像未授权或加载失败时使用） */
const DEFAULT_MY_AVATAR = 'https://dummyimage.com/120x120/e8ecf1/394a5e&text=%E6%88%91'

/** 与自定义导航、右侧微信胶囊对齐；异常时回退默认值，避免高度为负或 NaN 导致聊天区无法使用 */
function computeChatNavMetrics() {
  const sys = wx.getSystemInfoSync() || {}
  const winW = Number(sys.windowWidth) || 375
  const statusBarHeight = Math.max(0, Number(sys.statusBarHeight) || 20)
  let mb = {}
  try {
    mb = wx.getMenuButtonBoundingClientRect() || {}
  } catch (e) {
    mb = {}
  }
  const mbTop = Number.isFinite(Number(mb.top)) ? Number(mb.top) : statusBarHeight
  const mbH = Number.isFinite(Number(mb.height)) && Number(mb.height) > 0 ? Number(mb.height) : 32
  const mbLeft = Number.isFinite(Number(mb.left)) && Number(mb.left) > 0 ? Number(mb.left) : winW - 91
  let navContentHeight = mbH + Math.max(0, mbTop - statusBarHeight) * 2
  if (!Number.isFinite(navContentHeight) || navContentHeight < 36) navContentHeight = 44
  if (navContentHeight > 64) navContentHeight = 64
  let navTotalHeight = statusBarHeight + navContentHeight
  if (!Number.isFinite(navTotalHeight) || navTotalHeight < 64) navTotalHeight = 88
  if (navTotalHeight > 120) navTotalHeight = 120
  let menuButtonWidth = Math.max(0, winW - mbLeft)
  if (!Number.isFinite(menuButtonWidth) || menuButtonWidth < 60) menuButtonWidth = 87
  return { statusBarHeight, navContentHeight, navTotalHeight, menuButtonWidth }
}

/**
 * 是否在聊天页使用 messages 集合的 db.watch 实时监听。
 * 部分环境下 watch 会触发 document.update:fail -502001（监听器内部同步），与业务代码无关。
 * 为 false 时仅用轮询拉新，更稳；为 true 可尝试实时性更好的 watch（失败时仍会降级轮询）。
 */
const IM_USE_MESSAGES_WATCH = false

function parseCreateTimeMs(raw) {
  if (raw == null) return 0
  try {
    const t = raw instanceof Date ? raw : new Date(raw)
    const ms = t.getTime()
    return Number.isFinite(ms) ? ms : 0
  } catch (e) {
    return 0
  }
}

function formatMsgTime(raw) {
  if (!raw) return ''
  let d = raw
  if (typeof raw === 'object' && raw.constructor && raw.constructor.name === 'Date') {
    d = raw
  } else {
    d = new Date(raw)
  }
  const ms = d.getTime()
  if (!Number.isFinite(ms)) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function mapCloudMessage(m, myOpenid) {
  const id = String(m._id || '')
  const isMe = String(m.senderOpenid || '') === String(myOpenid || '')
  const side = isMe ? 'right' : 'left'
  const createTimeMs = parseCreateTimeMs(m.createTime)
  const time = formatMsgTime(m.createTime)
  const t = String(m.type || 'text')

  if (t === 'text') {
    return { id, side, type: 'text', text: String(m.content || ''), time, createTimeMs }
  }
  if (t === 'image') {
    return { id, side, type: 'image', imageUrl: String(m.content || ''), time, createTimeMs }
  }
  if (t === 'product') {
    const pi = m.productInfo || {}
    const fen = Number(pi.priceFen || 0)
    const priceYuan = Math.round(fen / 100)
    return {
      id,
      side,
      type: 'goods',
      time,
      createTimeMs,
      goods: {
        title: String(pi.title || ''),
        price: priceYuan,
        shop: String(pi.shopName || ''),
        cover: String(pi.cover || '')
      }
    }
  }
  return { id, side, type: 'text', text: '', time, createTimeMs }
}

/** 按 id 去重后按时间升序 */
function mergeAndSortMessages(existing, incoming) {
  const map = new Map()
  ;(existing || []).forEach((m) => {
    if (m && m.id) map.set(m.id, m)
  })
  ;(incoming || []).forEach((m) => {
    if (m && m.id) map.set(m.id, m)
  })
  return [...map.values()].sort((a, b) => (a.createTimeMs || 0) - (b.createTimeMs || 0))
}

Page({
  data: {
    conversationId: '',
    conversation: { name: '消息', avatar: '', online: false, messages: [] },
    inputText: '',
    loading: true,
    myOpenid: '',
    myAvatar: '',
    scrollIntoView: '',
    /** 无法创建会话时的原因：self=与本店私聊被拦截 */
    blockedReason: '',
    blockedHint: '',
    /** 分页：是否可能还有更早消息 */
    hasMoreOlder: false,
    loadingOlder: false,
    /** 首屏条数（最近一页） */
    pageLimit: 40,
    olderPageLimit: 25,
    statusBarHeight: 20,
    navContentHeight: 44,
    navTotalHeight: 64,
    menuButtonWidth: 87,
    /** 是否商户/店员视角（为 true 时侧栏头像为买家，不可跳转店铺） */
    viewerIsMerchant: false,
    /** 当前会话店铺 ID，用于用户端点头像进店铺主页 */
    chatMerchantId: '',
    /** 商户端：店铺 Logo（用于右侧「自己」气泡，避免重登后用户头像未授权而不显示） */
    merchantShopAvatar: '',
    /** 顶部对方头像加载失败时改用占位 */
    peerAvatarPlaceholder:
      'https://dummyimage.com/120x120/e8ecf1/394a5e&text=%E5%BA%97',
    headerPeerAvatarFailed: false,
    /** getConversation 返回前勿渲染用户/商户顶栏，避免商户误显绿底及遮挡返回键 */
    conversationMetaLoaded: false
  },

  _messageWatcher: null,
  /** 轮询拉新（watch 关闭或失败时使用） */
  _pollTimer: null,
  _pollIntervalMs: 3500,
  /** watch 防抖定时器 */
  _watchDebounceTimer: null,
  _watchDebounceMs: 320,
  /** scroll-view 可视高度（用于判断是否接近底部） */
  _scrollViewportHeight: 0,
  /** 是否在底部附近：仅此时新消息到达才自动滚到底，避免读历史时被拽走 */
  _nearBottom: true,
  /** onShow 拉取资料的冷却，避免从店铺页返回时重复请求拖慢响应 */
  _profileRefreshAt: 0,

  onReady() {
    this._measureChatViewport()
  },

  /**
   * 计算本侧消息头像：买家用微信资料；商户/店员优先用店铺 Logo（见 getConversation.shopAvatar）
   */
  applyMyAvatarForChat() {
    const app = getApp()
    const profile = getUserProfilePreferMemory(app)
    let url = String(profile.avatarUrl || '').trim() || DEFAULT_MY_AVATAR
    if (this.data.viewerIsMerchant) {
      const shopLogo = String(this.data.merchantShopAvatar || '').trim()
      if (shopLogo) url = shopLogo
    }
    this.setData({ myAvatar: url })
  },

  async onShow() {
    // 避免与异步 onLoad 竞态：首屏由 loadConversationMeta 后的 applyMyAvatarForChat 负责
    if (this.data.loading) return
    const now = Date.now()
    const gap = 45000
    if (!this._profileRefreshAt || now - this._profileRefreshAt > gap) {
      this._profileRefreshAt = now
      await getApp().refreshUserProfile().catch(() => null)
    }
    this.applyMyAvatarForChat()
  },

  /** 测量聊天区可视高度，供距离底部计算 */
  _measureChatViewport() {
    const retry = Number(this._viewportMeasureRetry || 0)
    if (retry > 4) return
    wx.createSelectorQuery()
      .in(this)
      .select('.chat-scroll')
      .boundingClientRect((rect) => {
        if (rect && rect.height > 0) {
          this._scrollViewportHeight = rect.height
          return
        }
        this._viewportMeasureRetry = retry + 1
        setTimeout(() => this._measureChatViewport(), 120)
      })
      .exec()
  },

  onChatScroll(e) {
    const detail = e.detail || {}
    const scrollTop = Number(detail.scrollTop) || 0
    const scrollHeight = Number(detail.scrollHeight) || 0
    const h = this._scrollViewportHeight
    if (!scrollHeight || !h || scrollHeight <= h + 2) {
      this._nearBottom = true
      return
    }
    const fromBottom = scrollHeight - scrollTop - h
    this._nearBottom = fromBottom < 100
  },

  async onLoad(options) {
    options = options || {}
    const nav = computeChatNavMetrics()
    const presetShop = safeDecodeURIComponent(options.merchantName || options.shopName)
    this.setData({
      statusBarHeight: nav.statusBarHeight,
      navContentHeight: nav.navContentHeight,
      navTotalHeight: nav.navTotalHeight,
      menuButtonWidth: nav.menuButtonWidth,
      ...(presetShop ? { 'conversation.name': presetShop } : {})
    })

    const app = getApp()
    await ensureOpenidOrLogin(app)
    const myOpenid = getOpenid(app)

    const legacyId = String(options.id || '')
    let conversationId = String(options.conversationId || legacyId || '').trim()
    const merchantId = String(options.merchantId || '').trim()
    const productId = String(options.productId || '').trim()

    // 入参 merchantId 作为兜底（列表仅带 conversationId 时需等 getConversation 回填）
    this._entryMerchantId = merchantId

    this.setData({ myOpenid, myAvatar: DEFAULT_MY_AVATAR })

    try {
    if (!conversationId && merchantId) {
      // 不用全屏 Loading，避免遮挡与串行等待感；失败时仍有 toast
      const res = await call(
        'im',
        { action: 'createOrGetConversation', merchantId, productId },
        { loading: false, showError: false }
      )
      if (!res || res.code !== 0 || !res.data || !res.data.conversationId) {
        const msg = String((res && res.message) || '')
        const isSelf =
          Number(res && res.code) === 400 && (msg.includes('不能与自己') || msg.includes('自己聊天'))
        if (isSelf) {
          this.setData({
            loading: false,
            conversationMetaLoaded: true,
            blockedReason: 'self',
            blockedHint:
              '当前账号是该店铺店主或已绑定店员，无法与自己私聊。如需测试买家消息，请使用其他微信账号打开本页，或让同学从商品详情发起「联系卖家」。',
            conversation: { name: '私信', avatar: '', online: false, messages: [] }
          })
          return
        }
        if (msg) {
          wx.showToast({ title: msg.length > 20 ? msg.slice(0, 20) + '…' : msg, icon: 'none' })
        } else {
          wx.showToast({ title: '无法打开会话', icon: 'none' })
        }
        this.setData({
          loading: false,
          conversationMetaLoaded: true,
          conversation: { name: '会话', avatar: '', online: false, messages: [] }
        })
        return
      }
      conversationId = res.data.conversationId
    }

    if (!conversationId) {
      wx.showToast({ title: '缺少会话参数', icon: 'none' })
      this.setData({
        loading: false,
        conversationMetaLoaded: true,
        conversation: { name: '消息', avatar: '', online: false, messages: [] }
      })
      return
    }

    this.setData({ conversationId })

    const metaCacheKey = PageCache.buildKey('chat:meta', { v: 1, conversationId })
    const latestCacheKey = PageCache.buildKey('chat:latest', { v: 1, conversationId, limit: this.data.pageLimit })

    // 命中缓存：先渲染会话信息与最近消息，避免从其他页返回/二次进入的卡顿
    const cachedMeta = PageCache.get(metaCacheKey)
    if (cachedMeta && cachedMeta.conversation) {
      const conv = cachedMeta.conversation
      this.setData({
        viewerIsMerchant: !!cachedMeta.viewerIsMerchant,
        chatMerchantId: String(cachedMeta.chatMerchantId || ''),
        merchantShopAvatar: String(cachedMeta.merchantShopAvatar || ''),
        headerPeerAvatarFailed: false,
        conversationMetaLoaded: true,
        conversation: {
          ...(this.data.conversation || {}),
          ...(conv || {}),
          messages: (this.data.conversation && this.data.conversation.messages) || []
        }
      })
      if (conv && conv.name) wx.setNavigationBarTitle({ title: conv.name })
    }
    const cachedLatest = PageCache.get(latestCacheKey)
    if (cachedLatest && Array.isArray(cachedLatest.messages)) {
      const conv = this.data.conversation || { name: '店铺', avatar: '', online: false }
      this.setData({
        'conversation.messages': cachedLatest.messages,
        conversation: { ...conv, messages: cachedLatest.messages },
        hasMoreOlder: !!cachedLatest.hasMoreOlder
      })
      this._nearBottom = true
      this._scrollToBottom(cachedLatest.messages)
    }

    // 会话元数据与微信资料并行拉取，缩短首屏可交互时间（缓存命中时也会后台刷新）
    await Promise.all([this.loadConversationMeta(conversationId), app.refreshUserProfile().catch(() => null)])
    this._profileRefreshAt = Date.now()
    this.applyMyAvatarForChat()
    // 已读与角标不阻塞消息列表展示
    call('im', { action: 'markRead', conversationId }, { showError: false }).catch(() => {})
    syncMessageTabBadge().catch(() => {})
    await this.loadMessagesLatest({ showError: false })
    this.startMessageWatch(conversationId)
    } catch (err) {
      console.warn('chat onLoad', err)
      wx.showToast({ title: '页面异常，请返回重试', icon: 'none' })
    } finally {
      this.setData({ loading: false })
    }
  },

  onUnload() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer)
      this._pollTimer = null
    }
    if (this._watchDebounceTimer) {
      clearTimeout(this._watchDebounceTimer)
      this._watchDebounceTimer = null
    }
    if (this._messageWatcher && typeof this._messageWatcher.close === 'function') {
      try {
        this._messageWatcher.close()
      } catch (e) {
        console.warn('close watcher', e)
      }
    }
    this._messageWatcher = null
    syncMessageTabBadge().catch(() => {})
  },

  async loadConversationMeta(conversationId) {
    const res = await call('im', { action: 'getConversation', conversationId }, { showError: false })
    if (!res || res.code !== 0 || !res.data) {
      const fallbackMid = String(this._entryMerchantId || '').trim()
      this.setData({
        viewerIsMerchant: false,
        chatMerchantId: fallbackMid,
        merchantShopAvatar: '',
        headerPeerAvatarFailed: false,
        conversationMetaLoaded: true,
        conversation: { name: '店铺', avatar: '', online: false, messages: [] }
      })
      return
    }
    const d = res.data
    const conv = this.data.conversation || {}
    const title = String(d.name || d.shopName || '').trim() || '店铺'
    const mid = String(d.merchantId || '').trim() || String(this._entryMerchantId || '').trim()
    const viewerIsMerchant = !!d.viewerIsMerchant
    const merchantShopAvatar = viewerIsMerchant ? String(d.shopAvatar || '').trim() : ''
    this.setData({
      viewerIsMerchant,
      chatMerchantId: mid,
      merchantShopAvatar,
      headerPeerAvatarFailed: false,
      conversationMetaLoaded: true,
      conversation: {
        ...conv,
        name: title,
        avatar: d.avatar || '',
        online: !!d.online,
        messages: conv.messages || []
      }
    })
    wx.setNavigationBarTitle({ title })
    const metaCacheKey = PageCache.buildKey('chat:meta', { v: 1, conversationId: String(conversationId || '').trim() })
    PageCache.set(metaCacheKey, {
      viewerIsMerchant,
      chatMerchantId: mid,
      merchantShopAvatar,
      conversation: {
        name: title,
        avatar: d.avatar || '',
        online: !!d.online
      }
    })
  },

  /** 首屏：最近一页消息 */
  async loadMessagesLatest(opt = {}) {
    const { showError = true } = opt
    const conversationId = this.data.conversationId
    if (!conversationId) return
    const res = await call(
      'im',
      {
        action: 'listMessages',
        conversationId,
        limit: this.data.pageLimit,
        mode: 'latest'
      },
      { showError }
    )
    if (!res || res.code !== 0 || !res.data) return
    const myOpenid = this.data.myOpenid
    const list = (res.data.list || []).map((m) => mapCloudMessage(m, myOpenid))
    const conv = this.data.conversation || { name: '店铺', avatar: '', online: false }
    const hasMoreOlder = !!res.data.hasMoreOlder
    this.setData({
      'conversation.messages': list,
      conversation: { ...conv, messages: list },
      hasMoreOlder
    })
    this._nearBottom = true
    this._scrollToBottom(list)

    const latestCacheKey = PageCache.buildKey('chat:latest', { v: 1, conversationId, limit: this.data.pageLimit })
    PageCache.set(latestCacheKey, { messages: list, hasMoreOlder })
  },

  /**
   * 实时：只拉取比当前最后一条更新的消息，合并去重
   * @param {{ forceScroll?: boolean }} opt forceScroll 为 true 时始终滚到底（如刚发送）
   */
  async fetchNewerMessages(opt = {}) {
    const forceScroll = !!opt.forceScroll
    const conversationId = this.data.conversationId
    if (!conversationId) return
    const msgs = this.data.conversation.messages || []
    if (msgs.length === 0) {
      await this.loadMessagesLatest()
      return
    }
    const last = msgs[msgs.length - 1]
    const afterMs = last && last.createTimeMs ? last.createTimeMs : 0
    if (!afterMs) {
      await this.loadMessagesLatest()
      return
    }
    const res = await call(
      'im',
      {
        action: 'listMessages',
        conversationId,
        limit: 80,
        mode: 'newer',
        afterCreateTimeMs: afterMs
      },
      { showError: false }
    )
    if (!res || res.code !== 0 || !res.data) return
    const myOpenid = this.data.myOpenid
    const incoming = (res.data.list || []).map((m) => mapCloudMessage(m, myOpenid))
    if (incoming.length === 0) return
    const merged = mergeAndSortMessages(msgs, incoming)
    const conv = this.data.conversation || { name: '店铺', avatar: '', online: false }
    this.setData({
      'conversation.messages': merged,
      conversation: { ...conv, messages: merged }
    })
    if (forceScroll || this._nearBottom) {
      this._scrollToBottom(merged)
    }
  },

  /** 上拉顶部：加载更早历史 */
  async onScrollToUpper() {
    if (!this.data.hasMoreOlder || this.data.loadingOlder) return
    const conversationId = this.data.conversationId
    const msgs = this.data.conversation.messages || []
    const first = msgs[0]
    if (!first || !first.createTimeMs) return
    this.setData({ loadingOlder: true })
    const res = await call(
      'im',
      {
        action: 'listMessages',
        conversationId,
        limit: this.data.olderPageLimit,
        mode: 'older',
        beforeCreateTimeMs: first.createTimeMs
      },
      { showError: true }
    )
    this.setData({ loadingOlder: false })
    if (!res || res.code !== 0 || !res.data) return
    const myOpenid = this.data.myOpenid
    const older = (res.data.list || []).map((m) => mapCloudMessage(m, myOpenid))
    if (older.length === 0) {
      this.setData({ hasMoreOlder: false })
      return
    }
    const merged = mergeAndSortMessages(older, msgs)
    const conv = this.data.conversation || { name: '店铺', avatar: '', online: false }
    this.setData({
      'conversation.messages': merged,
      conversation: { ...conv, messages: merged },
      hasMoreOlder: !!res.data.hasMoreOlder
    })
  },

  _scrollToBottom(list) {
    const last = (list || []).slice(-1)[0]
    if (last && last.id) {
      this.setData({ scrollIntoView: `msg-${last.id}` })
    }
  },

  /** 定时拉取新消息 */
  _startMessagePoll(conversationId) {
    if (this._pollTimer) return
    const cid = String(conversationId || '').trim()
    if (!cid) return
    this._pollTimer = setInterval(() => {
      if (String(this.data.conversationId || '').trim() !== cid) return
      this.fetchNewerMessages().catch(() => {})
    }, this._pollIntervalMs)
  },

  startMessageWatch(conversationId) {
    const cid = String(conversationId || '').trim()
    if (!cid) return

    if (!IM_USE_MESSAGES_WATCH || !wx.cloud) {
      this._startMessagePoll(cid)
      return
    }

    const db = wx.cloud.database()
    const onWatchFail = (reason) => {
      console.warn('messages.watch fallback poll', reason)
      if (this._messageWatcher && typeof this._messageWatcher.close === 'function') {
        try {
          this._messageWatcher.close()
        } catch (e) {
          console.warn('watch close', e)
        }
      }
      this._messageWatcher = null
      if (!this._pollTimer) this._startMessagePoll(cid)
    }
    try {
      this._messageWatcher = db
        .collection('messages')
        .where({ conversationId: cid })
        .watch({
          onChange: () => {
            if (this._watchDebounceTimer) clearTimeout(this._watchDebounceTimer)
            this._watchDebounceTimer = setTimeout(() => {
              this._watchDebounceTimer = null
              this.fetchNewerMessages()
            }, this._watchDebounceMs)
          },
          onError: (err) => {
            console.warn('messages.watch', err)
            onWatchFail(err)
          }
        })
    } catch (e) {
      console.warn('watch init', e)
      onWatchFail(e)
    }
  },

  onBackTap() {
    wx.navigateBack({ delta: 1 })
  },

  /** 顶部栏：头像 + 名称区域（与消息区左头像同逻辑） */
  onPeerShopHeaderTap() {
    this.onPeerShopAvatarTap()
  },

  /** 用户端：点击对方（商户）头像进入店铺主页；商户端（左为买家头像）不处理 */
  onPeerShopAvatarTap() {
    if (this.data.viewerIsMerchant) return
    const mid = String(this.data.chatMerchantId || '').trim()
    if (!mid) {
      wx.showToast({ title: '暂无法打开店铺', icon: 'none' })
      return
    }
    const conv = this.data.conversation || {}
    const name = encodeURIComponent(String(conv.name || '店铺主页'))
    wx.navigateTo({
      url: `/pages/shop/detail/detail?merchantId=${encodeURIComponent(mid)}&merchantName=${name}`
    })
  },

  /** 顶部对方头像加载失败 */
  onHeaderPeerAvatarError() {
    this.setData({ headerPeerAvatarFailed: true })
  },

  /**
   * 订单：买家进入「我的订单」并筛选该店铺；商户进入「店铺订单」
   */
  onOrderTap() {
    if (this.data.blockedReason) return
    const mid = String(this.data.chatMerchantId || '').trim()
    if (this.data.viewerIsMerchant) {
      let url = '/pages/merchant/order/order'
      if (mid) url += `?merchantId=${encodeURIComponent(mid)}`
      wx.navigateTo({ url })
      return
    }
    if (!mid) {
      wx.showToast({ title: '暂无关联店铺', icon: 'none' })
      return
    }
    wx.navigateTo({
      url: `/pages/order/list/list?merchantId=${encodeURIComponent(mid)}`
    })
  },

  /** 本侧头像图加载失败时回退占位，避免空白灰块 */
  onMyAvatarImageError() {
    this.setData({ myAvatar: DEFAULT_MY_AVATAR })
  },

  onInputChange(e) {
    this.setData({ inputText: String(e.detail.value || '') })
  },

  async onSendTap() {
    const text = String(this.data.inputText || '').trim()
    if (!text) return
    const conversationId = this.data.conversationId
    if (!conversationId) return

    this.setData({ inputText: '' })
    const res = await call(
      'im',
      { action: 'sendMessage', conversationId, type: 'text', content: text },
      { loading: false, showError: true }
    )
    if (res && res.code === 0) {
      await this.fetchNewerMessages({ forceScroll: true })
      syncMessageTabBadge().catch(() => {})
    }
  },

  /** 选择图片并上传云存储后发送图片消息 */
  async onChooseImageTap() {
    const conversationId = this.data.conversationId
    if (!conversationId || this.data.blockedReason) return

    const pick = () =>
      new Promise((resolve, reject) => {
        if (wx.chooseMedia) {
          wx.chooseMedia({
            count: 1,
            mediaType: ['image'],
            sourceType: ['album', 'camera'],
            success: (res) => {
              const f = res.tempFiles && res.tempFiles[0]
              if (f && f.tempFilePath) resolve(f.tempFilePath)
              else reject(new Error('no file'))
            },
            fail: reject
          })
        } else {
          wx.chooseImage({
            count: 1,
            sizeType: ['compressed'],
            sourceType: ['album', 'camera'],
            success: (res) => {
              const p = res.tempFilePaths && res.tempFilePaths[0]
              if (p) resolve(p)
              else reject(new Error('no file'))
            },
            fail: reject
          })
        }
      })

    let tempPath = ''
    try {
      tempPath = await pick()
    } catch (e) {
      return
    }

    const ext = (tempPath.split('.').pop() || 'jpg').replace(/[^a-z0-9]/gi, '') || 'jpg'
    const cloudPath = `im/${conversationId}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`

    wx.showLoading({ title: '发送中...', mask: true })
    try {
      const up = await wx.cloud.uploadFile({ cloudPath, filePath: tempPath })
      const fileID = up.fileID
      if (!fileID) {
        wx.showToast({ title: '上传失败', icon: 'none' })
        return
      }
      const sendRes = await call(
        'im',
        { action: 'sendMessage', conversationId, type: 'image', content: fileID },
        { loading: false, showError: true }
      )
      if (sendRes && sendRes.code === 0) {
        await this.fetchNewerMessages({ forceScroll: true })
        syncMessageTabBadge().catch(() => {})
      }
    } catch (err) {
      console.warn('send image', err)
      wx.showToast({ title: '发送失败', icon: 'none' })
    } finally {
      wx.hideLoading()
    }
  }
})
