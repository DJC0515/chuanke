const crypto = require('crypto')
const fs = require('fs')
const https = require('https')

function normalizeText(value, maxLen) {
  const text = String(value || '').trim()
  return maxLen ? text.slice(0, maxLen) : text
}

function maskSecret(value, visibleTail = 4) {
  const text = normalizeText(value, 512)
  if (!text) return ''
  if (text.length <= visibleTail) return '*'.repeat(text.length)
  return `${'*'.repeat(Math.max(4, text.length - visibleTail))}${text.slice(-visibleTail)}`
}

function buildNonce(prefix) {
  return `${prefix || 'wx'}_${Math.random().toString(36).slice(2, 14)}`
}

function inferMockMode(config = {}) {
  const mode = String(config.payMode || process.env.WX_PAY_MODE || '').trim().toLowerCase()
  if (mode === 'mock') return true
  if (mode === 'live') return false
  const mch = String(config.serviceProviderMchId || process.env.WX_PAY_SP_MCH_ID || '').trim()
  return !mch
}

function buildPayRuntimeConfig(raw = {}) {
  const config = {
    payMode: normalizeText(raw.payMode || process.env.WX_PAY_MODE || 'mock', 16).toLowerCase() || 'mock',
    appId: normalizeText(raw.appId || process.env.WX_APP_ID || '', 64),
    serviceProviderMchId: normalizeText(raw.serviceProviderMchId || raw.spMchId || process.env.WX_PAY_SP_MCH_ID || '', 64),
    merchantSerialNo: normalizeText(
      raw.merchantSerialNo || raw.apiClientSerialNo || process.env.WX_PAY_MERCHANT_SERIAL_NO || '',
      128
    ),
    notifyUrl: normalizeText(raw.notifyUrl || process.env.WX_PAY_NOTIFY_URL || '', 512),
    apiV3Key: normalizeText(raw.apiV3Key || process.env.WX_API_KEY_V3 || '', 128),
    apiClientCertPath: normalizeText(raw.apiClientCertPath || process.env.WX_PAY_API_CLIENT_CERT_PATH || '', 512),
    apiClientKeyPath: normalizeText(raw.apiClientKeyPath || process.env.WX_PAY_API_CLIENT_KEY_PATH || '', 512),
    platformCertPath: normalizeText(raw.platformCertPath || process.env.WX_PAY_PLATFORM_CERT_PATH || '', 512),
    subMchId: normalizeText(raw.subMchId || raw.defaultSubMchId || '', 64),
    settlementMode: normalizeText(raw.settlementMode || raw.defaultSettlementMode || 'manual_withdraw', 40),
    refundEnabled: raw.refundEnabled === true || String(process.env.WX_PAY_REFUND_ENABLED || '').trim() === '1',
    profitSharingEnabled: raw.profitSharingEnabled === true || String(process.env.WX_PAY_PROFIT_SHARING_ENABLED || '').trim() === '1',
    transferEnabled: raw.transferEnabled === true || String(process.env.WX_PAY_TRANSFER_ENABLED || '').trim() === '1',
    apiBaseUrl: normalizeText(raw.apiBaseUrl || process.env.WX_PAY_API_BASE_URL || 'https://api.mch.weixin.qq.com', 200)
  }
  config.isMock = inferMockMode(config)
  return config
}

function getReadiness(configLike = {}) {
  const config = buildPayRuntimeConfig(configLike)
  const missingItems = []
  if (!config.serviceProviderMchId) missingItems.push('服务商商户号')
  if (!config.appId) missingItems.push('小程序 AppId')
  if (!config.notifyUrl) missingItems.push('支付通知地址')
  if (!config.merchantSerialNo) missingItems.push('商户证书序列号')
  if (!config.apiV3Key) missingItems.push('APIv3 密钥')
  if (!config.apiClientCertPath) missingItems.push('商户 API 证书路径')
  if (!config.apiClientKeyPath) missingItems.push('商户 API 私钥路径')
  if (!config.platformCertPath) missingItems.push('微信支付平台证书路径')
  return {
    isMock: config.isMock,
    readyForJsapi: !config.isMock && missingItems.length === 0,
    missingItems,
    summary: !config.isMock && missingItems.length === 0 ? 'ready' : (config.isMock ? 'mock' : 'missing_config')
  }
}

