const { call } = require('../../utils/request')
const { getHeaderNavMetrics } = require('../../utils/header-nav-metrics')
const { syncMessageTabBadge } = require('../../utils/message-badge')
const { getCurrentRole } = require('../../utils/app-session')
const { fenToYuan } = require('../../utils/price')
const HOME_NOTICE_CACHE_KEY = 'homeNoticeCache'
// 首页动态数据缓存（商品/服务/店铺）
const HOME_FEEDS_CACHE_KEY = 'homeFeedsCache'
// 首页轮播缓存
const HOME_BANNERS_CACHE_KEY = 'homeBannersCache'
// 首页接口缓存有效期（毫秒）
const HOME_CACHE_TTL_MS = 30 * 1000
// 店铺头像缺省占位（与云函数 listForHome 默认一致）
const DEFAULT_HOME_SHOP_AVATAR = 'https://dummyimage.com/200x200/e8ecf1/8899aa&text=%E5%BA%97'
// 首页「按品类找」跳转商城 Tab 时携带的分类（与 product/list 中 CATEGORY_ROWS id 一致）
const PENDING_HOME_CATEGORY_KEY = 'pendingHomeCategory'

function formatNoticeTime(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  const ts = new Date(text.replace(/-/g, '/')).getTime()
  if (!Number.isFinite(ts)) return text
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}

