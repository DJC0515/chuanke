/**
 * 支付单/退款单单源文件。
 *
 * 目标：
 * 1. 在正式微信支付接入前，先把支付凭证模型沉淀下来。
 * 2. 订单/预约共用 payment_transactions、payment_refunds。
 * 3. 后续仅需在真实下单、回调、退款请求处补状态更新。
 *
 * 修改后请运行：
 * `node scripts/sync-payment-records.js`（会同步 paymentRecords.js 与 cancelRefundUserMessage.js）
 */
async function ensureCollection(db, name) {
  await db.collection(name).limit(1).get().catch(async (error) => {
    const msg = String(error?.errMsg || error?.message || '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error
    if (typeof db.createCollection === 'function') {
      await db.createCollection(name)
      return
    }
    throw new Error(`集合不存在，请先创建: ${name}`)
  })
}

function normalizeText(value, maxLen) {
  const text = String(value || '').trim()
  return maxLen ? text.slice(0, maxLen) : text
}

function toFen(value) {
  const n = Math.floor(Number(value || 0))
  if (!Number.isFinite(n)) return 0
  return n
}

async function ensurePaymentCollections(db) {
  await ensureCollection(db, 'payment_transactions')
  await ensureCollection(db, 'payment_refunds')
}

function buildPaymentNo(prefix) {
  return `${prefix}${Date.now()}${Math.floor(Math.random() * 9000 + 1000)}`
}

/** 支付/退款快照类字段：CloudBase 对对象默认按点路径合并，父字段为 null 时无法写入子键（如 responseSnapshot.out_refund_no），需 command.set 整体替换 */
const TRANSACTION_SNAPSHOT_KEYS = new Set(['requestSnapshot', 'responseSnapshot', 'notifySnapshot', 'payPreparation'])
const REFUND_SNAPSHOT_KEYS = new Set(['requestSnapshot', 'responseSnapshot', 'notifySnapshot'])

function snapshotLikeValueForUpdate(db, value) {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value
  if (typeof value === 'object') return db.command.set(value)
  return value
}

function buildPatchDataForUpdate(db, patch, snapshotKeySet) {
  const data = { updateTime: new Date() }
  Object.keys(patch || {}).forEach((key) => {
    const raw = patch[key]
    data[key] = snapshotKeySet.has(key) ? snapshotLikeValueForUpdate(db, raw) : raw
  })
  return data
}

async function upsertPaymentTransaction(db, payload) {
  await ensurePaymentCollections(db)
  const bizType = normalizeText(payload?.bizType, 24)
  const bizId = normalizeText(payload?.bizId, 64)
  if (!bizType || !bizId) throw new Error('upsertPaymentTransaction 缺少 bizType / bizId')

  const where = { bizType, bizId }
  const existRes = await db.collection('payment_transactions').where(where).limit(1).get().catch(() => ({ data: [] }))
  const existing = existRes && existRes.data && existRes.data[0]
  const now = new Date()
  const data = {
    bizType,
    bizId,
    bizNo: normalizeText(payload?.bizNo, 64),
    merchantId: normalizeText(payload?.merchantId, 64),
    openid: normalizeText(payload?.openid, 128),
    amount: toFen(payload?.amount),
    currency: normalizeText(payload?.currency, 8) || 'CNY',
    paymentChannel: normalizeText(payload?.paymentChannel, 24) || 'wechat',
    payMode: normalizeText(payload?.payMode, 16) || 'mock',
    spMchId: normalizeText(payload?.spMchId, 64),
    subMchId: normalizeText(payload?.subMchId, 64),
    appId: normalizeText(payload?.appId, 64),
    outTradeNo: normalizeText(payload?.outTradeNo, 64) || buildPaymentNo('PT'),
    transactionId: normalizeText(payload?.transactionId, 64),
    prepayId: normalizeText(payload?.prepayId, 128),
    status: normalizeText(payload?.status, 24) || 'created',
    statusText: normalizeText(payload?.statusText, 40),
    requestSnapshot: payload?.requestSnapshot || null,
    responseSnapshot: payload?.responseSnapshot || null,
    notifySnapshot: payload?.notifySnapshot || null,
    payPreparation: payload?.payPreparation || null,
    payerOpenid: normalizeText(payload?.payerOpenid, 128),
    successTime: payload?.successTime || null,
    failReason: normalizeText(payload?.failReason, 120),
    updateTime: now
  }
  if (existing && existing._id) {
    const updateData = { ...data }
    TRANSACTION_SNAPSHOT_KEYS.forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(updateData, key)) {
        updateData[key] = snapshotLikeValueForUpdate(db, updateData[key])
      }
    })
    await db.collection('payment_transactions').doc(existing._id).update({ data: updateData })
    return { transactionId: existing._id, created: false }
  }
  const addRes = await db.collection('payment_transactions').add({
    data: {
      ...data,
      createTime: now
    }
  })
  return { transactionId: addRes && addRes._id ? addRes._id : '', created: true }
}