function isMockMode(configLike = {}) {
  return buildPayRuntimeConfig(configLike).isMock
}

function assertReadyForJsapi(configLike = {}) {
  const readiness = getReadiness(configLike)
  if (readiness.readyForJsapi) return
  const err = new Error(
    readiness.isMock
      ? '当前为模拟支付模式，请在支付设置中切换正式模式并补全配置'
      : `微信支付正式参数未配置完整：缺少 ${readiness.missingItems.join('、')}`
  )
  err.code = 'WX_PAY_NOT_READY'
  err.readiness = readiness
  throw err
}

function resolveSubMerchantId(payload = {}, configLike = {}) {
  const payloadId = normalizeText(payload.subMchId || payload.subMerchantId || '', 64)
  if (payloadId) return payloadId
  const config = buildPayRuntimeConfig(configLike)
  return config.subMchId
}

function buildJsapiUnifiedOrderRequest(payload = {}, configLike = {}) {
  const config = buildPayRuntimeConfig(configLike)
  const outTradeNo = normalizeText(payload.orderNo || payload.outTradeNo, 64)
  const description = normalizeText(payload.description || payload.title || '校园订单支付', 127)
  const openid = normalizeText(payload.openid, 128)
  const subMchId = resolveSubMerchantId(payload, config)
  const totalAmountFen = Math.max(1, Math.floor(Number(payload.totalAmountFen || payload.amount || 0)))
  if (!outTradeNo) throw new Error('缺少 out_trade_no/orderNo')
  if (!openid) throw new Error('缺少 payer.openid')
  if (!subMchId && !config.isMock) throw new Error('缺少子商户号 sub_mchid')
  assertReadyForJsapi(config)
  return {
    appid: config.appId,
    sp_mchid: config.serviceProviderMchId,
    sub_mchid: subMchId,
    description,
    out_trade_no: outTradeNo,
    notify_url: config.notifyUrl,
    amount: {
      total: totalAmountFen,
      currency: 'CNY'
    },
    payer: {
      sp_openid: openid
    },
    settle_info: {
      profit_sharing: config.profitSharingEnabled === true
    },
    attach: JSON.stringify({
      settlementMode: config.settlementMode || 'manual_withdraw',
      merchantId: normalizeText(payload.merchantId || '', 64),
      bizType: normalizeText(payload.bizType || 'order', 24)
    })
  }
}

function buildRefundRequest(payload = {}, configLike = {}) {
  const config = buildPayRuntimeConfig(configLike)
  const outTradeNo = normalizeText(payload.orderNo || payload.outTradeNo, 64)
  const outRefundNo = normalizeText(payload.outRefundNo || payload.refundNo, 64) || `RF${Date.now()}`
  const reason = normalizeText(payload.reason || '业务退款', 80)
  const subMchId = resolveSubMerchantId(payload, config)
  const refundFen = Math.max(1, Math.floor(Number(payload.refundAmountFen || payload.refund || 0)))
  const totalFen = Math.max(refundFen, Math.floor(Number(payload.totalAmountFen || payload.total || refundFen)))
  if (!outTradeNo) throw new Error('缺少 out_trade_no/orderNo')
  if (!subMchId && !config.isMock) throw new Error('缺少子商户号 sub_mchid')
  if (config.refundEnabled !== true && !config.isMock) {
    const err = new Error('支付设置中尚未启用退款能力')
    err.code = 'WX_PAY_REFUND_DISABLED'
    throw err
  }
  assertReadyForJsapi(config)
  return {
    sub_mchid: subMchId,
    out_trade_no: outTradeNo,
    out_refund_no: outRefundNo,
    reason,
    notify_url: config.notifyUrl,
    amount: {
      refund: refundFen,
      total: totalFen,
      currency: 'CNY'
    }
  }
}