/** 首页公告卡片右侧日期展示 MM-DD */
function formatNoticeShortDate(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  const ts = new Date(text.replace(/-/g, '/')).getTime()
  if (!Number.isFinite(ts)) return ''
  const d = new Date(ts)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${m}-${day}`
}

/** 首页「按店铺逛」卡片：评分展示（与图1一致，一位小数；无有效评分时占位） */
function formatHomeShopRating(r) {
  const n = Number(r || 0)
  if (n <= 0) return '5.0'
  if (n > 10) return (n / 10).toFixed(1)
  return n.toFixed(1)
}

/** 云端未返回品类时，根据店名关键词粗略归类（仅用于展示） */
function guessHomeShopCategoryLabel(name) {
  const n = String(name || '')
  if (/文创|拾光|手工|定制|创意/.test(n)) return '文创好物'
  if (/烘焙|面包|蛋糕|甜|糕/.test(n)) return '手工烘焙'
  if (/数码|电子|配件|手机|电脑/.test(n)) return '数码周边'
  if (/咖啡|饮|茶|餐|食/.test(n)) return '轻餐饮品'
  if (/百货|优/.test(n)) return '百货精选'
  return '精选店铺'
}

function resolveNoticeTag(text, explicitTag) {
  const normalized = String(explicitTag || '').trim()
  if (normalized === '紧急' || normalized === '活动' || normalized === '通知') {
    return {
      text: normalized,
      cls: normalized === '紧急' ? 'tag-urgent' : (normalized === '活动' ? 'tag-activity' : 'tag-normal')
    }
  }
  const content = String(text || '')
  if (/(紧急|重要|预警)/.test(content)) return { text: '紧急', cls: 'tag-urgent' }
  if (/(活动|报名|招募)/.test(content)) return { text: '活动', cls: 'tag-activity' }
  return { text: '通知', cls: 'tag-normal' }
}

function decorateNoticeItem(item, index, fallbackPrefix) {
  const text = String(item?.text || '').trim()
  if (!text) return null
  const tag = resolveNoticeTag(text, item?.tag)
  const explicitTitle = String(item?.title || '').trim()
  const explicitSub = String(item?.subtitle || item?.subTitle || '').trim()
  let title = explicitTitle
  let subtitle = explicitSub
  if (!title && !subtitle) {
    const lines = text.split(/\n/).map((l) => l.trim()).filter(Boolean)
    if (lines.length >= 2) {
      title = lines[0]
      subtitle = lines.slice(1).join(' ')
    } else {
      title = text
      subtitle = ''
    }
  } else if (title && !subtitle) {
    subtitle = ''
  }
  const pt = item?.publishTime || item?.startTime || ''
  return {
    id: String(item?.id || `${fallbackPrefix}_${index + 1}`),
    text,
    title,
    subtitle,
    publishTime: String(pt || ''),
    displayTime: formatNoticeTime(pt || ''),
    shortDate: formatNoticeShortDate(pt || ''),
    tagText: tag.text,
    tagClass: tag.cls
  }
}

function toPriceText(raw) {
  return fenToYuan(raw)
}

function resolveProductTitle(item) {
  return String(item?.name || item?.title || '').trim()
}

/** 为你推荐：价格千分位展示（与图二一致） */
function formatRecommendPriceDisplayYuan(yuan) {
  const n = Math.floor(Number(yuan) || 0)
  try {
    return n.toLocaleString('zh-CN')
  } catch (e) {
    return String(n)
  }
}

/** 将商品列表项映射为首页「为你推荐」卡片数据 */
function mapRecommendListRaw(rawList) {
  if (!Array.isArray(rawList) || rawList.length === 0) return []
  return rawList.slice(0, 4).map((item, index) => {
    const yuan = Number(toPriceText(item?.price || 0))
    const sold = Number(item?.salesCount ?? item?.soldCount ?? item?.sales ?? 0)
    return {
      id: String(item?._id || item?.id || `rec_api_${index}`),
      img: String(item?.image || item?.coverImage || item?.cover || ''),
      title: resolveProductTitle(item) || '校园优选商品',
      shop: String(item?.merchantName || item?.shopName || '校园店铺'),
      price: yuan,
      priceDisplay: formatRecommendPriceDisplayYuan(yuan),
      soldShort: `已售${sold}`
    }
  })
}

/** 将服务列表项映射为首页「创客服务」卡片数据（版式与为你推荐图二一致） */
function mapRecommendServiceListRaw(rawList) {
  if (!Array.isArray(rawList) || rawList.length === 0) return []
  return rawList.slice(0, 4).map((item, index) => {
    const yuan = Number(toPriceText(item?.price || 0))
    const booked = Number(item?.bookingCount || 0)
    return {
      id: String(item?._id || item?.id || `rec_svc_${index}`),
      img: String(item?.coverImage || ''),
      title: String(item?.name || '').trim() || '校园创客服务',
      shop: String(item?.merchantName || '校园店铺'),
      price: yuan,
      priceDisplay: formatRecommendPriceDisplayYuan(yuan),
      soldShort: `已约${booked}`
    }
  })
}

Page({
  data: {
    role: 'user',
    /* 相对 pages/index，确保本地 PNG 在各端能加载 */
    /* 首页「按品类找」：单行 5 个（与商城列表 keyword 对应） */
    categoryEntryList: [
      { id: 'cultural', name: '文创', iconSrc: '../../images/home-category/brush.png', keyword: '文创' },
      { id: 'daily', name: '百货', iconSrc: '../../images/home-category/bag.png', keyword: '百货' },
      { id: 'food', name: '餐饮', iconSrc: '../../images/home-category/food.png', keyword: '餐饮' },
      { id: 'tech', name: '技术', iconSrc: '../../images/home-category/tech.png', keyword: '维修' },
      { id: 'study', name: '学习', iconSrc: '../../images/home-category/learn.png', keyword: '文具' }
    ],
    homeShopList: [],
    /** 首页轮播：由 system.getHomeBanners（或独立 getHomeBanners）+ banners 集合下发，见 loadHomeBanners */
    bannerList: [],
    currentBannerIndex: 0,
    defaultGoodsImage: 'https://dummyimage.com/600x600/f2f4f7/a5acb8&text=goods',
    goodsList: [],
    recommendServiceList: [],
    recommendList: [],
    /** 为你推荐：当前页码（换一批递增，末页后回到第 1 页） */
    recommendPage: 1,
    recommendHasMore: false,
    recommendRefreshLoading: false,
    /** 创客服务：同上 */
    recommendServicePage: 1,
    recommendServiceHasMore: false,
    serviceRefreshLoading: false,
    noticeEnabled: false,
    noticeItems: [],
    noticeList: [],
    currentNoticeIndex: 0,
    currentNoticeText: '',
    noticeText: '',
    noticeHint: '',
    noticeLoaded: false,
    noticeExpanded: false,
    noticeCanExpand: false,
    noticePopupVisible: false,
    noticePopupTitle: '',
    noticePopupTime: '',
    noticePopupParagraphs: [],
    noticePopupTagText: '',
    noticePopupTagClass: '',
    noticePopupShortDate: '',
    loadingNotice: false,
    navigating: false,
    switchingRole: false,
    /** 自定义顶栏（与胶囊对齐） */
    statusBarHeight: 20,
    navContentHeight: 44,
    menuButtonWidth: 87
  },

  getValidCache(key) {
    const cache = wx.getStorageSync(key) || null
    if (!cache || typeof cache !== 'object') return null
    const updateTime = Number(cache.updateTime || 0)
    if (!updateTime) return null
    if (Date.now() - updateTime > HOME_CACHE_TTL_MS) return null
    return cache
  },

  /** 更新首页动态数据缓存（局部字段合并） */
  updateHomeFeedsCache(partial = {}) {
    const current = wx.getStorageSync(HOME_FEEDS_CACHE_KEY) || {}
    const next = {
      ...current,
      ...partial,
      updateTime: Date.now()
    }
    wx.setStorageSync(HOME_FEEDS_CACHE_KEY, next)
  },

  onLoad() {
    const m = getHeaderNavMetrics()
    this.setData({
      statusBarHeight: m.statusBarHeight,
      navContentHeight: m.navContentHeight,
      menuButtonWidth: m.menuButtonWidth
    })
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 })
    }
    if (this.data.navigating) {
      this.setData({ navigating: false })
    }
    syncMessageTabBadge().catch(() => {})
    const role = getCurrentRole(getApp())
    this.setData({ role })
    this.loadHomeNotice()
    this.loadHomeBanners({ force: false })
    this.loadHomeFeeds({ force: false })
  },

  async onPullDownRefresh() {
    // 公告内部会处理 stopPullDownRefresh（且会 toast“已刷新”），这里补齐轮播/推荐的刷新闭环
    this.loadHomeNotice({ fromRefresh: true })
    await Promise.allSettled([
      this.loadHomeBanners({ force: true }),
      this.loadHomeFeeds({ force: true })
    ])
    // 兜底：如果公告失败未 stop，下拉刷新不应一直转圈
    wx.stopPullDownRefresh()
  },

  /** 拉取首页轮播（banners 集合；优先 system.getHomeBanners，兼容独立云函数 getHomeBanners） */
  async loadHomeBanners(options = {}) {
    const { force = false } = options
    if (!force) {
      const cache = this.getValidCache(HOME_BANNERS_CACHE_KEY)
      if (cache && Array.isArray(cache.bannerList) && cache.bannerList.length > 0) {
        this.setData({ bannerList: cache.bannerList, currentBannerIndex: 0 })
        return
      }
    }
    let res = await call('system', { action: 'getHomeBanners' }, { showError: false })
    if (!res || res.code !== 0 || !res.data || !Array.isArray(res.data.list)) {
      res = await call('getHomeBanners', {}, { showError: false })
    }
    if (res && res.code === 0 && res.data && Array.isArray(res.data.list) && res.data.list.length > 0) {
      const bannerList = res.data.list.map((row, idx) => ({
        id: String(row.id || row._id || `banner_${idx}`),
        img: String(row.imageUrl || '').trim(),
        title: String(row.title || '').trim() || '环院创客帮',
        subTitle: String(row.subTitle || '').trim(),
        targetType: String(row.targetType || 'none').trim() || 'none',
        targetValue: String(row.targetValue || '').trim(),
        targetId: String(row.targetValue || '').trim(),
        targetPath: String(row.targetPath || '').trim()
      }))
      this.setData({ bannerList, currentBannerIndex: 0 })
      wx.setStorageSync(HOME_BANNERS_CACHE_KEY, { bannerList, updateTime: Date.now() })
    }
  },

  // 首页动态数据：推荐商品 + 创客服务推荐；按店铺逛来自 merchants
  async loadHomeFeeds(options = {}) {
    const { force = false } = options
    if (!force) {
      const cache = this.getValidCache(HOME_FEEDS_CACHE_KEY)
      if (cache) {
        // 命中缓存时优先渲染，避免 onShow 反复请求导致卡顿
        this.setData({
          recommendList: Array.isArray(cache.recommendList) ? cache.recommendList : [],
          recommendPage: Number(cache.recommendPage || 1) || 1,
          recommendHasMore: !!cache.recommendHasMore,
          recommendServiceList: Array.isArray(cache.recommendServiceList) ? cache.recommendServiceList : [],
          recommendServicePage: Number(cache.recommendServicePage || 1) || 1,
          recommendServiceHasMore: !!cache.recommendServiceHasMore,
          homeShopList: Array.isArray(cache.homeShopList) ? cache.homeShopList : []
        })
        return
      }
    }

    // 缓存失效/强制刷新：先清空列表，避免接口失败时残留旧数据
    this.setData({ recommendList: [], recommendServiceList: [], homeShopList: [] })
    // 首屏优先：商品/服务先返回先渲染；店铺列表延后加载
    const [productRes, serviceRes] = await Promise.all([
      call('product', { action: 'getList', page: 1, pageSize: 4 }, { showError: false }),
      call('service', { action: 'getList', page: 1, pageSize: 4 }, { showError: false })
    ])
    if ((!productRes || productRes.code !== 0) && (!serviceRes || serviceRes.code !== 0)) {
      wx.showToast({ title: '推荐数据加载失败', icon: 'none' })
    }

    if (productRes && productRes.code === 0 && Array.isArray(productRes.data?.list)) {
      const recommendList = mapRecommendListRaw(productRes.data.list)
      this.setData({
        recommendList,
        recommendPage: 1,
        recommendHasMore: !!(productRes.data && productRes.data.hasMore)
      })
    } else {
      this.setData({ recommendList: [], recommendHasMore: false })
    }

    if (serviceRes && serviceRes.code === 0 && Array.isArray(serviceRes.data?.list)) {
      const recommendServiceList = mapRecommendServiceListRaw(serviceRes.data.list)
      this.setData({
        recommendServiceList,
        recommendServicePage: 1,
        recommendServiceHasMore: !!(serviceRes.data && serviceRes.data.hasMore)
      })
    } else {
      this.setData({ recommendServiceList: [], recommendServiceHasMore: false })
    }

    // 「按店铺逛」：放在推荐之后加载，避免阻塞首屏
    let homeShopList = []
    const shopRes = await call('merchant', { action: 'listForHome', pageSize: 24 }, { showError: false })
    if (shopRes && shopRes.code === 0 && Array.isArray(shopRes.data?.list)) {
      homeShopList = shopRes.data.list.map((row, idx) => {
        const name = String(row.name || '').trim() || '店铺'
        const cat = String(row.categoryLabel || '').trim()
        return {
          id: String(row.merchantId || `shop_${idx}`),
          merchantId: String(row.merchantId || ''),
          name,
          avatar: String(row.logo || '').trim() || DEFAULT_HOME_SHOP_AVATAR,
          ratingText: formatHomeShopRating(row.shopRating),
          categoryLabel: cat || guessHomeShopCategoryLabel(name)
        }
      })
      this.setData({ homeShopList })
    }

    // 缓存首页动态数据，避免切后台/回前台触发 onShow 重复加载
    wx.setStorageSync(HOME_FEEDS_CACHE_KEY, {
      recommendList: this.data.recommendList || [],
      recommendPage: this.data.recommendPage || 1,
      recommendHasMore: !!this.data.recommendHasMore,
      recommendServiceList: this.data.recommendServiceList || [],
      recommendServicePage: this.data.recommendServicePage || 1,
      recommendServiceHasMore: !!this.data.recommendServiceHasMore,
      homeShopList,
      updateTime: Date.now()
    })
  },

  /**
   * 换一批：请求下一页商品；若无更多则回到第 1 页
   */
  async loadRecommendBatch(targetPage) {
    if (this.data.recommendRefreshLoading) return
    const page = Math.max(1, Number(targetPage) || 1)
    this.setData({ recommendRefreshLoading: true })
    try {
      const res = await call('product', { action: 'getList', page, pageSize: 4 }, { showError: false })
      let activeRes = res
      let rows = res && res.code === 0 && Array.isArray(res.data?.list) ? res.data.list : []
      let usePage = page
      if (rows.length === 0 && page > 1) {
        const res1 = await call('product', { action: 'getList', page: 1, pageSize: 4 }, { showError: false })
        activeRes = res1
        rows = res1 && res1.code === 0 && Array.isArray(res1.data?.list) ? res1.data.list : []
        usePage = 1
      }
      const recommendList = mapRecommendListRaw(rows)
      if (recommendList.length === 0) {
        wx.showToast({ title: '暂无商品', icon: 'none' })
      } else {
        this.setData({
          recommendList,
          recommendPage: usePage,
          recommendHasMore: !!(activeRes && activeRes.code === 0 && activeRes.data && activeRes.data.hasMore)
        })
        // 用户已看到“换一批”的结果，刷新缓存，回到首页不再重复请求
        this.updateHomeFeedsCache({
          recommendList,
          recommendPage: usePage,
          recommendHasMore: !!(activeRes && activeRes.code === 0 && activeRes.data && activeRes.data.hasMore)
        })
      }
    } finally {
      this.setData({ recommendRefreshLoading: false })
    }
  },

  /** 为你推荐：右上角换一批 */
  onRecommendRefreshTap() {
    const cur = Number(this.data.recommendPage) || 1
    const nextPage = this.data.recommendHasMore ? cur + 1 : 1
    this.loadRecommendBatch(nextPage)
  },

  /** 创客服务：换一批 */
  async loadServiceBatch(targetPage) {
    if (this.data.serviceRefreshLoading) return
    const page = Math.max(1, Number(targetPage) || 1)
    this.setData({ serviceRefreshLoading: true })
    try {
      const res = await call('service', { action: 'getList', page, pageSize: 4 }, { showError: false })
      let activeRes = res
      let rows = res && res.code === 0 && Array.isArray(res.data?.list) ? res.data.list : []
      let usePage = page
      if (rows.length === 0 && page > 1) {
        const res1 = await call('service', { action: 'getList', page: 1, pageSize: 4 }, { showError: false })
        activeRes = res1
        rows = res1 && res1.code === 0 && Array.isArray(res1.data?.list) ? res1.data.list : []
        usePage = 1
      }
      const recommendServiceList = mapRecommendServiceListRaw(rows)
      if (recommendServiceList.length === 0) {
        wx.showToast({ title: '暂无服务', icon: 'none' })
      } else {
        this.setData({
          recommendServiceList,
          recommendServicePage: usePage,
          recommendServiceHasMore: !!(activeRes && activeRes.code === 0 && activeRes.data && activeRes.data.hasMore)
        })
        this.updateHomeFeedsCache({
          recommendServiceList,
          recommendServicePage: usePage,
          recommendServiceHasMore: !!(activeRes && activeRes.code === 0 && activeRes.data && activeRes.data.hasMore)
        })
      }
    } finally {
      this.setData({ serviceRefreshLoading: false })
    }
  },

  onServiceRefreshTap() {
    const cur = Number(this.data.recommendServicePage) || 1
    const nextPage = this.data.recommendServiceHasMore ? cur + 1 : 1
    this.loadServiceBatch(nextPage)
  },

  async loadHomeNotice(options = {}) {
    const { fromRefresh = false } = options
    if (this.data.loadingNotice) {
      if (fromRefresh) wx.stopPullDownRefresh()
      return
    }
    this.setData({ loadingNotice: true })
    const res = await call('system', { action: 'getHomeNotice' }, { showError: false })
    if (res && res.code === 0) {
      const enabled = Boolean(res.data && res.data.enabled)
      const noticeItems = Array.isArray(res.data && res.data.noticeItems)
        ? res.data.noticeItems.map((item, index) => decorateNoticeItem(item, index, 'notice')).filter((item) => !!item)
        : []
      const notices = Array.isArray(res.data && res.data.notices)
        ? res.data.notices.map((item) => String(item || '').trim()).filter((item) => !!item)
        : []
      const plainItems = notices
        .map((item, index) => decorateNoticeItem({ id: `notice_text_${index + 1}`, text: item }, index, 'notice_text'))
        .filter((item) => !!item)
      const finalItems = noticeItems.length > 0 ? noticeItems : plainItems
      const noticeText = finalItems.length > 0
        ? finalItems.map((item) => item.text).join('\n')
        : String((res.data && res.data.noticeText) || '')
      const hasContent = !!noticeText
      const cacheData = { enabled, notices, noticeItems: finalItems, noticeText, updateTime: Date.now() }
      const firstNoticeText = finalItems[0] ? finalItems[0].text : noticeText
      wx.setStorageSync(HOME_NOTICE_CACHE_KEY, cacheData)
      this.setData({
        noticeEnabled: enabled && hasContent,
        noticeItems: finalItems,
        noticeList: finalItems.map((item) => item.text),
        currentNoticeIndex: 0,
        currentNoticeText: finalItems[0] ? finalItems[0].text : '',
        noticeText,
        noticeHint: enabled && !hasContent ? '公告已开启，内容待管理员配置' : '当前暂无平台公告',
        noticeLoaded: true,
        noticeExpanded: false,
        noticeCanExpand: firstNoticeText.length > 48
      })
    } else if (!this.data.noticeText) {
      const cacheData = wx.getStorageSync(HOME_NOTICE_CACHE_KEY) || null
      const cacheEnabled = Boolean(cacheData && cacheData.enabled)
      const cacheNoticeItems = Array.isArray(cacheData && cacheData.noticeItems)
        ? cacheData.noticeItems.map((item, index) => decorateNoticeItem(item, index, 'notice_cache')).filter((item) => !!item)
        : []
      const cacheNoticeList = Array.isArray(cacheData && cacheData.notices)
        ? cacheData.notices.map((item) => String(item || '').trim()).filter((item) => !!item)
        : []
      const cacheFinalItems = cacheNoticeItems.length > 0
        ? cacheNoticeItems
        : cacheNoticeList
          .map((item, index) => decorateNoticeItem({ id: `notice_cache_text_${index + 1}`, text: item }, index, 'notice_cache_text'))
          .filter((item) => !!item)
      const cacheNoticeText = cacheFinalItems.length > 0
        ? cacheFinalItems.map((item) => item.text).join('\n')
        : String((cacheData && cacheData.noticeText) || '')
      const cacheHasContent = !!cacheNoticeText
      const firstCacheNoticeText = cacheFinalItems[0] ? cacheFinalItems[0].text : cacheNoticeText
      this.setData({
        noticeEnabled: cacheEnabled && cacheHasContent,
        noticeItems: cacheFinalItems,
        noticeList: cacheFinalItems.map((item) => item.text),
        currentNoticeIndex: 0,
        currentNoticeText: cacheFinalItems[0] ? cacheFinalItems[0].text : '',
        noticeText: cacheNoticeText,
        noticeHint: cacheHasContent ? '公告读取失败，已展示上次缓存内容' : '公告加载失败，可下拉重试',
        noticeLoaded: true,
        noticeExpanded: false,
        noticeCanExpand: firstCacheNoticeText.length > 48
      })
    }
    this.setData({ loadingNotice: false })
    if (fromRefresh) {
      wx.stopPullDownRefresh()
      wx.showToast({ title: '已刷新', icon: 'none' })
    }
  },

  syncCurrentNotice(index) {
    const list = this.data.noticeItems || []
    if (!Array.isArray(list) || list.length === 0) {
      this.setData({
        currentNoticeIndex: 0,
        currentNoticeText: '',
        noticeCanExpand: false,
        noticeExpanded: false
      })
      return
    }
    const safeIndex = ((Number(index) || 0) + list.length) % list.length
    const text = String((list[safeIndex] && list[safeIndex].text) || '')
    this.setData({
      currentNoticeIndex: safeIndex,
      currentNoticeText: text,
      noticeCanExpand: text.length > 48,
      noticeExpanded: false
    })
  },

  onNoticeSwiperChange(e) {
    const index = Number(e.detail.current || 0)
    this.syncCurrentNotice(index)
  },

  getCurrentNoticeItem() {
    const list = this.data.noticeItems || []
    const index = Number(this.data.currentNoticeIndex || 0)
    if (!Array.isArray(list) || list.length === 0) return null
    return list[index] || null
  },

  onNoticeDetailTap(e) {
    const idx = e && e.currentTarget && e.currentTarget.dataset
      ? Number(e.currentTarget.dataset.index)
      : NaN
    if (Number.isFinite(idx) && idx >= 0) {
      this.syncCurrentNotice(idx)
    }
    const item = this.getCurrentNoticeItem()
    if (!item || !item.text) return
    const paragraphs = String(item.text || '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => !!line)
    const popupTitle = String(item.title || '').trim() || '公告详情'
    this.setData({
      noticePopupVisible: true,
      noticePopupTitle: popupTitle,
      noticePopupTime: item.displayTime || '',
      noticePopupParagraphs: paragraphs.length > 0 ? paragraphs : [item.text],
      noticePopupTagText: String(item.tagText || '通知'),
      noticePopupTagClass: String(item.tagClass || ''),
      noticePopupShortDate: String(item.shortDate || '')
    })
  },

  onCloseNoticePopup() {
    if (!this.data.noticePopupVisible) return
    this.setData({ noticePopupVisible: false })
  },

  onPopupContainerTap() {},

  onPopupMaskTouchMove() {},

  /** 搜索：进入独立搜索页（不切换商城 Tab） */
  onSearchTap() {
    wx.navigateTo({ url: '/pages/search/search' })
  },

  onMessageTap() {
    wx.switchTab({ url: '/pages/message/index/index' })
  },

  /** 首页品类入口：同步商城列表的分类筛选 */
  onCategoryEntryTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const keyword = String(e.currentTarget.dataset.keyword || '')
    if (!id) return
    wx.setStorageSync(PENDING_HOME_CATEGORY_KEY, { id, keyword })
    wx.switchTab({ url: '/pages/product/list/list' })
  },

  onCategoryAllTap() {
    wx.setStorageSync(PENDING_HOME_CATEGORY_KEY, { id: 'all', keyword: '' })
    wx.switchTab({ url: '/pages/product/list/list' })
  },

  onShopMoreTap() {
    wx.navigateTo({ url: '/pages/shop/hall/hall' })
  },

  onHomeShopTap(e) {
    const merchantId = String(e.currentTarget.dataset.merchantId || '')
    const name = String(e.currentTarget.dataset.name || '店铺')
    if (!merchantId) return
    wx.navigateTo({
      url: `/pages/shop/detail/detail?merchantId=${encodeURIComponent(merchantId)}&merchantName=${encodeURIComponent(name)}`
    })
  },

  onBannerChange(e) {
    this.setData({ currentBannerIndex: Number(e.detail.current || 0) })
  },

  onBannerTap(e) {
    const index = Number(e.currentTarget.dataset.index || 0)
    const banner = (this.data.bannerList || [])[index] || null
    if (!banner) return
    const targetType = String(banner.targetType || 'none').toLowerCase()
    const targetValue = String(banner.targetValue || banner.targetId || '').trim()
    const targetPath = String(banner.targetPath || '').trim()

    if (targetType === 'none' || targetType === '') {
      return
    }
    if (targetType === 'product' && targetValue) {
      wx.navigateTo({ url: `/pages/product/detail/detail?id=${encodeURIComponent(targetValue)}` })
      return
    }
    if (targetType === 'service' && targetValue) {
      wx.navigateTo({ url: `/pages/service/detail/detail?id=${encodeURIComponent(targetValue)}` })
      return
    }
    if (targetType === 'shop' && targetValue) {
      wx.navigateTo({
        url: `/pages/shop/detail/detail?merchantId=${encodeURIComponent(targetValue)}&merchantName=${encodeURIComponent(banner.title || '店铺')}`
      })
      return
    }
    if (targetType === 'path' || targetType === 'page') {
      const p = targetValue || targetPath
      if (!p || p.indexOf('/pages/') !== 0) return
      const pathOnly = p.split('?')[0]
      const tabPaths = [
        '/pages/index/index',
        '/pages/product/list/list',
        '/pages/message/index/index',
        '/pages/profile/index/index'
      ]
      if (tabPaths.indexOf(pathOnly) >= 0) {
        wx.switchTab({ url: pathOnly })
        return
      }
      wx.navigateTo({ url: p })
      return
    }
    // 兼容：仅填 targetPath（旧数据）
    if (targetPath && targetPath.indexOf('/pages/') === 0) {
      if (targetPath.indexOf('/pages/product/list/list') === 0) {
        wx.switchTab({ url: '/pages/product/list/list' })
        return
      }
      wx.navigateTo({ url: targetPath })
    }
  },

  // 商品卡片跳转
  goProductDetail(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    wx.navigateTo({
      url: `/pages/product/detail/detail?id=${id}`
    })
  },

  goServiceDetail(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    wx.navigateTo({
      url: `/pages/service/detail/detail?id=${id}`
    })
  }
})
