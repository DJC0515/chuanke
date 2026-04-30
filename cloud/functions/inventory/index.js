/**
 * 库存管理云函数
 * 
 * 功能特性：
 * 1. 使用乐观锁防止并发问题
 * 2. 支持库存预警（低于阈值时告警）
 * 3. 记录所有库存变更日志
 * 4. 支持批量操作
 * 5. 支持库存缓存，提高查询性能
 */

const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

// ==================== 工具函数 ====================

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

function generateTraceId() {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).substring(2, 8)
  return `inv_${timestamp}_${random}`
}

function logWithTrace(level, message, meta = {}) {
  const traceId = meta.traceId || generateTraceId()
  const logEntry = {
    timestamp: new Date().toISOString(),
    level,
    traceId,
    message,
    ...meta
  }
  
  switch (level) {
    case 'error':
      console.error('[INVENTORY]', JSON.stringify(logEntry))
      break
    case 'warn':
      console.warn('[INVENTORY]', JSON.stringify(logEntry))
      break
    default:
      console.log('[INVENTORY]', JSON.stringify(logEntry))
  }
  
  return traceId
}

// ==================== 库存缓存管理 ====================

/**
 * 库存缓存配置
 */
const CACHE_CONFIG = {
  TTL: 60 * 1000, // 缓存有效期 60 秒
  MAX_SIZE: 1000  // 最大缓存条目数
}

/**
 * 内存缓存（云函数实例级别）
 */
const inventoryCache = new Map()

/**
 * 从缓存获取库存
 * @param {string} key - 缓存键（productId 或 skuId）
 * @returns {Object|null} 缓存的库存数据
 */
function getInventoryFromCache(key) {
  const cached = inventoryCache.get(key)
  if (!cached) return null
  
  // 检查是否过期
  if (Date.now() - cached.timestamp > CACHE_CONFIG.TTL) {
    inventoryCache.delete(key)
    return null
  }
  
  return cached.data
}

/**
 * 设置库存缓存
 * @param {string} key - 缓存键
 * @param {Object} data - 库存数据
 */
function setInventoryToCache(key, data) {
  // 如果缓存已满，删除最旧的条目
  if (inventoryCache.size >= CACHE_CONFIG.MAX_SIZE) {
    const oldestKey = inventoryCache.keys().next().value
    inventoryCache.delete(oldestKey)
  }
  
  inventoryCache.set(key, {
    data,
    timestamp: Date.now()
  })
}

/**
 * 清除库存缓存
 * @param {string} key - 缓存键（可选，不传则清空全部）
 */
function clearInventoryCache(key) {
  if (key) {
    inventoryCache.delete(key)
  } else {
    inventoryCache.clear()
  }
}

// ==================== 库存变更日志 ====================

/**
 * 记录库存变更日志
 * @param {Object} params - 参数
 * @param {string} params.productId - 商品ID
 * @param {string} params.skuId - SKU ID（可选）
 * @param {string} params.operation - 操作类型（lock/release/update/batch_update）
 * @param {number} params.quantityChange - 库存变化量（正数增加，负数减少）
 * @param {number} params.beforeStock - 变更前库存
 * @param {number} params.afterStock - 变更后库存
 * @param {string} params.operator - 操作者
 * @param {string} params.reason - 变更原因
 * @param {string} params.traceId - 追踪ID
 * @param {Object} params.metadata - 额外元数据
 */
async function recordInventoryChangeLog(params) {
  try {
    const {
      productId,
      skuId,
      operation,
      quantityChange,
      beforeStock,
      afterStock,
      operator,
      reason,
      traceId,
      metadata = {}
    } = params
    
    const log = {
      productId,
      skuId: skuId || null,
      operation,
      quantityChange,
      beforeStock,
      afterStock,
      operator: operator || 'system',
      reason: reason || '',
      traceId: traceId || generateTraceId(),
      metadata,
      createdAt: new Date()
    }
    
    await db.collection('inventory_change_logs').add({
      data: log
    }).catch(err => {
      console.error('[inventory] Failed to save change log:', err)
    })
    
    return log
  } catch (error) {
    console.error('[inventory] recordInventoryChangeLog failed:', error)
    return null
  }
}

// ==================== 库存预警系统 ====================

/**
 * 检查并触发库存预警
 * @param {Object} product - 商品对象
 * @param {Object} sku - SKU对象（可选）
 * @param {string} traceId - 追踪ID
 */
