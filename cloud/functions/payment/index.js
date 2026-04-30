const cloud = require('wx-server-sdk')
const wechatPayCore = require('./wechatPayCore')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

function normalizeText(value, maxLen = 500) {
  const text = String(value == null ? '' : value).trim()
  return text.length > maxLen ? text.slice(0, maxLen) : text
}

async function ensureCollection(name) {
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

async function ensureSettingsAndPayments() {
  await ensureCollection('system_settings')
  await ensureCollection('payment_transactions')
  await ensureCollection('payment_refunds')
}

async function getDocOrNull(docId) {
  const res = await db.collection('system_settings').doc(docId).get().catch(() => null)
  return res && res.data ? res.data : null
}

async function getPaymentTransactionByOutTradeNo(outTradeNo) {
  const tradeNo = normalizeText(outTradeNo, 64)
  if (!tradeNo) return null
  const res = await db.collection('payment_transactions').where({ outTradeNo: tradeNo }).limit(1).get().catch(() => ({ data: [] }))
  return (res && res.data && res.data[0]) || null
}

async function getRefundRecordByOutRefundNo(outRefundNo) {
  const refundNo = normalizeText(outRefundNo, 64)
  if (!refundNo) return null
  const res = await db.collection('payment_refunds').where({ outRefundNo: refundNo }).limit(1).get().catch(() => ({ data: [] }))
  return (res && res.data && res.data[0]) || null
}

async function updatePaymentTransaction(id, patch = {}) {
  const docId = normalizeText(id, 64)
  if (!docId) throw new Error('缺少 payment transaction id')
  await db.collection('payment_transactions').doc(docId).update({
    data: {
      ...patch,
      updateTime: new Date()
    }
  })
}

async function updateRefundRecord(id, patch = {}) {
  const docId = normalizeText(id, 64)
  if (!docId) throw new Error('缺少 refund record id')
  await db.collection('payment_refunds').doc(docId).update({
    data: {
      ...patch,
      updateTime: new Date()
    }
  })
}

async function dispatchNotifyToBiz(paymentDoc, event) {
  const bizType = normalizeText(paymentDoc?.bizType, 24)
  const target = bizType === 'order' ? 'order' : (bizType === 'booking' ? 'booking' : '')
  if (!target) throw new Error(`未知支付单业务类型: ${bizType || 'empty'}`)
  const res = await cloud.callFunction({
    name: target,
    data: {
      action: 'handlePayNotify',
      body: event.body || event,
      headers: event.headers || {},
      payConfig: event.payConfig || {},
      outTradeNo: String(paymentDoc.outTradeNo || ''),
      _fromPaymentFunction: true,
      _dispatchToken: String(process.env.PAYMENT_DISPATCH_TOKEN || '')
    }
  })
  return res && res.result ? res.result : res
}

async function dispatchRefundNotifyToBiz(refundDoc, event) {
  const bizType = normalizeText(refundDoc?.bizType, 24)
  const target = bizType === 'order' ? 'order' : (bizType === 'booking' ? 'booking' : '')
  if (!target) throw new Error(`未知退款单业务类型: ${bizType || 'empty'}`)
  const res = await cloud.callFunction({
    name: target,
    data: {
      action: 'handleRefundNotify',
      body: event.body || event,
      headers: event.headers || {},
      payConfig: event.payConfig || {},
      outRefundNo: String(refundDoc.outRefundNo || ''),
      outTradeNo: String(refundDoc.outTradeNo || ''),
      _fromPaymentFunction: true,
      _dispatchToken: String(process.env.PAYMENT_DISPATCH_TOKEN || '')
    }
  })
  return res && res.result ? res.result : res
}

function serializePlaceholderError(error) {
  if (!error) return null
  return {
    code: String(error.code || ''),
    message: String(error.message || '未知错误'),
    readiness: error.readiness || null,
    headersPreview: error.headersPreview || null,
    received: error.received === true
  }
}

exports.main = async (event) => {
  const action = normalizeText(event?.action, 40)
  try {
    await ensureSettingsAndPayments()
    const payConfigDoc = await getDocOrNull('pay_config')
    const payConfig = wechatPayCore.buildPayRuntimeConfig(payConfigDoc || {})

    if (action === 'getNotifyConfigSummary') {
      return success({
        payMode: payConfig.payMode,
        isMock: payConfig.isMock,
        readiness: wechatPayCore.getReadiness(payConfig),
        notifyUrl: String(payConfig.notifyUrl || ''),
        refundEnabled: payConfig.refundEnabled === true,
        profitSharingEnabled: payConfig.profitSharingEnabled === true,
        transferEnabled: payConfig.transferEnabled === true
      })
    }

    if (action === 'previewNotifyVerify') {
      try {
        wechatPayCore.verifyNotifySignature(event.headers || {}, event.body || event, payConfig)
        return success({ placeholder: false, verifyPreview: { verified: true } })
      } catch (error) {
        return success({
          placeholder: String(error.code || '').startsWith('WX_PAY_'),
          verifyPreview: serializePlaceholderError(error)
        })
      }
    }

    if (action === 'previewNotifyDecrypt') {
      const parsed = wechatPayCore.parseNotifyPayload(event.body || event)
      try {
        const decrypted = wechatPayCore.decryptNotifyResource(parsed.resource || null, payConfig)
        return success({
          placeholder: false,
          decryptPreview: {
            decrypted: true,
            keys: Object.keys(decrypted || {})
          }
        })
      } catch (error) {
        return success({
          placeholder: String(error.code || '').startsWith('WX_PAY_'),
          decryptPreview: {
            code: String(error.code || ''),
            message: String(error.message || '未知错误'),
            readiness: error.readiness || null
          }
        })
      }
    }

    if (action === 'handleWechatPayNotify') {
      const notifyResult = wechatPayCore.extractPaymentNotifyResult(event.body || event, event.headers || {}, payConfig)
      if (notifyResult.notifyType === 'refund') {
        if (!notifyResult.outRefundNo) return fail(422, '退款通知缺少 outRefundNo')
        const refundDoc = await getRefundRecordByOutRefundNo(notifyResult.outRefundNo)
        if (!refundDoc) return fail(404, '未找到对应退款单')
        await updateRefundRecord(String(refundDoc._id || ''), {
          refundId: String(notifyResult.refundId || refundDoc.refundId || ''),
          status: notifyResult.refundStatus === 'PROCESSING' ? 'processing' : (notifyResult.success ? 'success' : 'failed'),
          notifySnapshot: {
            raw: notifyResult.raw || null,
            headersPreview: notifyResult.headersPreview || {}
          },
          successTime: notifyResult.success ? new Date() : null,
          failReason: notifyResult.success ? '' : `退款通知状态: ${notifyResult.refundStatus || 'UNKNOWN'}`
        })
        let dispatchedResult = null
        if (notifyResult.success === true) {
          dispatchedResult = await dispatchRefundNotifyToBiz(refundDoc, {
            body: event.body || event,
            headers: event.headers || {},
            payConfig
          })
        }
        return success({
          accepted: true,
          dispatched: notifyResult.success === true,
          notifyType: 'refund',
          outRefundNo: notifyResult.outRefundNo,
          outTradeNo: notifyResult.outTradeNo || String(refundDoc.outTradeNo || ''),
          refundStatus: notifyResult.refundStatus || '',
          verifyResult: notifyResult.verify || null,
          dispatchResult: dispatchedResult || null
        })
      }

      if (!notifyResult.outTradeNo) return fail(422, '支付通知缺少 outTradeNo')
      const paymentDoc = await getPaymentTransactionByOutTradeNo(notifyResult.outTradeNo)
      if (!paymentDoc) return fail(404, '未找到对应支付单')

      if (!notifyResult.success) {
        await updatePaymentTransaction(String(paymentDoc._id || ''), {
          transactionId: String(notifyResult.transactionId || paymentDoc.transactionId || ''),
          status: 'notify_received',
          statusText: notifyResult.tradeState || '已接收通知',
          notifySnapshot: {
            raw: notifyResult.raw || null,
            headersPreview: notifyResult.headersPreview || {}
          }
        })
        return success({
          accepted: true,
          dispatched: false,
          notifyType: 'pay',
          outTradeNo: notifyResult.outTradeNo,
          bizType: String(paymentDoc.bizType || ''),
          tradeState: notifyResult.tradeState || '',
          verifyResult: notifyResult.verify || null
        })
      }

      await updatePaymentTransaction(String(paymentDoc._id || ''), {
        transactionId: String(notifyResult.transactionId || paymentDoc.transactionId || ''),
        status: 'notify_success_received',
        statusText: '支付成功通知已接收',
        notifySnapshot: {
          raw: notifyResult.raw || null,
          headersPreview: notifyResult.headersPreview || {}
        }
      })

      const dispatchedResult = await dispatchNotifyToBiz(paymentDoc, {
        body: event.body || event,
        headers: event.headers || {},
        payConfig
      })

      return success({
        accepted: true,
        dispatched: true,
        notifyType: 'pay',
        outTradeNo: notifyResult.outTradeNo,
        bizType: String(paymentDoc.bizType || ''),
        tradeState: notifyResult.tradeState || 'SUCCESS',
        verifyResult: notifyResult.verify || null,
        dispatchResult: dispatchedResult || null
      })
    }

    return fail(422, '无效的 action，支持 getNotifyConfigSummary / previewNotifyVerify / previewNotifyDecrypt / handleWechatPayNotify')
  } catch (error) {
    console.error('[payment] 执行失败', error)
    return fail(500, `执行失败: ${error.message || '未知错误'}`)
  }
}