async function createRefundRecord(db, payload) {
  await ensurePaymentCollections(db)
  const bizType = normalizeText(payload?.bizType, 24)
  const bizId = normalizeText(payload?.bizId, 64)
  const refundNo = normalizeText(payload?.outRefundNo, 64) || buildPaymentNo('RF')
  const now = new Date()
  const addRes = await db.collection('payment_refunds').add({
    data: {
      bizType,
      bizId,
      bizNo: normalizeText(payload?.bizNo, 64),
      merchantId: normalizeText(payload?.merchantId, 64),
      openid: normalizeText(payload?.openid, 128),
      outTradeNo: normalizeText(payload?.outTradeNo, 64),
      outRefundNo: refundNo,
      refundId: normalizeText(payload?.refundId, 64),
      amount: toFen(payload?.amount),
      refundAmount: toFen(payload?.refundAmount),
      currency: normalizeText(payload?.currency, 8) || 'CNY',
      reason: normalizeText(payload?.reason, 120),
      paymentChannel: normalizeText(payload?.paymentChannel, 24) || 'wechat',
      payMode: normalizeText(payload?.payMode, 16) || 'mock',
      spMchId: normalizeText(payload?.spMchId, 64),
      subMchId: normalizeText(payload?.subMchId, 64),
      status: normalizeText(payload?.status, 24) || 'created',
      requestSnapshot: payload?.requestSnapshot || null,
      responseSnapshot: payload?.responseSnapshot || null,
      notifySnapshot: payload?.notifySnapshot || null,
      successTime: payload?.successTime || null,
      failReason: normalizeText(payload?.failReason, 120),
      createTime: now,
      updateTime: now
    }
  })
  return { refundRecordId: addRes && addRes._id ? addRes._id : '', outRefundNo: refundNo }
}

async function getPaymentTransactionByOutTradeNo(db, outTradeNo) {
  await ensurePaymentCollections(db)
  const tradeNo = normalizeText(outTradeNo, 64)
  if (!tradeNo) return null
  const res = await db.collection('payment_transactions').where({ outTradeNo: tradeNo }).limit(1).get().catch(() => ({ data: [] }))
  return (res && res.data && res.data[0]) || null
}

async function updatePaymentTransactionById(db, id, patch = {}) {
  await ensurePaymentCollections(db)
  const docId = normalizeText(id, 64)
  if (!docId) throw new Error('updatePaymentTransactionById 缺少 id')
  await db.collection('payment_transactions').doc(docId).update({
    data: buildPatchDataForUpdate(db, patch, TRANSACTION_SNAPSHOT_KEYS)
  })
  return true
}

async function updateRefundRecordById(db, id, patch = {}) {
  await ensurePaymentCollections(db)
  const docId = normalizeText(id, 64)
  if (!docId) throw new Error('updateRefundRecordById 缺少 id')
  await db.collection('payment_refunds').doc(docId).update({
    data: buildPatchDataForUpdate(db, patch, REFUND_SNAPSHOT_KEYS)
  })
  return true
}

module.exports = {
  ensurePaymentCollections,
  upsertPaymentTransaction,
  createRefundRecord,
  getPaymentTransactionByOutTradeNo,
  updatePaymentTransactionById,
  updateRefundRecordById,
  normalizeText,
  toFen
}