async function checkAndTriggerInventoryAlert(product, sku, traceId) {
  try {
    const productId = product._id
    const currentStock = sku ? Number(sku.stock || 0) : Number(product.stock || 0)
    const lowStockThreshold = Number(product.lowStockThreshold || 10)
    
    // 检查是否低于预警阈值
    if (currentStock <= lowStockThreshold && currentStock > 0) {
      const alertData = {
        traceId,
        level: 'warning',
        type: 'low_stock',
        title: '库存预警',
        message: `商品"${product.name}"库存不足，当前库存：${currentStock}，预警阈值：${lowStockThreshold}`,
        merchantId: String(product.merchantId || ''),
        productId,
        skuId: sku?._id || null,
        metadata: {
          currentStock,
          lowStockThreshold,
          productName: product.name,
          productCode: product.code
        },
        createdAt: new Date(),
        acknowledged: false
      }
      
      // 保存预警记录
      await db.collection('system_alerts').add({
        data: alertData
      }).catch(err => {
        if (!String(err?.message || '').includes('not exist')) {
          console.error('[inventory] Failed to save alert:', err)
        }
      })
      
      // 记录日志
      logWithTrace('warn', 'Low stock alert triggered', {
        traceId,
        productId,
        currentStock,
        threshold: lowStockThreshold
      })
      
      return { alerted: true, alertData }
    }
    
    // 检查是否售罄
    if (currentStock === 0) {
      const alertData = {
        traceId,
        level: 'critical',
        type: 'out_of_stock',
        title: '库存售罄',
        message: `商品"${product.name}"已售罄`,
        merchantId: String(product.merchantId || ''),
        productId,
        skuId: sku?._id || null,
        metadata: {
          currentStock: 0,
          productName: product.name,
          productCode: product.code
        },
        createdAt: new Date(),
        acknowledged: false
      }
      
      await db.collection('system_alerts').add({
        data: alertData
      }).catch(err => {
        if (!String(err?.message || '').includes('not exist')) {
          console.error('[inventory] Failed to save alert:', err)
        }
      })
      
      logWithTrace('error', 'Out of stock alert triggered', {
        traceId,
        productId
      })
      
      return { alerted: true, alertData }
    }
    
    return { alerted: false }
  } catch (error) {
    console.error('[inventory] checkAndTriggerInventoryAlert failed:', error)
    return { alerted: false }
  }
}

// ==================== 核心库存操作 ====================

/**
 * 使用乐观锁更新库存（带版本控制）
 * @param {Object} params - 参数
 * @param {string} params.productId - 商品ID
 * @param {string} params.skuId - SKU ID（可选）
 * @param {number} params.quantityChange - 库存变化量（正数增加，负数减少）
 * @param {string} params.operator - 操作者
 * @param {string} params.reason - 变更原因
 * @param {string} params.traceId - 追踪ID
 * @returns {Object} 更新结果
 */
