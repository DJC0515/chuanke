const cloud = require('wx-server-sdk')
const { canOpenidManageMerchant } = require('./merchantAccess')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

/**
 * 校验当前用户是否可为该商户发布商品（店主 / user_shop_relations / 兼容演示 users.role=merchant）
 */
async function assertMerchantCanWrite(openid, merchantId) {
  const mid = String(merchantId || '').trim()
  if (!mid) return { ok: false, response: fail(422, 'merchantId 不能为空') }
  const mDoc = await db.collection('merchants').doc(mid).get().catch(() => null)
  const m = mDoc && mDoc.data
  if (!m) return { ok: false, response: fail(404, '商户不存在') }
  const ok = await canOpenidManageMerchant(db, openid, mid)
  if (!ok) return { ok: false, response: fail(403, '无权发布，需商户账号或已绑定店铺') }
  return { ok: true }
}

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

const LIST_PERF_SLOW_MS = Math.max(200, Number(process.env.LIST_PERF_SLOW_MS || 600))

function maskId(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (s.length <= 8) return s
  return `${s.slice(0, 4)}****${s.slice(-4)}`
}

function buildTraceMeta(event, wxContext, merchantId) {
  const requestId = String(
    event?.requestId ||
    event?._requestId ||
    event?.reqId ||
    event?.requestID ||
    ''
  ).trim()
  const traceId = requestId || `pf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  return {
    traceId,
    requestId: requestId || '',
    openidMasked: maskId(wxContext?.OPENID || ''),
    merchantId: String(merchantId || '').trim()
  }
}

function logListPerf(scene, startMs, traceMeta = {}, extra = {}) {
  const costMs = Math.max(0, Date.now() - Number(startMs || Date.now()))
  const payload = { scene, costMs, ...traceMeta, ...extra }
  if (costMs >= LIST_PERF_SLOW_MS) {
    console.warn('[perf][slow-list]', payload)
  } else {
    console.info('[perf][list]', payload)
  }
}

function isApprovedMerchantStatus(status) {
  return String(status || '').trim().toLowerCase() === 'approved'
}

/** 商城 categoryId 筛选：与小程序实物品类 id 对齐，并兼容历史 cat_xxx */
const CATEGORY_ID_EQUIVALENTS = {
  cultural: ['cultural', 'cat_001', 'cat_culture', 'cat_cultural'],
  daily: ['daily', 'cat_002', 'cat_life'],
  food: ['food', 'cat_003'],
  tech: ['tech', 'cat_004', 'cat_digital'],
  study: ['study', 'cat_006', 'cat_study'],
  second: ['second'],
  sports: ['sports', 'cat_007'],
  fashion: ['fashion'],
  booking: ['booking', 'cat_005', 'cat_booking']
}

function categoryIdWhere(categoryId) {
  const cid = String(categoryId || '').trim()
  if (!cid) return null
  const list = CATEGORY_ID_EQUIVALENTS[cid]
  if (list && list.length) return _.in(list)
  return cid
}

/** 是否为云存储 fileID（小程序 image 对 cloud:// 在部分场景不稳定，统一换临时 HTTPS） */
function isCloudFileId(s) {
  return String(s || '').trim().startsWith('cloud://')
}

/**
 * 批量将 cloud:// 转为 HTTPS 临时链接，返回 fileID -> tempFileURL 映射
 */
async function resolveCloudFileIdsToHttpsMap(fileIds) {
  const ids = [...new Set((fileIds || []).map((x) => String(x || '').trim()).filter(isCloudFileId))]
  if (ids.length === 0) return {}
  const map = {}
  const batchSize = 50
  try {
    for (let i = 0; i < ids.length; i += batchSize) {
      const chunk = ids.slice(i, i + batchSize)
      const res = await cloud.getTempFileURL({ fileList: chunk })
      const fileList = (res && res.fileList) || []
      fileList.forEach((f) => {
        if (f && f.fileID && f.tempFileURL) map[f.fileID] = f.tempFileURL
      })
    }
  } catch (e) {
    console.error('resolveCloudFileIdsToHttpsMap', e)
  }
  return map
}

function mapUrlWithHttps(original, idToHttps) {
  const u = String(original || '').trim()
  if (!u || !isCloudFileId(u)) return u
  return idToHttps[u] || u
}

function parseTimeMs(v) {
  if (!v) return 0
  try {
    const d = v instanceof Date ? v : new Date(v)
    const ms = d.getTime()
    return Number.isFinite(ms) ? ms : 0
  } catch (e) {
    return 0
  }
}

/** 将库内 <p>…</p> 描述还原为编辑框纯文本 */
function stripHtmlDescriptionToPlain(stored) {
  const s = String(stored || '').trim()
  const m = s.match(/^<p>([\s\S]*)<\/p>$/i)
  return m ? m[1] : s.replace(/<[^>]+>/g, '')
}

/** 规格模板：规范化规格值列表 */
function normalizeTemplateValues(values) {
  const arr = Array.isArray(values) ? values : []
  const out = []
  const seen = new Set()
  for (const raw of arr) {
    const v =
      raw && typeof raw === 'object' && raw.value != null
        ? String(raw.value).trim()
        : String(raw != null ? raw : '').trim()
    if (!v || seen.has(v)) continue
    seen.add(v)
    out.push({ value: v })
    if (out.length >= 24) break
  }
  return out
}

/** 按规格维度顺序整理 specs 数组 */
function normalizeSpecsRow(row, specOrder) {
  const order = Array.isArray(specOrder) ? specOrder.map((x) => String(x || '').trim()).filter(Boolean) : []
  if (order.length === 0) return null
  const specsIn = Array.isArray(row && row.specs) ? row.specs : []
  const map = {}
  specsIn.forEach((s) => {
    const n = String(s && s.specName != null ? s.specName : '').trim()
    const v = String(s && s.specValue != null ? s.specValue : '').trim()
    if (n) map[n] = v
  })
  const specs = order.map((name) => ({ specName: name, specValue: String(map[name] || '').trim() }))
  if (specs.some((x) => !x.specValue)) return null
  return specs
}

function skuComboKey(specs) {
  return (specs || []).map((s) => `${String(s.specName)}=${String(s.specValue)}`).join('||')
}

/**
 * 校验并规范化商户提交的 SKU 矩阵；默认单价用主价 priceFen
 * @returns {{ ok: boolean, rows?: any[], skuSpecOrder?: string[], aggStock?: number, minPrice?: number, message?: string }}
 */
function buildNormalizedSkuMatrix(skuInput, skuSpecOrderIn, defaultPriceFen) {
  const def = Math.max(0, Math.floor(Number(defaultPriceFen || 0)))
  let specOrder = Array.isArray(skuSpecOrderIn)
    ? skuSpecOrderIn.map((x) => String(x || '').trim()).filter(Boolean)
    : []
  const rowsIn = Array.isArray(skuInput) ? skuInput : []
  if (rowsIn.length === 0) return { ok: false, message: '多规格模式下请至少填写一组 SKU' }
  if (specOrder.length === 0) {
    const firstSpecs = Array.isArray(rowsIn[0] && rowsIn[0].specs) ? rowsIn[0].specs : []
    specOrder = firstSpecs.map((s) => String(s && s.specName != null ? s.specName : '').trim()).filter(Boolean)
  }
  if (specOrder.length === 0 || specOrder.length > 3) {
    return { ok: false, message: '规格维度数量需在 1～3 个' }
  }
  const seen = new Set()
  const rows = []
  for (let i = 0; i < rowsIn.length; i++) {
    const specs = normalizeSpecsRow(rowsIn[i], specOrder)
    if (!specs) return { ok: false, message: `第 ${i + 1} 条 SKU 规格不完整` }
    const key = skuComboKey(specs)
    if (seen.has(key)) return { ok: false, message: '存在重复的规格组合' }
    seen.add(key)
    const priceFen = Math.max(0, Math.floor(Number(rowsIn[i].priceFen != null ? rowsIn[i].priceFen : def)))
    const stock = Math.max(0, Math.floor(Number(rowsIn[i].stock != null ? rowsIn[i].stock : 0)))
    if (!priceFen) return { ok: false, message: `第 ${i + 1} 条 SKU 价格无效` }
    rows.push({
      specs,
      price: priceFen,
      stock,
      code: String(rowsIn[i].code != null ? rowsIn[i].code : '').trim()
    })
  }
  const aggStock = rows.reduce((s, r) => s + r.stock, 0)
  const minPrice = Math.min(...rows.map((r) => r.price))
  return { ok: true, rows, skuSpecOrder: specOrder, aggStock, minPrice }
}

/** 删除某商品下全部 SKU 行（商户更新前清理） */
async function removeSkusByProductId(productId) {
  const pid = String(productId || '').trim()
  if (!pid) return
  const batch = 20
  let hasMore = true
  while (hasMore) {
    const res = await db
      .collection('product_skus')
      .where({ productId: pid })
      .limit(batch)
      .field({ _id: true })
      .get()
    const list = res.data || []
    if (list.length === 0) {
      hasMore = false
      break
    }
    await Promise.all(list.map((doc) => db.collection('product_skus').doc(doc._id).remove().catch(() => null)))
    if (list.length < batch) hasMore = false
  }
}

/** 写入 SKU 行 */
async function insertProductSkus(productId, merchantId, rows, now) {
  const pid = String(productId || '').trim()
  const mid = String(merchantId || '').trim()
  for (const row of rows) {
    await db.collection('product_skus').add({
      data: {
        productId: pid,
        merchantId: mid,
        specs: row.specs,
        price: row.price,
        stock: row.stock,
        code: row.code || '',
        createTime: now,
        updateTime: now
      }
    })
  }
}

/** 合并列表排序：按 createTime 降序，时间相同则按 _id 降序 */
function compareMergedRowsDesc(a, b) {
  const ta = parseTimeMs(a.createTime)
  const tb = parseTimeMs(b.createTime)
  if (ta !== tb) return tb - ta
  return String(b._id || '').localeCompare(String(a._id || ''))
}

function mapMergedProductRow(p) {
  return {
    bizType: 'product',
    _id: p._id,
    name: p.name || '',
    image: (p.images && p.images[0]) || '',
    price: Number(p.price || 0),
    stock: Number(p.stock || 0),
    status: p.status || 'off',
    createTime: p.createTime
  }
}

function mapMergedServiceRow(s) {
  return {
    bizType: 'service',
    _id: s._id,
    name: s.name || '',
    image: s.coverImage || '',
    price: Number(s.price || 0),
    priceUnit: s.priceUnit || '次',
    stock: null,
    status: s.status || 'off',
    createTime: s.createTime
  }
}

async function loadApprovedMerchantMapByIds(merchantIds) {
  const ids = [...new Set((merchantIds || []).map((x) => String(x || '').trim()).filter(Boolean))]
  if (!ids.length) return {}
  const merchantRes = await db.collection('merchants').where({
    _id: _.in(ids)
  }).field({
    _id: true,
    name: true,
    logo: true,
    isCertified: true,
    status: true
  }).get().catch(() => ({ data: [] }))
  return (merchantRes.data || []).reduce((acc, cur) => {
    acc[cur._id] = cur
    return acc
  }, {})
}

/**
 * 商户端「全部/出售中/已下架」合并分页：两路按 createTime 降序归并，避免一次性 limit(500) 拉全量
 * 需集合索引：products / services 上 merchantId + status + createTime（或等价复合索引）
 */
async function getMerchantMergedPaged(db, _, prodWhere, svcWhere, page, pageSize) {
  const batchSize = Math.max(40, Math.min(120, pageSize * 3))
  const skip = (page - 1) * pageSize
  const productFields = {
    _id: true,
    name: true,
    images: true,
    price: true,
    stock: true,
    status: true,
    createTime: true,
    merchantId: true
  }
  const serviceFields = {
    _id: true,
    name: true,
    coverImage: true,
    price: true,
    priceUnit: true,
    status: true,
    createTime: true,
    merchantId: true
  }

  const [prodCountRes, svcCountRes] = await Promise.all([
    db.collection('products').where(prodWhere).count(),
    db.collection('services').where(svcWhere).count()
  ])
  const total = (prodCountRes.total || 0) + (svcCountRes.total || 0)

  let pSkipOff = 0
  let sSkipOff = 0
  let pBuf = []
  let sBuf = []
  let pIdx = 0
  let sIdx = 0
  let pExhausted = false
  let sExhausted = false

  async function refillP() {
    if (pExhausted) return
    if (pIdx < pBuf.length) return
    const r = await db
      .collection('products')
      .where(prodWhere)
      .orderBy('createTime', 'desc')
      .skip(pSkipOff)
      .limit(batchSize)
      .field(productFields)
      .get()
    pBuf = r.data || []
    pIdx = 0
    pSkipOff += pBuf.length
    if (pBuf.length < batchSize) pExhausted = true
  }

  async function refillS() {
    if (sExhausted) return
    if (sIdx < sBuf.length) return
    const r = await db
      .collection('services')
      .where(svcWhere)
      .orderBy('createTime', 'desc')
      .skip(sSkipOff)
      .limit(batchSize)
      .field(serviceFields)
      .get()
    sBuf = r.data || []
    sIdx = 0
    sSkipOff += sBuf.length
    if (sBuf.length < batchSize) sExhausted = true
  }

  const list = []
  let rank = 0

  while (list.length < pageSize) {
    await refillP()
    await refillS()
    const pHead = pIdx < pBuf.length ? pBuf[pIdx] : null
    const sHead = sIdx < sBuf.length ? sBuf[sIdx] : null
    if (!pHead && !sHead) {
      if (pExhausted && sExhausted) break
      continue
    }
    let takeP
    if (!pHead) takeP = false
    else if (!sHead) takeP = true
    else takeP = compareMergedRowsDesc(pHead, sHead) <= 0

    const doc = takeP ? pBuf[pIdx++] : sBuf[sIdx++]
    rank += 1
    if (rank > skip) {
      list.push(takeP ? mapMergedProductRow(doc) : mapMergedServiceRow(doc))
      if (list.length >= pageSize) break
    }
  }

  return {
    list,
    total,
    hasMore: skip + list.length < total
  }
}

/** 无复合索引等导致 orderBy 失败时的兜底：原 limit(500) 内存合并（仅作降级） */
async function getMerchantMergedLegacy(db, _, prodWhere, svcWhere, keyword, page, pageSize) {
  const prodRes = await db.collection('products').where(prodWhere).limit(500).get().catch(() => null)
  const svcRes = await db.collection('services').where(svcWhere).limit(500).get().catch(() => null)
  let prodList = prodRes && prodRes.data ? prodRes.data : []
  let svcList = svcRes && svcRes.data ? svcRes.data : []

  if (keyword) {
    try {
      const re = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
      prodList = prodList.filter((p) => re.test(String(p.name || '')))
      svcList = svcList.filter((s) => re.test(String(s.name || '')))
    } catch (e) {
      prodList = []
      svcList = []
    }
  }

  const merged = []
  prodList.forEach((p) => merged.push(mapMergedProductRow(p)))
  svcList.forEach((s) => merged.push(mapMergedServiceRow(s)))
  merged.sort((a, b) => parseTimeMs(b.createTime) - parseTimeMs(a.createTime))
  const total = merged.length
  const skip = (page - 1) * pageSize
  const list = merged.slice(skip, skip + pageSize)
  return {
    list,
    total,
    hasMore: skip + list.length < total
  }
}

exports.main = async (event) => {
  const { action } = event || {}
  if (action === 'getList') {
    const perfStartMs = Date.now()
    const wxContext = cloud.getWXContext()
    const page = Math.max(1, Number(event.page || 1))
    const pageSize = Math.max(1, Math.min(20, Number(event.pageSize || 10)))
    const keyword = String(event.keyword || '').trim()
    const categoryId = String(event.categoryId || '').trim()
    const merchantId = String(event.merchantId || '').trim()
    const traceMeta = buildTraceMeta(event, wxContext, merchantId)
    let fixedMerchantProfile = null
    if (merchantId) {
      const merchantDoc = await db.collection('merchants').doc(merchantId).get().catch(() => null)
      const merchant = merchantDoc && merchantDoc.data
      if (!merchant || !isApprovedMerchantStatus(merchant.status)) {
        return success({ list: [], total: 0, page, pageSize, hasMore: false })
      }
      fixedMerchantProfile = {
        _id: merchant._id || merchantId,
        name: merchant.name || '未知店铺',
        logo: merchant.logo || '',
        isCertified: !!merchant.isCertified,
        status: merchant.status || ''
      }
    }

    const sort = String(event.sort || '').trim()

    const where = { status: 'on' }
    const categoryClause = categoryIdWhere(categoryId)
    if (categoryClause != null) where.categoryId = categoryClause
    if (merchantId) where.merchantId = merchantId
    if (keyword) {
      where.name = db.RegExp({
        regexp: keyword,
        options: 'i'
      })
    }

    let orderField = 'createTime'
    let orderDirection = 'desc'
    if (sort === 'sales') {
      orderField = 'salesCount'
      orderDirection = 'desc'
    } else if (sort === 'price_asc') {
      orderField = 'price'
      orderDirection = 'asc'
    } else if (sort === 'price_desc') {
      orderField = 'price'
      orderDirection = 'desc'
    } else if (sort === 'rating') {
      orderField = 'rating'
      orderDirection = 'desc'
    }

    const skip = (page - 1) * pageSize
    let list = []
    let total = 0
    let hasMore = false

    if (fixedMerchantProfile) {
      const query = db.collection('products').where(where)
      const countRes = await query.count()
      total = countRes.total || 0
      const listRes = await query
        .orderBy(orderField, orderDirection)
        .skip(skip)
        .limit(pageSize)
        .field({
          _id: true,
          name: true,
          subtitle: true,
          images: true,
          price: true,
          originalPrice: true,
          stock: true,
          salesCount: true,
          rating: true,
          reviewCount: true,
          merchantId: true,
          pickupPoint: true
        })
        .get()
      const rawList = listRes.data || []
      list = rawList.map((item) => {
        const merchant = fixedMerchantProfile
        return {
          _id: item._id,
          name: item.name || '',
          subtitle: item.subtitle || '',
          image: (item.images && item.images[0]) || '',
          price: Number(item.price || 0),
          originalPrice: Number(item.originalPrice || 0),
          salesCount: Number(item.salesCount || 0),
          rating: Number(item.rating || 0),
          reviewCount: Number(item.reviewCount || 0),
          pickupPoint: item.pickupPoint || '',
          stock: Number(item.stock || 0),
          merchantName: merchant.name || '未知店铺',
          isCertified: !!merchant.isCertified
        }
      })
      hasMore = skip + list.length < total
    } else {
      const query = db.collection('products').where(where)
      const countRes = await query.count()
      total = countRes.total || 0
      // 降低超量抓取：从 3 倍降到 ~1.5 倍，减少无效 DB 读取
      const overFetch = Math.max(pageSize + 8, Math.ceil(pageSize * 1.5))
      let rawSkip = skip
      let rawHasMore = true
      let attempts = 0
      const merged = []
      while (merged.length < pageSize && rawHasMore && attempts < 3) {
        attempts += 1
        const listRes = await query
          .orderBy(orderField, orderDirection)
          .skip(rawSkip)
          .limit(overFetch)
          .field({
            _id: true,
            name: true,
            subtitle: true,
            images: true,
            price: true,
            originalPrice: true,
            stock: true,
            salesCount: true,
            rating: true,
            reviewCount: true,
            merchantId: true,
            pickupPoint: true
          })
          .get()
        const rawList = listRes.data || []
        rawSkip += rawList.length
        rawHasMore = rawList.length === overFetch
        if (!rawList.length) break
        const merchantMap = await loadApprovedMerchantMapByIds(rawList.map((item) => item.merchantId))
        rawList.forEach((item) => {
          const m = merchantMap[item.merchantId] || null
          if (!m || !isApprovedMerchantStatus(m.status)) return
          merged.push({
            _id: item._id,
            name: item.name || '',
            subtitle: item.subtitle || '',
            image: (item.images && item.images[0]) || '',
            price: Number(item.price || 0),
            originalPrice: Number(item.originalPrice || 0),
            salesCount: Number(item.salesCount || 0),
            rating: Number(item.rating || 0),
            reviewCount: Number(item.reviewCount || 0),
            pickupPoint: item.pickupPoint || '',
            stock: Number(item.stock || 0),
            merchantName: m.name || '未知店铺',
            isCertified: !!m.isCertified
          })
        })
      }
      list = merged.slice(0, pageSize)
      hasMore = merged.length > pageSize ? true : rawHasMore
    }

    const coverIds = list.map((row) => row.image).filter(Boolean)
    const coverMap = await resolveCloudFileIdsToHttpsMap(coverIds)
    list = list.map((row) => ({
      ...row,
      image: mapUrlWithHttps(row.image, coverMap)
    }))

    logListPerf('product.getList', perfStartMs, traceMeta, {
      page,
      pageSize,
      merchantScoped: !!merchantId,
      keyword: keyword ? 'Y' : 'N',
      sort: orderField,
      total,
      rows: list.length,
      hasMore
    })

    return success({
      list,
      total,
      page,
      pageSize,
      hasMore
    })
  }

  if (action === 'getDetail') {
    const productId = String(event.productId || '')
    if (!productId) return fail(422, 'productId 不能为空')

    const detailRes = await db.collection('products').doc(productId).get().catch(() => null)
    const detail = detailRes && detailRes.data ? detailRes.data : null
    if (!detail) return fail(404, '商品不存在')
    if (detail.status !== 'on') return fail(2001, '商品已下架')

    let merchant = {}
    if (detail.merchantId) {
      const merchantRes = await db.collection('merchants').doc(detail.merchantId).get().catch(() => null)
      merchant = merchantRes && merchantRes.data ? merchantRes.data : {}
    }
    if (!merchant || !isApprovedMerchantStatus(merchant.status)) return fail(404, '店铺已停用')

    const rawImages = Array.isArray(detail.images) ? detail.images : []
    const detailUrlMap = await resolveCloudFileIdsToHttpsMap([...rawImages, merchant.logo])
    const imagesResolved = rawImages.map((u) => mapUrlWithHttps(u, detailUrlMap))
    const merchantLogoResolved = mapUrlWithHttps(merchant.logo || '', detailUrlMap)

    const skuMode = String(detail.skuMode || 'none') === 'matrix' ? 'matrix' : 'none'
    let skuList = []
    if (skuMode === 'matrix') {
      const skuRes = await db
        .collection('product_skus')
        .where({ productId })
        .field({
          _id: true,
          specs: true,
          price: true,
          stock: true,
          code: true
        })
        .get()
        .catch(() => ({ data: [] }))
      skuList = (skuRes.data || []).map((s) => ({
        _id: s._id,
        specs: Array.isArray(s.specs) ? s.specs : [],
        price: Number(s.price || 0),
        stock: Number(s.stock || 0),
        code: s.code || ''
      }))
    }

    return success({
      _id: detail._id,
      merchantId: detail.merchantId || '',
      categoryId: detail.categoryId || '',
      name: detail.name || '',
      subtitle: detail.subtitle || '',
      images: imagesResolved,
      price: Number(detail.price || 0),
      originalPrice: Number(detail.originalPrice || 0),
      stock: Number(detail.stock || 0),
      description: detail.description || '',
      status: detail.status || '',
      pickupPoint: detail.pickupPoint || '',
      salesCount: Number(detail.salesCount || 0),
      rating: Number(detail.rating || 0),
      reviewCount: Number(detail.reviewCount || 0),
      createTime: detail.createTime || null,
      skuMode,
      skuSpecOrder: Array.isArray(detail.skuSpecOrder) ? detail.skuSpecOrder : [],
      skus: skuList,
      merchant: {
        _id: merchant._id || '',
        name: merchant.name || '未知店铺',
        logo: merchantLogoResolved,
        isCertified: !!merchant.isCertified
      }
    })
  }

  /** 店铺规格模板列表（多店铺各自维护） */
  if (action === 'listSpecTemplates') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response
    const res = await db
      .collection('shop_spec_templates')
      .where({ merchantId })
      .get()
      .catch(() => ({ data: [] }))
    const list = (res.data || [])
      .map((d) => ({
        _id: d._id,
        name: d.name || '',
        values: Array.isArray(d.values) ? d.values : [],
        sort: Number(d.sort || 0)
      }))
      .sort((a, b) => a.sort - b.sort || String(a._id).localeCompare(String(b._id)))
    return success({ list })
  }

  /** 新增或更新规格模板 */
  if (action === 'saveSpecTemplate') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response
    const templateId = String(event.templateId || '').trim()
    const name = String(event.name || '').trim()
    const values = normalizeTemplateValues(event.values)
    if (!name || name.length > 20) return fail(422, '规格名称需在 1～20 字')
    if (values.length === 0) return fail(422, '请至少填写一个规格值')
    const now = db.serverDate()
    if (templateId) {
      const old = await db.collection('shop_spec_templates').doc(templateId).get().catch(() => null)
      const doc = old && old.data
      if (!doc || String(doc.merchantId || '') !== merchantId) return fail(403, '无权操作该模板')
      await db.collection('shop_spec_templates').doc(templateId).update({
        data: { name, values, updateTime: now }
      })
      return success({ _id: templateId })
    }
    const addRes = await db.collection('shop_spec_templates').add({
      data: {
        merchantId,
        name,
        values,
        sort: 0,
        createTime: now,
        updateTime: now
      }
    })
    return success({ _id: addRes._id })
  }

  /** 删除规格模板 */
  if (action === 'removeSpecTemplate') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const templateId = String(event.templateId || '').trim()
    if (!merchantId || !templateId) return fail(422, 'merchantId 与 templateId 不能为空')
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response
    const old = await db.collection('shop_spec_templates').doc(templateId).get().catch(() => null)
    const doc = old && old.data
    if (!doc || String(doc.merchantId || '') !== merchantId) return fail(403, '无权操作该模板')
    await db.collection('shop_spec_templates').doc(templateId).remove()
    return success({ removed: true })
  }

  /**
   * 商户端商品管理：合并「实物商品」与「服务预约」，支持 Tab 与分页
   * statusTab: all | on | off | bookable（仅服务可预约）
   */
  if (action === 'getMerchantMerged') {
    const merchantId = String(event.merchantId || '').trim()
    const statusTab = String(event.statusTab || 'all')
    const keyword = String(event.keyword || '').trim()
    const page = Math.max(1, Number(event.page || 1))
    const pageSize = Math.max(1, Math.min(50, Number(event.pageSize || 20)))
    if (!merchantId) return fail(422, 'merchantId 不能为空')

    if (statusTab === 'bookable') {
      const where = { merchantId, status: 'on' }
      if (keyword) {
        where.name = db.RegExp({ regexp: keyword, options: 'i' })
      }
      const countRes = await db.collection('services').where(where).count()
      const total = countRes.total || 0
      const skip = (page - 1) * pageSize
      const listRes = await db.collection('services')
        .where(where)
        .orderBy('createTime', 'desc')
        .skip(skip)
        .limit(pageSize)
        .field({
          _id: true,
          name: true,
          coverImage: true,
          price: true,
          priceUnit: true,
          status: true,
          createTime: true,
          merchantId: true
        })
        .get()
      const list = (listRes.data || []).map((item) => ({
        bizType: 'service',
        _id: item._id,
        name: item.name || '',
        image: item.coverImage || '',
        price: Number(item.price || 0),
        priceUnit: item.priceUnit || '次',
        stock: null,
        status: item.status || 'on',
        createTime: item.createTime
      }))
      return success({
        list,
        total,
        page,
        pageSize,
        hasMore: skip + list.length < total
      })
    }

    const prodWhere = { merchantId }
    const svcWhere = { merchantId }
    if (statusTab === 'all') {
      prodWhere.status = _.in(['on', 'off'])
      svcWhere.status = _.in(['on', 'off'])
    } else if (statusTab === 'on') {
      prodWhere.status = 'on'
      svcWhere.status = 'on'
    } else if (statusTab === 'off') {
      prodWhere.status = 'off'
      svcWhere.status = 'off'
    } else {
      return fail(422, 'statusTab 无效')
    }

    const kw = String(keyword || '').trim()
    if (kw) {
      prodWhere.name = db.RegExp({ regexp: kw, options: 'i' })
      svcWhere.name = db.RegExp({ regexp: kw, options: 'i' })
    }

    try {
      const out = await getMerchantMergedPaged(db, _, prodWhere, svcWhere, page, pageSize)
      return success({
        list: out.list,
        total: out.total,
        page,
        pageSize,
        hasMore: out.hasMore
      })
    } catch (e) {
      console.warn('[product] getMerchantMerged 归并分页失败，使用内存兜底', e && e.message)
      const prodB = { ...prodWhere }
      const svcB = { ...svcWhere }
      if (kw) {
        delete prodB.name
        delete svcB.name
      }
      const out = await getMerchantMergedLegacy(db, _, prodB, svcB, kw, page, pageSize)
      return success({
        list: out.list,
        total: out.total,
        page,
        pageSize,
        hasMore: out.hasMore
      })
    }
  }

  /** 商户发布新商品（写入 products，默认上架） */
  if (action === 'merchantCreate') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response

    const name = String(event.name || '').trim()
    const subtitle = String(event.subtitle || '').trim()
    const pickupPoint = String(event.pickupPoint || '').trim()
    const description = String(event.description || '').trim()
    const categoryId = String(event.categoryId || 'cultural').trim()
    let stock = Math.max(0, Math.floor(Number(event.stock || 0)))
    const priceFen = Math.max(0, Math.floor(Number(event.priceFen || 0)))
    const images = Array.isArray(event.images)
      ? event.images.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 9)
      : []
    const skuMode = String(event.skuMode || 'none') === 'matrix' ? 'matrix' : 'none'
    const skuSpecOrderIn = Array.isArray(event.skuSpecOrder) ? event.skuSpecOrder : []
    const skuInput = Array.isArray(event.skus) ? event.skus : []
    const skuTemplateIds = Array.isArray(event.skuTemplateIds)
      ? event.skuTemplateIds.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 5)
      : []

    if (!name || name.length < 2) return fail(422, '商品名称至少2个字')
    if (!priceFen) return fail(422, '请填写有效价格')
    if (images.length === 0) return fail(422, '请上传至少一张商品图')

    let matrixRows = null
    let finalSkuOrder = []
    if (skuMode === 'matrix') {
      const built = buildNormalizedSkuMatrix(skuInput, skuSpecOrderIn, priceFen)
      if (!built.ok) return fail(422, built.message || 'SKU 数据无效')
      matrixRows = built.rows
      finalSkuOrder = built.skuSpecOrder || []
      stock = built.aggStock != null ? built.aggStock : stock
    }

    const safeDesc = description.replace(/</g, '＜').replace(/>/g, '＞')
    const now = db.serverDate()
    const doc = {
      merchantId,
      categoryId,
      name,
      subtitle: subtitle || name,
      images,
      price: skuMode === 'matrix' && matrixRows ? Math.min(...matrixRows.map((r) => r.price)) : priceFen,
      originalPrice: skuMode === 'matrix' && matrixRows ? Math.min(...matrixRows.map((r) => r.price)) : priceFen,
      stock,
      skuMode,
      skuSpecOrder: skuMode === 'matrix' ? finalSkuOrder : [],
      skuTemplateIds: skuMode === 'matrix' ? skuTemplateIds : [],
      description: safeDesc ? `<p>${safeDesc}</p>` : `<p>${name}</p>`,
      status: 'on',
      rejectReason: '',
      pickupPoint: pickupPoint || '到店自提',
      salesCount: 0,
      rating: 5,
      reviewCount: 0,
      createTime: now,
      updateTime: now
    }
    const addRes = await db.collection('products').add({ data: doc })
    const newId = addRes._id
    if (skuMode === 'matrix' && matrixRows && matrixRows.length) {
      await insertProductSkus(newId, merchantId, matrixRows, now)
    }
    return success({ _id: newId })
  }

  /** 商户上下架商品（需校验归属商户） */
  if (action === 'merchantSetStatus') {
    const merchantId = String(event.merchantId || '').trim()
    const productId = String(event.productId || '').trim()
    const nextStatus = String(event.nextStatus || '')
    if (!merchantId || !productId) return fail(422, 'merchantId 与 productId 不能为空')
    if (!['on', 'off'].includes(nextStatus)) return fail(422, 'nextStatus 无效')
    const docRes = await db.collection('products').doc(productId).get().catch(() => null)
    const doc = docRes && docRes.data ? docRes.data : null
    if (!doc) return fail(404, '商品不存在')
    if (String(doc.merchantId || '') !== merchantId) return fail(403, '无权操作该商品')
    await db.collection('products').doc(productId).update({
      data: {
        status: nextStatus,
        updateTime: db.serverDate()
      }
    })
    return success({ status: nextStatus })
  }

  /** 商户删除商品（不可逆，需校验归属与写权限） */
  if (action === 'merchantDelete') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const productId = String(event.productId || '').trim()
    if (!merchantId || !productId) return fail(422, 'merchantId 与 productId 不能为空')
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response
    const docRes = await db.collection('products').doc(productId).get().catch(() => null)
    const doc = docRes && docRes.data ? docRes.data : null
    if (!doc) return fail(404, '商品不存在')
    if (String(doc.merchantId || '') !== merchantId) return fail(403, '无权操作该商品')
    await Promise.all([
      db.collection('products').doc(productId).remove().catch(() => null),
      db.collection('product_skus').where({ productId }).remove().catch(() => null)
    ])
    return success({ removed: true })
  }

  /** 商户拉取商品详情（含下架，用于编辑页） */
  if (action === 'merchantGet') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const productId = String(event.productId || '').trim()
    if (!merchantId || !productId) return fail(422, 'merchantId 与 productId 不能为空')
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response
    const docRes = await db.collection('products').doc(productId).get().catch(() => null)
    const doc = docRes && docRes.data ? docRes.data : null
    if (!doc) return fail(404, '商品不存在')
    if (String(doc.merchantId || '') !== merchantId) return fail(403, '无权操作该商品')
    const skuMode = String(doc.skuMode || 'none') === 'matrix' ? 'matrix' : 'none'
    let skus = []
    if (skuMode === 'matrix') {
      const skuRes = await db
        .collection('product_skus')
        .where({ productId })
        .field({
          _id: true,
          specs: true,
          price: true,
          stock: true,
          code: true
        })
        .get()
        .catch(() => ({ data: [] }))
      skus = (skuRes.data || []).map((s) => ({
        _id: s._id,
        specs: Array.isArray(s.specs) ? s.specs : [],
        priceFen: Number(s.price || 0),
        stock: Number(s.stock || 0),
        code: s.code || ''
      }))
    }
    return success({
      _id: doc._id,
      merchantId: doc.merchantId || '',
      categoryId: doc.categoryId || '',
      name: doc.name || '',
      subtitle: doc.subtitle || '',
      images: Array.isArray(doc.images) ? doc.images : [],
      price: Number(doc.price || 0),
      stock: Number(doc.stock || 0),
      pickupPoint: doc.pickupPoint || '',
      descriptionPlain: stripHtmlDescriptionToPlain(doc.description || ''),
      status: doc.status || 'off',
      skuMode,
      skuSpecOrder: Array.isArray(doc.skuSpecOrder) ? doc.skuSpecOrder : [],
      skuTemplateIds: Array.isArray(doc.skuTemplateIds) ? doc.skuTemplateIds : [],
      skus
    })
  }

  /** 商户更新商品信息 */
  if (action === 'merchantUpdate') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const productId = String(event.productId || '').trim()
    if (!merchantId || !productId) return fail(422, 'merchantId 与 productId 不能为空')
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response

    const docRes = await db.collection('products').doc(productId).get().catch(() => null)
    const existing = docRes && docRes.data ? docRes.data : null
    if (!existing) return fail(404, '商品不存在')
    if (String(existing.merchantId || '') !== merchantId) return fail(403, '无权操作该商品')

    const name = String(event.name || '').trim()
    const subtitle = String(event.subtitle || '').trim()
    const pickupPoint = String(event.pickupPoint || '').trim()
    const description = String(event.description || '').trim()
    const categoryId = String(event.categoryId || existing.categoryId || 'cultural').trim()
    let stock = Math.max(0, Math.floor(Number(event.stock != null ? event.stock : existing.stock || 0)))
    const priceFen = Math.max(0, Math.floor(Number(event.priceFen || 0)))
    const images = Array.isArray(event.images)
      ? event.images.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 9)
      : []
    const skuMode = String(event.skuMode || 'none') === 'matrix' ? 'matrix' : 'none'
    const skuSpecOrderIn = Array.isArray(event.skuSpecOrder) ? event.skuSpecOrder : []
    const skuInput = Array.isArray(event.skus) ? event.skus : []
    const skuTemplateIds = Array.isArray(event.skuTemplateIds)
      ? event.skuTemplateIds.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 5)
      : []

    if (!name || name.length < 2) return fail(422, '商品名称至少2个字')
    if (!priceFen) return fail(422, '请填写有效价格')
    if (images.length === 0) return fail(422, '请至少保留一张商品图')

    let matrixRows = null
    let finalSkuOrder = []
    if (skuMode === 'matrix') {
      const built = buildNormalizedSkuMatrix(skuInput, skuSpecOrderIn, priceFen)
      if (!built.ok) return fail(422, built.message || 'SKU 数据无效')
      matrixRows = built.rows
      finalSkuOrder = built.skuSpecOrder || []
      stock = built.aggStock != null ? built.aggStock : stock
    }

    const safeDesc = description.replace(/</g, '＜').replace(/>/g, '＞')
    const now = db.serverDate()
    const updatePayload = {
      name,
      subtitle: subtitle || name,
      images,
      price: skuMode === 'matrix' && matrixRows ? Math.min(...matrixRows.map((r) => r.price)) : priceFen,
      originalPrice: skuMode === 'matrix' && matrixRows ? Math.min(...matrixRows.map((r) => r.price)) : priceFen,
      stock,
      skuMode,
      skuSpecOrder: skuMode === 'matrix' ? finalSkuOrder : [],
      skuTemplateIds: skuMode === 'matrix' ? skuTemplateIds : [],
      description: safeDesc ? `<p>${safeDesc}</p>` : `<p>${name}</p>`,
      pickupPoint: pickupPoint || '到店自提',
      categoryId,
      updateTime: now
    }
    await db.collection('products').doc(productId).update({ data: updatePayload })

    await removeSkusByProductId(productId)
    if (skuMode === 'matrix' && matrixRows && matrixRows.length) {
      await insertProductSkus(productId, merchantId, matrixRows, now)
    }
    return success({ _id: productId })
  }

  return fail(422, '无效的 action')
}