function buildMockJsapiResponse(orderNo) {
  return {
    prepayId: `MOCK_PREPAY_${orderNo}`,
    timeStamp: String(Math.floor(Date.now() / 1000)),
    nonceStr: buildNonce('mock'),
    package: `prepay_id=MOCK_PREPAY_${orderNo}`,
    signType: 'RSA',
    paySign: 'MOCK_SIGN',
    outTradeNo: orderNo,
    _isMock: true
  }
}

function readFileSafe(filePath, label) {
  const normalized = normalizeText(filePath, 1024)
  if (!normalized) throw new Error(`${label} 未配置`)
  if (!fs.existsSync(normalized)) throw new Error(`${label} 不存在: ${normalized}`)
  return fs.readFileSync(normalized, 'utf8')
}

function loadApiClientPrivateKey(configLike = {}) {
  const config = buildPayRuntimeConfig(configLike)
  return readFileSafe(config.apiClientKeyPath, '商户 API 私钥')
}

function loadPlatformCertificate(configLike = {}) {
  const config = buildPayRuntimeConfig(configLike)
  return readFileSafe(config.platformCertPath, '微信支付平台证书')
}

function buildAuthorizationMessage({ method, urlPathWithQuery, timestamp, nonceStr, body }) {
  return `${String(method || 'POST').toUpperCase()}\n${urlPathWithQuery}\n${timestamp}\n${nonceStr}\n${body || ''}\n`
}

function signMessage(message, privateKey) {
  const signer = crypto.createSign('RSA-SHA256')
  signer.update(String(message || ''))
  signer.end()
  return signer.sign(privateKey, 'base64')
}

function buildAuthorizationToken({ method, urlPathWithQuery, body, configLike = {} }) {
  const config = buildPayRuntimeConfig(configLike)
  const privateKey = loadApiClientPrivateKey(config)
  const timestamp = String(Math.floor(Date.now() / 1000))
  const nonceStr = buildNonce('sign')
  const message = buildAuthorizationMessage({
    method,
    urlPathWithQuery,
    timestamp,
    nonceStr,
    body: body || ''
  })
  const signature = signMessage(message, privateKey)
  return {
    timestamp,
    nonceStr,
    message,
    token: `WECHATPAY2-SHA256-RSA2048 mchid="${config.serviceProviderMchId}",nonce_str="${nonceStr}",timestamp="${timestamp}",serial_no="${config.merchantSerialNo}",signature="${signature}"`
  }
}

function requestWechatPay({ method = 'POST', path, body, configLike = {} }) {
  const config = buildPayRuntimeConfig(configLike)
  assertReadyForJsapi(config)
  const base = new URL(config.apiBaseUrl)
  const url = new URL(path, `${base.protocol}//${base.host}`)
  const bodyString = body ? JSON.stringify(body) : ''
  const auth = buildAuthorizationToken({
    method,
    urlPathWithQuery: `${url.pathname}${url.search}`,
    body: bodyString,
    configLike: config
  })

  return new Promise((resolve, reject) => {
    const req = https.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      method,
      path: `${url.pathname}${url.search}`,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: auth.token,
        'Wechatpay-Serial': config.merchantSerialNo,
        'User-Agent': 'chuanke-cloud-function/1.0',
        'Content-Length': Buffer.byteLength(bodyString)
      }
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let parsed = null
        try {
          parsed = raw ? JSON.parse(raw) : {}
        } catch (error) {
          parsed = null
        }
        const response = {
          statusCode: Number(res.statusCode || 0),
          headers: res.headers || {},
          rawBody: raw,
          data: parsed
        }
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(response)
          return
        }
        const err = new Error(
          normalizeText((parsed && (parsed.message || parsed.detail)) || `微信支付请求失败(${response.statusCode})`, 300)
            || `微信支付请求失败(${response.statusCode})`
        )
        err.code = 'WX_PAY_HTTP_ERROR'
        err.response = response
        reject(err)
      })
    })
    req.on('error', (error) => {
      const err = new Error(`微信支付请求异常: ${error.message || '网络错误'}`)
      err.code = 'WX_PAY_HTTP_ERROR'
      reject(err)
    })
    if (bodyString) req.write(bodyString)
    req.end()
  })
}