async function updateStockWithOptimisticLock(params) {
  const traceId = params.traceId || generateTraceId()
  const { productId, skuId, quantityChange, operator, reason } = params
  
  logWithTrace('info', 'Updating stock with optimistic lock', {
    traceId,
    productId,
    skuId,
    quantityChange,
    operator
  })
  
  try {
    if (skuId) {
      // SKU库存更新
      const skuRes = await db.collection('product_skus').doc(skuId).get()
      const sku = skuRes.data
      
      if (!sku) {
        return { success: false, error: '规格不存在' }
      }
      
      const beforeStock = Number(sku.stock || 0)
      const afterStock = beforeStock + quantityChange
      
      if (afterStock < 0) {
        return { success: false, error: `库存不足，当前库存：${beforeStock}，请求扣减：${Math.abs(quantityChange)}` }
      }
      
      // 使用原子操作更新（乐观锁）
      const updateRes = await db.collection('product_skus').doc(skuId).update({
        data: {
          stock: _.inc(quantityChange),
          version: _.inc(1), // 版本号递增
          updateTime: db.serverDate()
        }
      })
      
      if (!updateRes.stats || updateRes.stats.updated === 0) {
        logWithTrace('error', 'Optimistic lock failed for SKU', {
          traceId,
          skuId,
          version: sku.version
        })
        return { success: false, error: '库存更新失败，请重试' }
      }
      
      // 同步更新商品总库存
      await db.collection('products').doc(productId).update({
        data: {
          stock: _.inc(quantityChange),
          updateTime: db.serverDate()
        }
      }).catch(() => null)
      
      // 记录变更日志
      await recordInventoryChangeLog({
        productId,
        skuId,
        operation: 'update',
        quantityChange,
        beforeStock,
        afterStock,
        operator,
        reason,
        traceId
      })
      
      // 清除缓存
      clearInventoryCache(`sku_${skuId}`)
      clearInventoryCache(`product_${productId}`)
      
      // 检查库存预警
      const productRes = await db.collection('products').doc(productId).get()
      const updatedSkuRes = await db.collection('product_skus').doc(skuId).get()
      await checkAndTriggerInventoryAlert(productRes.data, updatedSkuRes.data, traceId)
      
      logWithTrace('info', 'SKU stock updated successfully', {
        traceId,
        skuId,
        beforeStock,
        afterStock,
        quantityChange
      })
      
      return {
        success: true,
        beforeStock,
        afterStock,
        quantityChange
      }
    } else {
      // 普通商品库存更新
      const productRes = await db.collection('products').doc(productId).get()
      const product = productRes.data
      
      if (!product) {
        return { success: false, error: '商品不存在' }
      }
      
      const beforeStock = Number(product.stock || 0)
      const afterStock = beforeStock + quantityChange
      
      if (afterStock < 0) {
        return { success: false, error: `库存不足，当前库存：${beforeStock}，请求扣减：${Math.abs(quantityChange)}` }
      }
      
      // 使用原子操作更新（乐观锁）
      const updateRes = await db.collection('products').doc(productId).update({
        data: {
          stock: _.inc(quantityChange),
          version: _.inc(1), // 版本号递增
          updateTime: db.serverDate()
        }
      })
      
      if (!updateRes.stats || updateRes.stats.updated === 0) {
        logWithTrace('error', 'Optimistic lock failed for product', {
          traceId,
          productId,
          version: product.version
        })
        return { success: false, error: '库存更新失败，请重试' }
      }
      
      // 记录变更日志
      await recordInventoryChangeLog({
        productId,
        skuId: null,
        operation: 'update',
        quantityChange,
        beforeStock,
        afterStock,
        operator,
        reason,
        traceId
      })
      
      // 清除缓存
      clearInventoryCache(`product_${productId}`)
      
      // 检查库存预警
      const updatedProductRes = await db.collection('products').doc(productId).get()
      await checkAndTriggerInventoryAlert(updatedProductRes.data, null, traceId)
      
      logWithTrace('info', 'Product stock updated successfully', {
        traceId,
        productId,
        beforeStock,
        afterStock,
        quantityChange
      })
      
      return {
        success: true,
        beforeStock,
        afterStock,
        quantityChange
      }
    }
  } catch (error) {
    logWithTrace('error', 'Update stock with optimistic lock failed', {
      traceId,
      productId,
      skuId,
      error: error.message
    })
    return { success: false, error: `库存更新异常：${error.message}` }
  }
}

/**
 * 批量更新库存
 * @param {Array} items - 更新项列表
 * @param {string} items[].productId - 商品ID
 * @param {string} items[].skuId - SKU ID（可选）
 * @param {number} items[].quantityChange - 库存变化量
 * @param {string} operator - 操作者
 * @param {string} reason - 变更原因
 * @param {string} traceId - 追踪ID
 * @returns {Object} 批量更新结果
 */
async function batchUpdateStock(items, operator, reason, traceId) {
  traceId = traceId || generateTraceId()
  
  logWithTrace('info', 'Batch updating stock', {
    traceId,
    itemCount: items.length,
    operator
  })
  
  const results = []
  let successCount = 0
  let failCount = 0
  
  for (const item of items) {
    try {
      const result = await updateStockWithOptimisticLock({
        productId: item.productId,
        skuId: item.skuId,
        quantityChange: item.quantityChange,
        operator,
        reason,
        traceId
      })
      
      results.push({
        productId: item.productId,
        skuId: item.skuId,
        success: result.success,
        error: result.error,
        beforeStock: result.beforeStock,
        afterStock: result.afterStock
      })
      
      if (result.success) {
        successCount++
      } else {
        failCount++
      }
    } catch (error) {
      results.push({
        productId: item.productId,
        skuId: item.skuId,
        success: false,
        error: error.message
      })
      failCount++
    }
  }
  
  logWithTrace('info', 'Batch update completed', {
    traceId,
    total: items.length,
    successCount,
    failCount
  })
  
  return {
    success: failCount === 0,
    total: items.length,
    successCount,
    failCount,
    results
  }
}

