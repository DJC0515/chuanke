/**
 * 买家-商户即时通讯（云函数侧写入，客户端 messages 集合 watch 需配可读安全规则）
 *
 * 集合：conversations、messages（云开发控制台创建或首次写入自动建）
 * 建议索引：messages(conversationId, createTime)、messages 复合条件（conversationId + createTime 不等式）需同索引；
 *   conversations(buyerOpenid, updateTime)、conversations(merchantOpenid, updateTime)；
 *   conversations(merchantId, updateTime)（listMerchantConversations 排序 + getMerchantUnreadTotal 等值匹配均受益）
 * 客户端读 messages：仅允许 senderOpenid/receiverOpenid 为当前用户（便于 db.watch）
 */
const cloud = require('wx-server-sdk')
// 与 cloud/functions/common/merchantAccess.js 同源，修改后请运行 node scripts/sync-merchant-access.js 再部署本云函数
const { canOpenidManageMerchant } = require('./merchantAccess')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

/** 是否为云存储 fileID */
function isCloudFileId(s) {
  return String(s || '').trim().startsWith('cloud://')
}

async function resolveCloudFileIdsToHttpsMap(fileIds) {
  const ids = [...new Set((fileIds || []).map((x) => String(x || '').trim()).filter(isCloudFileId))]
  if (ids.length === 0) return {}
  const map = {}
  try {
    const res = await cloud.getTempFileURL({ fileList: ids })
    const fileList = (res && res.fileList) || []
    fileList.forEach((f) => {
      if (f && f.fileID && f.tempFileURL) map[f.fileID] = f.tempFileURL
    })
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

/** 买家、店主，或已绑定该店的店员（可查看/发消息/清未读） */
async function assertParticipantOpen(openid, conv) {
  const o = String(openid || '').trim()
  if (!conv || !o) return false
  if (conv.buyerOpenid === o || conv.merchantOpenid === o) return true
  const mid = String(conv.merchantId || '').trim()
  if (!mid) return false
  return canOpenidManageMerchant(db, o, mid)
}

/** 当前身份是否商户侧（店主或店员） */
async function isMerchantSideOpenid(openid, conv) {
  const o = String(openid || '').trim()
  if (!conv || !o) return false
  if (conv.merchantOpenid === o) return true
  const mid = String(conv.merchantId || '').trim()
  if (!mid) return false
  return canOpenidManageMerchant(db, o, mid)
}

function formatConvTimeLabel(t) {
  if (!t || Number.isNaN(t.getTime())) return ''
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const sameDay = (a, b) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  if (sameDay(t, now)) return `${pad(t.getHours())}:${pad(t.getMinutes())}`
  const yest = new Date(now)
  yest.setDate(yest.getDate() - 1)
  if (sameDay(t, yest)) return '昨天'
  return `${t.getMonth() + 1}-${t.getDate()}`
}

async function fetchUsersByOpenids(openids) {
  const uniq = [...new Set((openids || []).map((x) => String(x || '').trim()).filter(Boolean))]
  if (uniq.length === 0) return {}
  const map = {}
  const chunkSize = 20
  for (let i = 0; i < uniq.length; i += chunkSize) {
    const chunk = uniq.slice(i, i + chunkSize)
    const res = await db
      .collection('users')
      .where({ _openid: _.in(chunk) })
      .get()
      .catch(() => null)
    for (const u of (res && res.data) || []) {
      const o = String(u._openid || '')
      if (o) {
        map[o] = {
          nickName: String(u.nickName || ''),
          avatarUrl: String(u.avatarUrl || '')
        }
      }
    }
  }
  return map
}

/**
 * 创建或获取会话：同一买家+店主+商品仅一条会话
 */
async function createOrGetConversation(openid, event) {
  const merchantId = String(event.merchantId || '').trim()
  const productId = String(event.productId || '').trim()
  if (!merchantId) return fail(422, 'merchantId 不能为空')

  const mRes = await db.collection('merchants').doc(merchantId).get().catch(() => null)
  const merchant = mRes && mRes.data
  if (!merchant) return fail(404, '商户不存在')

  const merchantOpenid = String(merchant.ownerOpenid || '').trim()
  if (!merchantOpenid) return fail(422, '商户未绑定店主账号，暂无法私聊')

  const buyerOpenid = String(openid || '').trim()
  if (!buyerOpenid) return fail(401, '未登录')
  if (buyerOpenid === merchantOpenid) return fail(400, '不能与自己聊天')

  const conversationKey = `${buyerOpenid}_${merchantOpenid}_${productId || ''}`

  const existRes = await db
    .collection('conversations')
    .where({ conversationKey })
    .limit(1)
    .get()
    .catch(() => null)
  const exist = existRes && existRes.data && existRes.data[0]
  if (exist && exist._id) {
    return success({
      conversationId: exist._id,
      existed: true,
      shopName: exist.shopName || merchant.name || '',
      shopAvatar: exist.shopAvatar || merchant.logo || ''
    })
  }

  const shopName = String(merchant.name || '').trim() || '店铺'
  let shopAvatar = String(merchant.logo || '').trim()
  let productSnapshot = null
  let productTitle = ''
  let priceFen = 0
  let cover = ''

  if (productId) {
    const pRes = await db.collection('products').doc(productId).get().catch(() => null)
    const p = pRes && pRes.data
    if (p && String(p.merchantId || '') === merchantId) {
      productTitle = String(p.name || '').trim() || '商品'
      priceFen = Number(p.price) || 0
      const imgs = Array.isArray(p.images) ? p.images : []
      cover = String(imgs[0] || '').trim()
      const urlMap = await resolveCloudFileIdsToHttpsMap([cover, shopAvatar])
      cover = mapUrlWithHttps(cover, urlMap)
      shopAvatar = mapUrlWithHttps(shopAvatar, urlMap)
      productSnapshot = {
        productId,
        title: productTitle,
        priceFen,
        cover,
        shopName
      }
    }
  } else {
    const urlMap = await resolveCloudFileIdsToHttpsMap([shopAvatar])
    shopAvatar = mapUrlWithHttps(shopAvatar, urlMap)
  }

  const now = new Date()
  const convDoc = {
    conversationKey,
    participants: [buyerOpenid, merchantOpenid],
    merchantId,
    productId: productId || '',
    buyerOpenid,
    merchantOpenid,
    shopName,
    shopAvatar,
    productSnapshot,
    // 勿写入 lastMessage: null；否则后续 update 嵌套字段时可能报 Cannot create field in element {lastMessage:null}
    unreadBuyer: 0,
    unreadMerchant: 0,
    updateTime: now,
    createTime: now
  }

  const addRes = await db.collection('conversations').add({ data: convDoc })
  const conversationId = addRes._id

  // 首次带商品进线时插入一条商品卡片消息，双方上下文一致
  if (productSnapshot && productId) {
    const msg = {
      conversationId,
      senderOpenid: buyerOpenid,
      receiverOpenid: merchantOpenid,
      type: 'product',
      content: '',
      productInfo: {
        title: productSnapshot.title,
        priceFen: productSnapshot.priceFen,
        cover: productSnapshot.cover,
        shopName: productSnapshot.shopName,
        productId
      },
      createTime: now
    }
    await db.collection('messages').add({ data: msg })
    const preview = `[商品] ${productSnapshot.title}`
    await db
      .collection('conversations')
      .doc(conversationId)
      .update({
        data: {
          lastMessage: _.set({ text: preview, createTime: now, senderOpenid: buyerOpenid }),
          unreadMerchant: _.inc(1),
          updateTime: now
        }
      })
  }

  return success({
    conversationId,
    existed: false,
    shopName,
    shopAvatar
  })
}

/**
 * 顶栏店名 / 店铺头像：优先会话内字段，缺失时用 merchants 补足（兼容旧会话）
 */
async function resolveConversationShopMeta(conv) {
  let shopName = String(conv.shopName || '').trim()
  let shopAvatar = String(conv.shopAvatar || '').trim()
  const merchantId = String(conv.merchantId || '').trim()
  if (shopName && shopAvatar) {
    return { shopName, shopAvatar }
  }
  if (!merchantId) {
    return { shopName: shopName || '店铺', shopAvatar }
  }
  const mRes = await db.collection('merchants').doc(merchantId).get().catch(() => null)
  const m = mRes && mRes.data
  if (m) {
    if (!shopName) shopName = String(m.name || '').trim() || '店铺'
    if (!shopAvatar) shopAvatar = String(m.logo || '').trim()
  } else if (!shopName) {
    shopName = '店铺'
  }
  return { shopName, shopAvatar }
}

async function getConversation(openid, event) {
  const conversationId = String(event.conversationId || '').trim()
  if (!conversationId) return fail(422, 'conversationId 不能为空')
  const cRes = await db.collection('conversations').doc(conversationId).get().catch(() => null)
  const conv = cRes && cRes.data
  if (!conv) return fail(404, '会话不存在')
  if (!(await assertParticipantOpen(openid, conv))) return fail(403, '无权查看该会话')

  const { shopName, shopAvatar } = await resolveConversationShopMeta(conv)

  if (await isMerchantSideOpenid(openid, conv)) {
    const userMap = await fetchUsersByOpenids([conv.buyerOpenid])
    const u = userMap[conv.buyerOpenid] || {}
    const nick = String(u.nickName || '').trim() || '买家'
    const avatar = String(u.avatarUrl || '').trim()
    return success({
      conversationId: conv._id,
      // 顶栏展示店名（与买家侧一致）；avatar 仍为买家头像，供消息气泡左侧使用
      name: shopName,
      shopName,
      peerNick: nick,
      avatar: avatar || 'https://dummyimage.com/120x120/e8ecf1/8899aa&text=买',
      shopAvatar: shopAvatar || '',
      online: false,
      merchantId: conv.merchantId || '',
      productId: conv.productId || '',
      viewerIsMerchant: true
    })
  }

  return success({
    conversationId: conv._id,
    name: shopName,
    shopName,
    avatar: shopAvatar || '',
    online: false,
    merchantId: conv.merchantId || '',
    productId: conv.productId || '',
    viewerIsMerchant: false
  })
}

async function listConversations(openid) {
  const buyerOpenid = String(openid || '').trim()
  if (!buyerOpenid) return fail(401, '未登录')

  // 分别查询买家侧/店主侧会话，内存合并排序，避免 _.or 与 orderBy 复合索引限制
  const [buyRes, merRes] = await Promise.all([
    db
      .collection('conversations')
      .where({ buyerOpenid: buyerOpenid })
      .orderBy('updateTime', 'desc')
      .limit(50)
      .get()
      .catch(() => null),
    db
      .collection('conversations')
      .where({ merchantOpenid: buyerOpenid })
      .orderBy('updateTime', 'desc')
      .limit(50)
      .get()
      .catch(() => null)
  ])
  const byBuyer = (buyRes && buyRes.data) || []
  const byMerchant = (merRes && merRes.data) || []
  const seen = new Set()
  const merged = []
  for (const c of [...byBuyer, ...byMerchant]) {
    const id = String(c._id || '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    merged.push(c)
  }
  merged.sort((a, b) => {
    const ta = new Date(a.updateTime).getTime() || 0
    const tb = new Date(b.updateTime).getTime() || 0
    return tb - ta
  })
  const rows = merged.slice(0, 50)

  const list = rows.map((c) => {
    const lm = c.lastMessage || {}
    const isBuyer = c.buyerOpenid === buyerOpenid
    const unread = isBuyer ? Number(c.unreadBuyer || 0) : Number(c.unreadMerchant || 0)
    const t = lm.createTime ? new Date(lm.createTime) : (c.updateTime ? new Date(c.updateTime) : null)
    let timeText = ''
    if (t && !Number.isNaN(t.getTime())) {
      const now = new Date()
      const sameDay =
        t.getFullYear() === now.getFullYear() &&
        t.getMonth() === now.getMonth() &&
        t.getDate() === now.getDate()
      const hh = String(t.getHours()).padStart(2, '0')
      const mm = String(t.getMinutes()).padStart(2, '0')
      timeText = sameDay ? `${hh}:${mm}` : `${t.getMonth() + 1}-${t.getDate()}`
    }
    const preview = String(lm.text || '').trim() || '暂无消息'
    let relatedText = ''
    if (String(c.productId || '').trim()) {
      relatedText = c.productSnapshot && c.productSnapshot.title ? `关联商品：${c.productSnapshot.title}` : '关联商品'
    }
    return {
      id: c._id,
      _id: c._id,
      name: c.shopName || '店铺',
      avatar: c.shopAvatar || '',
      online: false,
      unread,
      timeText,
      preview,
      relatedText
    }
  })

  return success({ list })
}

/**
 * 商户端：当前店铺下全部买家会话（含店员可见），按最后更新时间倒序
 */
async function listMerchantConversations(openid, event) {
  const merchantId = String(event.merchantId || '').trim()
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该店铺消息')

  const res = await db
    .collection('conversations')
    .where({ merchantId })
    .orderBy('updateTime', 'desc')
    .limit(50)
    .get()
    .catch(() => null)
  const rows = (res && res.data) || []

  let merchantDisplayName = ''
  const mDocRes = await db.collection('merchants').doc(merchantId).get().catch(() => null)
  if (mDocRes && mDocRes.data) {
    merchantDisplayName = String(mDocRes.data.name || '').trim()
  }

  const buyerIds = rows.map((c) => c.buyerOpenid).filter(Boolean)
  const userMap = await fetchUsersByOpenids(buyerIds)

  const list = rows.map((c) => {
    const lm = c.lastMessage || {}
    const buyer = String(c.buyerOpenid || '')
    const u = userMap[buyer] || {}
    const buyerNick = String(u.nickName || '').trim() || '买家'
    const buyerAvatar =
      String(u.avatarUrl || '').trim() || 'https://dummyimage.com/120x120/e8ecf1/8899aa&text=买'
    const preview = String(lm.text || '').trim() || '暂无消息'
    const unread = Number(c.unreadMerchant || 0)
    const timeRaw = lm.createTime ? new Date(lm.createTime) : c.updateTime ? new Date(c.updateTime) : null
    let relatedText = ''
    if (c.productSnapshot && c.productSnapshot.title) {
      relatedText = `咨询：${c.productSnapshot.title}`
    } else if (String(c.productId || '').trim()) {
      relatedText = '咨询商品'
    }
    return {
      id: c._id,
      conversationId: c._id,
      buyerNick,
      buyerAvatar,
      shopName: String(c.shopName || '').trim() || merchantDisplayName,
      preview,
      timeText: formatConvTimeLabel(timeRaw),
      relatedText,
      unread
    }
  })

  return success({ list })
}

/**
 * 将 messages 集合原始文档转为接口列表（统一解析 cloud:// 临时链）
 */
async function buildMessageListFromRawDocs(docs) {
  const arr = Array.isArray(docs) ? docs : []
  const fileIds = []
  arr.forEach((m) => {
    if (m.type === 'image' && isCloudFileId(m.content)) fileIds.push(m.content)
    if (m.productInfo && isCloudFileId(m.productInfo.cover)) fileIds.push(m.productInfo.cover)
  })
  const urlMap = await resolveCloudFileIdsToHttpsMap(fileIds)

  return arr.map((m) => {
    const base = {
      _id: m._id,
      senderOpenid: m.senderOpenid,
      type: m.type,
      createTime: m.createTime
    }
    if (m.type === 'text') {
      return { ...base, content: String(m.content || '') }
    }
    if (m.type === 'image') {
      const u = String(m.content || '').trim()
      return { ...base, content: mapUrlWithHttps(u, urlMap) }
    }
    if (m.type === 'product') {
      const pi = m.productInfo || {}
      const cover = mapUrlWithHttps(String(pi.cover || '').trim(), urlMap)
      return {
        ...base,
        productInfo: {
          title: String(pi.title || ''),
          priceFen: Number(pi.priceFen || 0),
          cover,
          shopName: String(pi.shopName || ''),
          productId: String(pi.productId || '')
        }
      }
    }
    return { ...base, content: String(m.content || '') }
  })
}

/**
 * listMessages
 * mode=latest（默认）：最近 limit 条，时间升序；hasMoreOlder 表示可能还有更早消息
 * mode=older：createTime < beforeCreateTimeMs 的更早一批，升序；hasMoreOlder
 * mode=newer：createTime > afterCreateTimeMs 的新消息，升序（用于实时增量）
 */
async function listMessages(openid, event) {
  const conversationId = String(event.conversationId || '').trim()
  const limit = Math.min(100, Math.max(1, Number(event.limit || 50)))
  const mode = String(event.mode || 'latest').trim()
  if (!conversationId) return fail(422, 'conversationId 不能为空')

  const cRes = await db.collection('conversations').doc(conversationId).get().catch(() => null)
  const conv = cRes && cRes.data
  if (!conv) return fail(404, '会话不存在')
  if (!(await assertParticipantOpen(openid, conv))) return fail(403, '无权查看消息')

  let docs = []

  if (mode === 'newer') {
    const afterMs = Number(event.afterCreateTimeMs)
    if (!Number.isFinite(afterMs) || afterMs <= 0) return fail(422, 'afterCreateTimeMs 无效')
    const afterDate = new Date(afterMs)
    const res = await db
      .collection('messages')
      .where({ conversationId, createTime: _.gt(afterDate) })
      .orderBy('createTime', 'asc')
      .limit(limit)
      .get()
      .catch(() => null)
    docs = (res && res.data) || []
    const list = await buildMessageListFromRawDocs(docs)
    return success({ list, mode: 'newer', hasMoreOlder: false })
  }

  if (mode === 'older') {
    const beforeMs = Number(event.beforeCreateTimeMs)
    if (!Number.isFinite(beforeMs) || beforeMs <= 0) return fail(422, 'beforeCreateTimeMs 无效')
    const beforeDate = new Date(beforeMs)
    const res = await db
      .collection('messages')
      .where({ conversationId, createTime: _.lt(beforeDate) })
      .orderBy('createTime', 'desc')
      .limit(limit)
      .get()
      .catch(() => null)
    const raw = (res && res.data) || []
    docs = raw.slice().reverse()
    const list = await buildMessageListFromRawDocs(docs)
    const hasMoreOlder = raw.length === limit
    return success({ list, mode: 'older', hasMoreOlder })
  }

  // latest：最近一页
  const res = await db
    .collection('messages')
    .where({ conversationId })
    .orderBy('createTime', 'desc')
    .limit(limit)
    .get()
    .catch(() => null)
  const raw = (res && res.data) || []
  docs = raw.slice().reverse()
  const list = await buildMessageListFromRawDocs(docs)
  const hasMoreOlder = raw.length === limit
  return success({ list, mode: 'latest', hasMoreOlder })
}

async function sendMessage(openid, event) {
  const conversationId = String(event.conversationId || '').trim()
  const type = String(event.type || 'text').trim()
  if (!conversationId) return fail(422, 'conversationId 不能为空')

  const cRes = await db.collection('conversations').doc(conversationId).get().catch(() => null)
  const conv = cRes && cRes.data
  if (!conv) return fail(404, '会话不存在')
  if (!(await assertParticipantOpen(openid, conv))) return fail(403, '无权发送')

  const senderOpenid = String(openid).trim()
  const buyerSide = conv.buyerOpenid === senderOpenid
  const merchantSide = await isMerchantSideOpenid(senderOpenid, conv)
  if (!buyerSide && !merchantSide) return fail(403, '无权发送')

  const receiverOpenid = buyerSide ? conv.merchantOpenid : conv.buyerOpenid
  if (!receiverOpenid) return fail(500, '会话数据异常')

  const now = new Date()
  let msg = {
    conversationId,
    senderOpenid,
    receiverOpenid,
    type,
    createTime: now
  }

  if (type === 'text') {
    const content = String(event.content || '').trim()
    if (!content) return fail(422, '消息内容不能为空')
    if (content.length > 2000) return fail(422, '消息过长')
    msg.content = content
  } else if (type === 'image') {
    const content = String(event.content || '').trim()
    if (!content) return fail(422, '图片地址不能为空')
    msg.content = content
  } else if (type === 'product') {
    const pi = event.productInfo && typeof event.productInfo === 'object' ? event.productInfo : {}
    msg.content = ''
    msg.productInfo = {
      title: String(pi.title || ''),
      priceFen: Number(pi.priceFen || 0),
      cover: String(pi.cover || ''),
      shopName: String(pi.shopName || ''),
      productId: String(pi.productId || '')
    }
  } else {
    return fail(422, '不支持的消息类型')
  }

  await db.collection('messages').add({ data: msg })

  const preview =
    type === 'text'
      ? String(msg.content || '').slice(0, 80)
      : type === 'image'
        ? '[图片]'
        : `[商品] ${(msg.productInfo && msg.productInfo.title) || ''}`

  const incField = buyerSide ? { unreadMerchant: _.inc(1) } : { unreadBuyer: _.inc(1) }

  await db
    .collection('conversations')
    .doc(conversationId)
    .update({
      data: {
        lastMessage: _.set({ text: preview, createTime: now, senderOpenid }),
        updateTime: now,
        ...incField
      }
    })

  return success({ ok: true })
}

/**
 * 当前用户所有会话未读数之和（买家侧 unreadBuyer + 商户侧 unreadMerchant），供 C 端 Tab 角标
 */
/**
 * 某店铺下商户侧未读条数之和（unreadMerchant 聚合），仅店主/店员可查询（canOpenidManageMerchant）
 */
async function getMerchantUnreadTotal(openid, event) {
  const merchantId = String(event.merchantId || '').trim()
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该店铺未读')

  const $ = db.command.aggregate
  try {
    const aggRes = await db
      .collection('conversations')
      .aggregate()
      .match({ merchantId })
      .group({
        _id: null,
        total: $.sum('$unreadMerchant')
      })
      .end()
    const list = (aggRes && aggRes.data) || []
    const row = list[0]
    let total = row ? Number(row.total || 0) : 0
    if (!Number.isFinite(total)) total = 0
    return success({ total: Math.floor(total) })
  } catch (e) {
    console.error('getMerchantUnreadTotal aggregate', e)
  }

  const res = await db
    .collection('conversations')
    .where({ merchantId })
    .limit(500)
    .get()
    .catch(() => null)
  const rows = (res && res.data) || []
  const total = rows.reduce((s, c) => s + Number(c.unreadMerchant || 0), 0)
  return success({ total })
}

async function getUnreadTotal(openid) {
  const buyerOpenid = String(openid || '').trim()
  if (!buyerOpenid) return fail(401, '未登录')

  const [buyRes, merRes] = await Promise.all([
    db
      .collection('conversations')
      .where({ buyerOpenid })
      .limit(200)
      .get()
      .catch(() => null),
    db
      .collection('conversations')
      .where({ merchantOpenid: buyerOpenid })
      .limit(200)
      .get()
      .catch(() => null)
  ])
  const byBuyer = (buyRes && buyRes.data) || []
  const byMerchant = (merRes && merRes.data) || []
  const seen = new Set()
  let total = 0
  for (const c of [...byBuyer, ...byMerchant]) {
    const id = String(c._id || '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    const isBuyer = c.buyerOpenid === buyerOpenid
    total += isBuyer ? Number(c.unreadBuyer || 0) : Number(c.unreadMerchant || 0)
  }
  return success({ total })
}

async function markRead(openid, event) {
  const conversationId = String(event.conversationId || '').trim()
  if (!conversationId) return fail(422, 'conversationId 不能为空')
  const cRes = await db.collection('conversations').doc(conversationId).get().catch(() => null)
  const conv = cRes && cRes.data
  if (!conv) return fail(404, '会话不存在')
  const o = String(openid).trim()
  const buyerSide = conv.buyerOpenid === o
  const merchantSide = await isMerchantSideOpenid(o, conv)
  if (!buyerSide && !merchantSide) return fail(403, '无权操作')

  const data = buyerSide ? { unreadBuyer: 0 } : { unreadMerchant: 0 }
  await db.collection('conversations').doc(conversationId).update({ data })
  return success({ ok: true })
}

exports.main = async (event) => {
  const wxContext = cloud.getWXContext()
  const openid = String(wxContext.OPENID || '').trim()
  const action = String(event.action || '').trim()

  try {
    if (action === 'createOrGetConversation') return await createOrGetConversation(openid, event)
    if (action === 'getConversation') return await getConversation(openid, event)
    if (action === 'listConversations') return await listConversations(openid)
    if (action === 'listMerchantConversations') return await listMerchantConversations(openid, event)
    if (action === 'listMessages') return await listMessages(openid, event)
    if (action === 'sendMessage') return await sendMessage(openid, event)
    if (action === 'markRead') return await markRead(openid, event)
    if (action === 'getUnreadTotal') return await getUnreadTotal(openid)
    if (action === 'getMerchantUnreadTotal') return await getMerchantUnreadTotal(openid, event)
    return fail(400, '未知 action')
  } catch (e) {
    console.error('im', action, e)
    return fail(500, e.message || '服务器错误')
  }
}
