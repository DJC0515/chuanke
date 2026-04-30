# 库存管理模块

## 概述

库存管理模块提供完整的库存管理功能，包括：
- ✅ 使用乐观锁防止并发问题
- ✅ 支持库存预警（低于阈值时告警）
- ✅ 记录所有库存变更日志
- ✅ 支持批量操作
- ✅ 支持库存缓存，提高查询性能

## 数据库集合

### 1. inventory_change_logs（库存变更日志）

记录所有库存变更操作的详细日志。

**字段说明：**
```javascript
{
  productId: String,          // 商品ID
  skuId: String | null,       // SKU ID（可选）
  operation: String,          // 操作类型：lock/release/update/batch_update
  quantityChange: Number,     // 库存变化量（正数增加，负数减少）
  beforeStock: Number,        // 变更前库存
  afterStock: Number,         // 变更后库存
  operator: String,           // 操作者
  reason: String,             // 变更原因
  traceId: String,            // 追踪ID
  metadata: Object,           // 额外元数据
  createdAt: Date             // 创建时间
}
```

### 2. system_alerts（系统预警）

存储库存预警信息。

**预警类型：**
- `low_stock`: 库存不足预警
- `out_of_stock`: 库存售罄预警

**字段说明：**
```javascript
{
  traceId: String,            // 追踪ID
  level: String,              // 预警级别：warning/critical
  type: String,               // 预警类型：low_stock/out_of_stock
  title: String,              // 预警标题
  message: String,            // 预警消息
  merchantId: String,         // 商户ID
  productId: String,          // 商品ID
  skuId: String | null,       // SKU ID（可选）
  metadata: Object,           // 元数据（包含当前库存、阈值等）
  createdAt: Date,            // 创建时间
  acknowledged: Boolean,      // 是否已确认
  acknowledgedBy: String,     // 确认人
  acknowledgedAt: Date        // 确认时间
}
```

### 3. products / product_skus（商品和SKU）

新增字段：
- `version`: Number - 版本号（用于乐观锁）
- `lowStockThreshold`: Number - 低库存预警阈值（默认10）

## API 接口

### 1. updateStock - 更新库存

使用乐观锁更新单个商品/SKU的库存。

**请求参数：**
```javascript
{
  action: 'updateStock',
  productId: String,          // 商品ID（必填）
  skuId: String,              // SKU ID（可选）
  quantityChange: Number,     // 库存变化量（必填，正数增加，负数减少）
  operator: String,           // 操作者（可选，默认为openid）
  reason: String              // 变更原因（可选）
}
```

**返回结果：**
```javascript
{
  code: 0,                    // 0表示成功
  message: 'success',
  data: {
    success: true,
    beforeStock: 100,         // 变更前库存
    afterStock: 95,           // 变更后库存
    quantityChange: -5        // 变化量
  }
}
```

**示例：**
```javascript
// 扣减库存
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'updateStock',
    productId: 'product_123',
    skuId: 'sku_456',
    quantityChange: -5,
    operator: 'admin',
    reason: '订单创建锁定库存'
  }
})

// 增加库存
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'updateStock',
    productId: 'product_123',
    quantityChange: 10,
    operator: 'admin',
    reason: '库存补货'
  }
})
```

### 2. batchUpdateStock - 批量更新库存

批量更新多个商品/SKU的库存。

**请求参数：**
```javascript
{
  action: 'batchUpdateStock',
  items: [                    // 更新项列表（必填）
    {
      productId: String,
      skuId: String,          // 可选
      quantityChange: Number
    },
    // ...更多项
  ],
  operator: String,           // 操作者（可选）
  reason: String              // 变更原因（可选）
}
```

**返回结果：**
```javascript
{
  code: 0,
  message: 'success',
  data: {
    success: true,            // 全部成功才为true
    total: 3,                 // 总数量
    successCount: 3,          // 成功数量
    failCount: 0,             // 失败数量
    results: [                // 每项的结果
      {
        productId: 'product_1',
        skuId: 'sku_1',
        success: true,
        beforeStock: 100,
        afterStock: 95
      },
      // ...更多结果
    ]
  }
}
```

**示例：**
```javascript
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'batchUpdateStock',
    items: [
      { productId: 'p1', skuId: 's1', quantityChange: -2 },
      { productId: 'p2', quantityChange: -1 },
      { productId: 'p3', skuId: 's3', quantityChange: -3 }
    ],
    operator: 'order_system',
    reason: '批量订单处理'
  }
})
```

### 3. queryInventory - 查询库存

查询商品/SKU的库存信息（带缓存）。