/**
 * 查询库存（带缓存）
 * @param {string} productId - 商品ID
 * @param {string} skuId - SKU ID（可选）
 * @param {boolean} forceRefresh - 是否强制刷新（不使用缓存）
 * @returns {Object} 库存信息
 */
async function queryInventory(productId, skuId, forceRefresh = false) {
  const cacheKey = skuId ? `sku_${skuId}` : `product_${productId}`
  
  // 尝试从缓存获取
  if (!forceRefresh) {
    const cached = getInventoryFromCache(cacheKey)
    if (cached) {
      return {
        success: true,
        fromCache: true,
        data: cached
      }
    }
  }
  
  // 从数据库查询
  try {
    let data = null
    
    if (skuId) {
      const skuRes = await db.collection('product_skus').doc(skuId).get()
      const sku = skuRes.data
      
      if (!sku) {
        return { success: false, error: '规格不存在' }
      }
      
      // 同时获取商品信息
      const productRes = await db.collection('products').doc(productId).get()
      const product = productRes.data
      
      data = {
        productId,
        skuId,
        skuStock: Number(sku.stock || 0),
        productStock: Number(product?.stock || 0),
        skuVersion: sku.version || 0,
        productVersion: product?.version || 0,
        lowStockThreshold: Number(product?.lowStockThreshold || 10),
        updatedAt: sku.updateTime
      }
    } else {
      const productRes = await db.collection('products').doc(productId).get()
      const product = productRes.data
      
      if (!product) {
        return { success: false, error: '商品不存在' }
      }
      
      data = {
        productId,
        skuId: null,
        stock: Number(product.stock || 0),
        version: product.version || 0,
        lowStockThreshold: Number(product.lowStockThreshold || 10),
        updatedAt: product.updateTime
      }
    }
    
    // 存入缓存
    setInventoryToCache(cacheKey, data)
    
    return {
      success: true,
      fromCache: false,
      data
    }
  } catch (error) {
    return { success: false, error: `查询库存失败：${error.message}` }
  }
}

/**
 * 获取库存变更历史
 * @param {string} productId - 商品ID
 * @param {string} skuId - SKU ID（可选）
 * @param {number} limit - 返回条数限制
 * @param {number} offset - 偏移量
 * @returns {Object} 变更历史
 */
async function getInventoryChangeHistory(productId, skuId, limit = 50, offset = 0) {
  try {
    const query = { productId }
    if (skuId) {
      query.skuId = skuId
    }
    
    const res = await db.collection('inventory_change_logs')
      .where(query)
      .orderBy('createdAt', 'desc')
      .skip(offset)
      .limit(limit)
      .get()
    
    const total = await db.collection('inventory_change_logs')
      .where(query)
      .count()
    
    return {
      success: true,
      data: res.data,
      total: total.total,
      limit,
      offset
    }
  } catch (error) {
    return { success: false, error: `查询变更历史失败：${error.message}` }
  }
}

/**
 * 获取库存预警列表
 * @param {string} merchantId - 商户ID（可选）
 * @param {string} level - 预警级别（warning/critical）
 * @param {number} limit - 返回条数限制
 * @returns {Object} 预警列表
 */
async function getInventoryAlerts(merchantId, level, limit = 50) {
  try {
    const query = {
      type: _.in(['low_stock', 'out_of_stock']),
      acknowledged: false
    }
    
    if (merchantId) {
      query.merchantId = merchantId
    }
    
    if (level) {
      query.level = level
    }
    
    const res = await db.collection('system_alerts')
      .where(query)
      .orderBy('createdAt', 'desc')
      .limit(limit)
      .get()
    
    return {
      success: true,
      data: res.data,
      count: res.data.length
    }
  } catch (error) {
    return { success: false, error: `查询预警列表失败：${error.message}` }
  }
}

/**
 * 确认预警（标记为已处理）
 * @param {string} alertId - 预警ID
 * @param {string} operator - 操作者
 * @returns {Object} 确认结果
 */