function buildJsapiSignMessage(payload = {}) {
  const appId = normalizeText(payload.appId, 64)
  const timeStamp = normalizeText(payload.timeStamp, 32)
  const nonceStr = normalizeText(payload.nonceStr, 64)
  const packageValue = normalizeText(payload.package, 128)
  return `${appId}\n${timeStamp}\n${nonceStr}\n${packageValue}\n`
}

function buildJsapiPayParams(prepayId, configLike = {}) {
  const config = buildPayRuntimeConfig(configLike)
  const payload = {
    appId: config.appId,
    timeStamp: String(Math.floor(Date.now() / 1000)),
    nonceStr: buildNonce('pay'),
    package: `prepay_id=${normalizeText(prepayId, 128)}`,
    signType: 'RSA'
  }
  const message = buildJsapiSignMessage(payload)
  payload.paySign = signMessage(message, loadApiClientPrivateKey(config))
  payload.prepayId = normalizeText(prepayId, 128)
  return payload
}

async function buildJsapiParamsForOrder(payload = {}, configLike = {}) {
  const orderNo = normalizeText(payload.orderNo, 64)
  if (isMockMode(configLike)) {
    return buildMockJsapiResponse(orderNo)
  }
  const requestBody = buildJsapiUnifiedOrderRequest(payload, configLike)
  const response = await requestWechatPay({
    method: 'POST',
    path: '/v3/pay/partner/transactions/jsapi',
    body: requestBody,
    configLike
  })
  const prepayId = normalizeText(
    (response.data && (response.data.prepay_id || response.data.prepayId)) || '',
    128
  )
  if (!prepayId) {
    const err = new Error('微信支付统一下单成功，但未返回 prepay_id')
    err.code = 'WX_PAY_PREPAY_ID_MISSING'
    err.response = response
    throw err
  }
  return {
    ...buildJsapiPayParams(prepayId, configLike),
    outTradeNo: orderNo,
    requestSnapshot: requestBody,
    responseSnapshot: response.data || {}
  }
}

async function requestRefund(payload = {}, configLike = {}) {
  if (isMockMode(configLike)) {
    return {
      statusCode: 200,
      data: {
        status: 'SUCCESS',
        out_refund_no: normalizeText(payload.outRefundNo || payload.refundNo || '', 64) || `RF${Date.now()}`,
        refund_id: `MOCK_REFUND_${Date.now()}`
      },
      rawBody: '',
      headers: {}
    }
  }
  const requestBody = buildRefundRequest(payload, configLike)
  const response = await requestWechatPay({
    method: 'POST',
    path: '/v3/refund/domestic/refunds',
    body: requestBody,
    configLike
  })
  return {
    ...response,
    requestSnapshot: requestBody
  }
}

function parseNotifyPayload(body) {
  if (!body) return {}
  if (typeof body === 'object') return body
  try {
    return JSON.parse(String(body))
  } catch (error) {
    return {}
  }
}

function buildHeadersPreview(headers = {}) {
  return {
    timestamp: normalizeText(headers['Wechatpay-Timestamp'] || headers.wechatpayTimestamp || '', 64),
    nonce: normalizeText(headers['Wechatpay-Nonce'] || headers.wechatpayNonce || '', 64),
    serial: normalizeText(headers['Wechatpay-Serial'] || headers.wechatpaySerial || '', 64),
    signature: normalizeText(headers['Wechatpay-Signature'] || headers.wechatpaySignature || '', 200)
  }
}