**请求参数：**
```javascript
{
  action: 'queryInventory',
  productId: String,          // 商品ID（必填）
  skuId: String,              // SKU ID（可选）
  forceRefresh: Boolean       // 是否强制刷新（可选，默认false）
}
```

**返回结果：**
```javascript
{
  code: 0,
  message: 'success',
  data: {
    success: true,
    fromCache: false,         // 是否来自缓存
    data: {
      productId: 'product_123',
      skuId: 'sku_456',       // 如果查询SKU
      skuStock: 50,           // SKU库存
      productStock: 100,      // 商品总库存
      skuVersion: 5,          // SKU版本号
      productVersion: 10,     // 商品版本号
      lowStockThreshold: 10,  // 预警阈值
      updatedAt: Date         // 更新时间
    }
  }
}
```

**示例：**
```javascript
// 查询商品库存
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'queryInventory',
    productId: 'product_123'
  }
})

// 查询SKU库存
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'queryInventory',
    productId: 'product_123',
    skuId: 'sku_456'
  }
})

// 强制刷新（不使用缓存）
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'queryInventory',
    productId: 'product_123',
    forceRefresh: true
  }
})
```

### 4. getInventoryChangeHistory - 获取库存变更历史

查询商品/SKU的库存变更历史记录。

**请求参数：**
```javascript
{
  action: 'getInventoryChangeHistory',
  productId: String,          // 商品ID（必填）
  skuId: String,              // SKU ID（可选）
  limit: Number,              // 返回条数（可选，默认50）
  offset: Number              // 偏移量（可选，默认0）
}
```

**返回结果：**
```javascript
{
  code: 0,
  message: 'success',
  data: {
    success: true,
    data: [...],              // 变更日志列表
    total: 100,               // 总条数
    limit: 50,
    offset: 0
  }
}
```

**示例：**
```javascript
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'getInventoryChangeHistory',
    productId: 'product_123',
    skuId: 'sku_456',
    limit: 20,
    offset: 0
  }
})
```

### 5. getInventoryAlerts - 获取库存预警列表

查询库存预警信息。

**请求参数：**
```javascript
{
  action: 'getInventoryAlerts',
  merchantId: String,         // 商户ID（可选）
  level: String,              // 预警级别：warning/critical（可选）
  limit: Number               // 返回条数（可选，默认50）
}
```

**返回结果：**
```javascript
{
  code: 0,
  message: 'success',
  data: {
    success: true,
    data: [...],              // 预警列表
    count: 5                  // 预警数量
  }
}
```

**示例：**
```javascript
// 获取所有未处理的预警
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'getInventoryAlerts',
    limit: 20
  }
})

// 获取指定商户的严重预警
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'getInventoryAlerts',
    merchantId: 'merchant_123',
    level: 'critical',
    limit: 10
  }
})
```

### 6. acknowledgeAlert - 确认预警

标记预警为已处理。

**请求参数：**
```javascript
{
  action: 'acknowledgeAlert',
  alertId: String,            // 预警ID（必填）
  operator: String            // 操作者（可选）
}
```

**返回结果：**
```javascript
{
  code: 0,
  message: 'success',
  data: {
    success: true
  }
}
```

**示例：**
```javascript
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'acknowledgeAlert',
    alertId: 'alert_123',
    operator: 'admin'
  }
})
```

### 7. clearCache - 清除库存缓存

清除库存缓存数据。

**请求参数：**
```javascript
{
  action: 'clearCache',
  productId: String,          // 商品ID（可选）
  skuId: String               // SKU ID（可选，优先级更高）
}
```

**返回结果：**
```javascript
{
  code: 0,
  message: 'success',
  data: {
    message: '缓存已清除'
  }
}
```

**示例：**
```javascript
// 清除指定SKU的缓存
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'clearCache',
    skuId: 'sku_456'
  }
})

// 清除指定商品的缓存
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'clearCache',
    productId: 'product_123'
  }
})

// 清除所有缓存
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'clearCache'
  }
})
```

## 核心特性

### 1. 乐观锁机制

所有库存更新操作都使用版本号控制，确保并发安全：

```javascript
// 数据库更新时自动递增版本号
await db.collection('products').doc(productId).update({
  data: {
    stock: _.inc(quantityChange),
    version: _.inc(1),  // 版本号递增
    updateTime: db.serverDate()
  }
})
```

如果更新失败（`updated === 0`），说明有其他操作同时修改了库存，需要重试。

### 2. 库存缓存

使用内存缓存提高查询性能：
- 缓存有效期：60秒
- 最大缓存条目：1000条
- 缓存键格式：`product_${productId}` 或 `sku_${skuId}`