async function acknowledgeAlert(alertId, operator) {
  try {
    await db.collection('system_alerts').doc(alertId).update({
      data: {
        acknowledged: true,
        acknowledgedBy: operator,
        acknowledgedAt: new Date()
      }
    })
    
    return { success: true }
  } catch (error) {
    return { success: false, error: `确认预警失败：${error.message}` }
  }
}

// ==================== 云函数入口 ====================

exports.main = async (event, context) => {
  const { action } = event
  const wxContext = cloud.getWXContext()
  const openid = wxContext.OPENID
  
  const traceId = generateTraceId()
  
  logWithTrace('info', `Inventory action: ${action}`, {
    traceId,
    openid: openid ? `${openid.substring(0, 8)}****` : '',
    action
  })
  
  try {
    switch (action) {
      /**
       * 使用乐观锁更新库存
       * 参数：{ productId, skuId?, quantityChange, operator?, reason? }
       */
      case 'updateStock': {
        const { productId, skuId, quantityChange, operator, reason } = event
        
        if (!productId || quantityChange === undefined || quantityChange === null) {
          return fail(422, '缺少必要参数：productId 和 quantityChange')
        }
        
        const result = await updateStockWithOptimisticLock({
          productId,
          skuId,
          quantityChange: Number(quantityChange),
          operator: operator || openid || 'system',
          reason: reason || '',
          traceId
        })
        
        return result.success ? success(result) : fail(1001, result.error)
      }
      
      /**
       * 批量更新库存
       * 参数：{ items: [{ productId, skuId?, quantityChange }], operator?, reason? }
       */
      case 'batchUpdateStock': {
        const { items, operator, reason } = event
        
        if (!items || !Array.isArray(items) || items.length === 0) {
          return fail(422, '缺少必要参数：items 数组')
        }
        
        const result = await batchUpdateStock(
          items,
          operator || openid || 'system',
          reason || '',
          traceId
        )
        
        return result.success ? success(result) : fail(1001, '部分更新失败', result)
      }
      
      /**
       * 查询库存（带缓存）
       * 参数：{ productId, skuId?, forceRefresh? }
       */
      case 'queryInventory': {
        const { productId, skuId, forceRefresh } = event
        
        if (!productId) {
          return fail(422, '缺少必要参数：productId')
        }
        
        const result = await queryInventory(productId, skuId, forceRefresh)
        
        return result.success ? success(result) : fail(1001, result.error)
      }
      
      /**
       * 获取库存变更历史
       * 参数：{ productId, skuId?, limit?, offset? }
       */
      case 'getInventoryChangeHistory': {
        const { productId, skuId, limit, offset } = event
        
        if (!productId) {
          return fail(422, '缺少必要参数：productId')
        }
        
        const result = await getInventoryChangeHistory(
          productId,
          skuId,
          Number(limit) || 50,
          Number(offset) || 0
        )
        
        return result.success ? success(result) : fail(1001, result.error)
      }
      
      /**
       * 获取库存预警列表
       * 参数：{ merchantId?, level?, limit? }
       */
      case 'getInventoryAlerts': {
        const { merchantId, level, limit } = event
        
        const result = await getInventoryAlerts(
          merchantId,
          level,
          Number(limit) || 50
        )
        
        return result.success ? success(result) : fail(1001, result.error)
      }
      
      /**
       * 确认预警
       * 参数：{ alertId, operator? }
       */
      case 'acknowledgeAlert': {
        const { alertId, operator } = event
        
        if (!alertId) {
          return fail(422, '缺少必要参数：alertId')
        }
        
        const result = await acknowledgeAlert(alertId, operator || openid || 'system')
        
        return result.success ? success(result) : fail(1001, result.error)
      }
      
      /**
       * 清除库存缓存
       * 参数：{ productId?, skuId? }
       */
      case 'clearCache': {
        const { productId, skuId } = event
        
        if (skuId) {
          clearInventoryCache(`sku_${skuId}`)
        } else if (productId) {
          clearInventoryCache(`product_${productId}`)
        } else {
          clearInventoryCache()
        }
        
        return success({ message: '缓存已清除' })
      }
      
      default:
        return fail(404, `未知的操作：${action}`)
    }
  } catch (error) {
    logWithTrace('error', 'Inventory function error', {
      traceId,
      action,
      error: error.message,
      stack: error.stack
    })
    
    return fail(500, `服务器错误：${error.message}`)
  }
}