function verifyNotifySignature(headers, body, configLike = {}) {
  const config = buildPayRuntimeConfig(configLike)
  assertReadyForJsapi(config)
  const timestamp = normalizeText(headers['Wechatpay-Timestamp'] || headers.wechatpayTimestamp || '', 64)
  const nonce = normalizeText(headers['Wechatpay-Nonce'] || headers.wechatpayNonce || '', 64)
  const signature = normalizeText(headers['Wechatpay-Signature'] || headers.wechatpaySignature || '', 512)
  if (!timestamp || !nonce || !signature) {
    const err = new Error('微信支付回调缺少验签请求头')
    err.code = 'WX_PAY_VERIFY_HEADER_MISSING'
    throw err
  }
  const message = `${timestamp}\n${nonce}\n${typeof body === 'string' ? body : JSON.stringify(body || {})}\n`
  const verifier = crypto.createVerify('RSA-SHA256')
  verifier.update(message)
  verifier.end()
  const ok = verifier.verify(loadPlatformCertificate(config), signature, 'base64')
  if (!ok) {
    const err = new Error('微信支付回调验签失败')
    err.code = 'WX_PAY_VERIFY_FAILED'
    throw err
  }
  return {
    verified: true,
    serial: normalizeText(headers['Wechatpay-Serial'] || headers.wechatpaySerial || '', 64),
    headersPreview: buildHeadersPreview(headers)
  }
}

function decryptNotifyResource(resource, configLike = {}) {
  const config = buildPayRuntimeConfig(configLike)
  assertReadyForJsapi(config)
  if (!resource || typeof resource !== 'object') {
    const err = new Error('微信支付回调缺少 resource')
    err.code = 'WX_PAY_RESOURCE_MISSING'
    throw err
  }
  const ciphertext = normalizeText(resource.ciphertext || '', 8192)
  const nonce = normalizeText(resource.nonce || '', 128)
  const associatedData = String(resource.associated_data || resource.associatedData || '')
  if (!ciphertext || !nonce) {
    const err = new Error('微信支付回调 resource 缺少 ciphertext 或 nonce')
    err.code = 'WX_PAY_RESOURCE_INVALID'
    throw err
  }
  const cipherBuffer = Buffer.from(ciphertext, 'base64')
  const authTag = cipherBuffer.subarray(cipherBuffer.length - 16)
  const data = cipherBuffer.subarray(0, cipherBuffer.length - 16)
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(config.apiV3Key, 'utf8'), Buffer.from(nonce, 'utf8'))
  if (associatedData) decipher.setAAD(Buffer.from(associatedData, 'utf8'))
  decipher.setAuthTag(authTag)
  const plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  return JSON.parse(plaintext)
}

function handlePaymentNotify(body, headers = {}, configLike = {}) {
  const parsed = parseNotifyPayload(body)
  const verify = verifyNotifySignature(headers, typeof body === 'string' ? body : JSON.stringify(body || {}), configLike)
  const resourceType = normalizeText(parsed.resource_type || parsed.resourceType || '', 64)
  const resource = parsed && typeof parsed.resource === 'object' ? parsed.resource : null
  const decrypted = resource ? decryptNotifyResource(resource, configLike) : {}
  return {
    code: 'SUCCESS',
    message: 'OK',
    received: Boolean(body),
    eventType: normalizeText(parsed.event_type || parsed.eventType || '', 64),
    resourceType,
    headersPreview: verify.headersPreview,
    verify,
    decrypted,
    readiness: getReadiness(configLike)
  }
}