缓存策略：
- 查询时优先从缓存读取
- 更新时自动清除相关缓存
- 支持手动清除缓存

### 3. 库存预警

自动检测库存状态并触发预警：

**预警条件：**
- 库存 ≤ 预警阈值且 > 0：触发 `low_stock` 预警（warning级别）
- 库存 = 0：触发 `out_of_stock` 预警（critical级别）

**预警配置：**
在商品表中设置 `lowStockThreshold` 字段（默认10）：

```javascript
await db.collection('products').doc(productId).update({
  data: {
    lowStockThreshold: 20  // 设置预警阈值为20
  }
})
```

### 4. 变更日志

所有库存变更都会记录详细日志，包括：
- 操作前后的库存值
- 操作者和原因
- 追踪ID（便于全链路追踪）
- 额外元数据

### 5. 批量操作

支持一次性更新多个商品/SKU的库存：
- 逐项处理，部分失败不影响其他项
- 返回详细的成功/失败统计
- 适用于批量订单处理、库存盘点等场景

## 最佳实践

### 1. 订单创建时的库存锁定

```javascript
// 在订单创建云函数中
const lockResult = await inventoryModule.main({
  action: 'updateStock',
  productId,
  skuId,
  quantityChange: -quantity,  // 负数表示扣减
  operator: 'order_system',
  reason: `订单创建锁定库存，数量：${quantity}`,
  traceId
}, {})

if (lockResult.code !== 0) {
  return fail(1001, lockResult.message)
}
```

### 2. 订单取消时的库存释放

```javascript
// 在订单取消云函数中
await inventoryModule.main({
  action: 'updateStock',
  productId,
  skuId,
  quantityChange: quantity,   // 正数表示增加
  operator: 'order_system',
  reason: `订单取消释放库存，数量：${quantity}`,
  traceId
}, {})
```

### 3. 库存补货

```javascript
// 商户补货时
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'updateStock',
    productId: 'product_123',
    quantityChange: 50,
    operator: 'merchant_admin',
    reason: '库存补货'
  }
})
```

### 4. 监控库存预警

定期查询未处理的预警：

```javascript
// 定时任务或商户后台
const result = await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'getInventoryAlerts',
    merchantId: currentMerchantId,
    limit: 50
  }
})

// 显示预警列表给商户
result.data.data.forEach(alert => {
  console.log(`${alert.title}: ${alert.message}`)
})
```

### 5. 处理预警

商户确认预警后：

```javascript
await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'acknowledgeAlert',
    alertId: alert._id,
    operator: currentUserId
  }
})
```

## 注意事项

1. **并发控制**：所有库存更新都使用乐观锁，如果更新失败请重试
2. **缓存一致性**：更新库存后会自动清除缓存，无需手动处理
3. **预警阈值**：建议根据商品销售速度设置合理的预警阈值
4. **日志查询**：通过traceId可以追踪完整的库存变更链路
5. **批量操作**：批量更新时注意检查每项的成功状态

## 故障排查

### 问题1：库存更新失败

**可能原因：**
- 并发冲突（乐观锁失败）
- 库存不足
- 商品/SKU不存在

**解决方案：**
- 检查返回的错误信息
- 实现重试机制（最多3次）
- 确认商品/SKU存在且有足够库存

### 问题2：缓存不一致

**症状：**
- 查询到的库存与实际不符

**解决方案：**
```javascript
// 强制刷新缓存
await cloud.callFunction({
  name: 'inventory',
  data: {
    action: 'queryInventory',
    productId: 'product_123',
    forceRefresh: true
  }
})
```

### 问题3：预警未触发

**可能原因：**
- 未设置预警阈值
- 预警阈值设置过高

**解决方案：**
```javascript
// 检查商品的预警阈值
const product = await db.collection('products').doc(productId).get()
console.log('lowStockThreshold:', product.data.lowStockThreshold)

// 设置合理的阈值
await db.collection('products').doc(productId).update({
  data: {
    lowStockThreshold: 20
  }
})
```

## 性能优化建议

1. **合理使用缓存**：高频查询的场景充分利用缓存
2. **批量操作**：多个库存更新尽量使用批量接口
3. **分页查询**：查询变更历史时使用分页
4. **定期清理**：定期清理过期的预警记录
5. **监控性能**：关注库存操作的响应时间

## 版本历史

- v1.0.0 (2026-04-28): 初始版本
  - 实现乐观锁机制
  - 支持库存预警
  - 记录变更日志
  - 支持批量操作
  - 实现库存缓存