function extractPaymentNotifyResult(body, headers = {}, configLike = {}) {
  const parsed = parseNotifyPayload(body)
  const resource = parsed && typeof parsed.resource === 'object' ? parsed.resource : {}
  let decrypted = null
  let verify = null
  if (!isMockMode(configLike)) {
    verify = verifyNotifySignature(headers, typeof body === 'string' ? body : JSON.stringify(body || {}), configLike)
    if (resource && Object.keys(resource).length) {
      decrypted = decryptNotifyResource(resource, configLike)
    }
  } else if (parsed && typeof parsed.plaintext === 'object') {
    decrypted = parsed.plaintext
  }
  const detail = decrypted && typeof decrypted === 'object' && Object.keys(decrypted).length ? decrypted : parsed
  const outTradeNo = normalizeText(
    detail.out_trade_no || detail.outTradeNo || resource.out_trade_no || parsed.out_trade_no || '',
    64
  )
  const outRefundNo = normalizeText(
    detail.out_refund_no || detail.outRefundNo || resource.out_refund_no || parsed.out_refund_no || '',
    64
  )
  const refundId = normalizeText(
    detail.refund_id || detail.refundId || resource.refund_id || parsed.refund_id || '',
    64
  )
  const transactionId = normalizeText(
    detail.transaction_id || detail.transactionId || resource.transaction_id || parsed.transaction_id || '',
    64
  )
  const tradeState = normalizeText(
    detail.trade_state || detail.tradeState || parsed.trade_state || parsed.tradeState || '',
    32
  ).toUpperCase()
  const success = tradeState === 'SUCCESS' || detail.success === true || parsed.success === true
  const refundStatus = normalizeText(
    detail.refund_status || detail.refundStatus || parsed.refund_status || parsed.refundStatus || '',
    32
  ).toUpperCase()
  const notifyType = outRefundNo ? 'refund' : 'pay'
  const refundSuccess = refundStatus === 'SUCCESS' || refundStatus === 'PROCESSING'
  return {
    code: 'SUCCESS',
    message: 'OK',
    outTradeNo,
    outRefundNo,
    refundId,
    transactionId,
    tradeState: tradeState || (success ? 'SUCCESS' : ''),
    refundStatus,
    notifyType,
    success: notifyType === 'refund' ? refundSuccess : success,
    eventType: normalizeText(parsed.event_type || parsed.eventType || '', 64),
    resourceType: normalizeText(parsed.resource_type || parsed.resourceType || '', 64),
    summary: notifyType === 'refund'
      ? (refundSuccess ? '退款通知已完成解析' : '退款通知已接收')
      : (success ? '支付成功通知已完成解析' : '支付通知已接收'),
    readiness: getReadiness(configLike),
    headersPreview: buildHeadersPreview(headers),
    verify,
    decrypted,
    raw: parsed
  }
}

function buildConfigSnapshotForLog(configLike = {}) {
  const config = buildPayRuntimeConfig(configLike)
  return {
    payMode: config.payMode,
    appId: config.appId,
    serviceProviderMchId: config.serviceProviderMchId,
    merchantSerialNo: config.merchantSerialNo,
    subMchId: config.subMchId,
    notifyUrl: config.notifyUrl,
    settlementMode: config.settlementMode,
    refundEnabled: config.refundEnabled,
    profitSharingEnabled: config.profitSharingEnabled,
    transferEnabled: config.transferEnabled,
    maskedApiV3Key: maskSecret(config.apiV3Key),
    apiClientCertPath: config.apiClientCertPath,
    apiClientKeyPath: config.apiClientKeyPath,
    platformCertPath: config.platformCertPath,
    apiBaseUrl: config.apiBaseUrl,
    isMock: config.isMock
  }
}

module.exports = {
  normalizeText,
  maskSecret,
  buildNonce,
  buildPayRuntimeConfig,
  getReadiness,
  isMockMode,
  assertReadyForJsapi,
  resolveSubMerchantId,
  buildJsapiUnifiedOrderRequest,
  buildRefundRequest,
  buildMockJsapiResponse,
  buildAuthorizationMessage,
  signMessage,
  buildAuthorizationToken,
  requestWechatPay,
  buildJsapiSignMessage,
  buildJsapiPayParams,
  buildJsapiParamsForOrder,
  requestRefund,
  parseNotifyPayload,
  buildHeadersPreview,
  verifyNotifySignature,
  decryptNotifyResource,
  handlePaymentNotify,
  extractPaymentNotifyResult,
  buildConfigSnapshotForLog
}
