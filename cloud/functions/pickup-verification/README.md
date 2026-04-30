# 取货核销管理 API 文档

## 概述

取货核销管理云函数提供完整的订单取货核销功能，包括核销码验证、在线核销、离线核销同步、核销日志查询等。

### 特性

- ✅ 验证取货码有效性（过期、已使用检查）
- ✅ 验证取货门店权限
- ✅ 记录完整核销日志（时间、店员、地点）
- ✅ 支持离线核销，网络恢复后同步
- ✅ 支持扫码核销和手动输入核销
- ✅ 取货码有效期24小时
- ✅ 防重复核销（事务保证）
- ✅ 防篡改验证
- ✅ 操作日志可追溯

---

## API 接口

### 1. validatePickupCode - 验证取货码

验证取货码是否有效，返回订单信息供确认。

**请求参数：**

```json
{
  "action": "validatePickupCode",
  "pickupCode": "123456",
  "merchantId": "merchant_001"
}
```

**返回结果：**

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "orderId": "order_xxx",
    "orderNo": "HY202604280001",
    "status": "pending_pickup",
    "pickupCode": "123456",
    "totalAmount": 9900,
    "items": [...],
    "pickupDeadlineAt": "2026-04-29T10:00:00.000Z",
    "canVerify": true,
    "message": "核销码有效，请确认后执行核销"
  },
  "traceId": "pickup_xxx_xxx"
}
```

**错误码：**

| 错误码 | 说明 |
|-------|------|
| 422 | 参数错误 |
| 404 | 未找到匹配的订单 |
| 1001 | 核销码无效（过期/已使用/不匹配） |
| 403 | 无权核销该订单 |

---

### 2. verifyPickup - 执行在线核销

执行订单核销操作，使用事务确保原子性。

**请求参数：**

```json
{
  "action": "verifyPickup",
  "orderId": "order_xxx",
  "pickupCode": "123456",
  "merchantId": "merchant_001",
  "location": {
    "latitude": 39.9042,
    "longitude": 116.4074,
    "address": "北京市朝阳区xxx路xxx号"
  }
}
```

**返回结果：**

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "orderId": "order_xxx",
    "orderNo": "HY202604280001",
    "status": "completed",
    "pickupTime": "2026-04-28T10:30:00.000Z",
    "message": "核销成功"
  },
  "traceId": "pickup_xxx_xxx"
}
```

**错误码：**

| 错误码 | 说明 |
|-------|------|
| 422 | 参数错误 |
| 404 | 订单不存在 |
| 1001 | 核销码无效 |
| 1002 | 重复核销/状态错误 |
| 403 | 无权核销 |
| 500 | 系统错误 |

---

### 3. syncOfflineVerification - 离线核销同步

网络恢复后同步离线核销记录。

**请求参数：**

```json
{
  "action": "syncOfflineVerification",
  "offlineRecords": [
    {
      "orderId": "order_xxx",
      "pickupCode": "123456",
      "merchantId": "merchant_001",
      "offlineVerifyTime": "2026-04-28T10:30:00.000Z",
      "location": {
        "latitude": 39.9042,
        "longitude": 116.4074,
        "address": "北京市朝阳区xxx路xxx号"
      },
      "operatorName": "张三"
    }
  ]
}
```

**返回结果：**

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "total": 5,
    "success": 4,
    "failed": 1,
    "results": [
      { "orderId": "order_001", "success": true },
      { "orderId": "order_002", "success": true }
    ],
    "errors": [
      { "orderId": "order_003", "error": "订单已被核销" }
    ]
  },
  "traceId": "pickup_xxx_xxx"
}
```

---

### 4. getVerificationLogs - 查询核销日志

查询核销操作日志。

**请求参数：**

```json
{
  "action": "getVerificationLogs",
  "merchantId": "merchant_001",
  "orderId": "order_xxx",  // 可选
  "page": 1,
  "pageSize": 20
}
```

**返回结果：**

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "list": [
      {
        "_id": "log_xxx",
        "orderId": "order_xxx",
        "orderNo": "HY202604280001",
        "merchantId": "merchant_001",
        "pickupCode": "123456",
        "operatorOpenid": "xxx",
        "operatorName": "张三",
        "verificationType": "online",
        "location": {
          "latitude": 39.9042,
          "longitude": 116.4074,
          "address": "北京市朝阳区xxx路xxx号"
        },
        "traceId": "pickup_xxx_xxx",
        "verifyTime": "2026-04-28T10:30:00.000Z",
        "syncStatus": "synced"
      }
    ],
    "total": 100,
    "page": 1,
    "pageSize": 20,
    "hasMore": true
  },
  "traceId": "pickup_xxx_xxx"
}
```

---

### 5. getPendingPickupOrders - 查询待核销订单

查询当前门店待核销的订单列表。

**请求参数：**

```json
{
  "action": "getPendingPickupOrders",
  "merchantId": "merchant_001",
  "page": 1,
  "pageSize": 10
}
```

**返回结果：**

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "list": [
      {
        "orderId": "order_xxx",
        "orderNo": "HY202604280001",
        "pickupCode": "123456",
        "totalAmount": 9900,
        "items": [...],
        "pickupReadyTime": "2026-04-28T09:00:00.000Z",
        "pickupDeadlineAt": "2026-04-29T09:00:00.000Z",
        "isExpired": false
      }
    ],
    "total": 50,
    "page": 1,
    "pageSize": 10,
    "hasMore": true
  },
  "traceId": "pickup_xxx_xxx"
}
```

---

## 数据库集合

### verification_logs（核销日志）

| 字段 | 类型 | 说明 |
|-----|------|------|
| _id | String | 日志ID |
| orderId | String | 订单ID |
| orderNo | String | 订单号 |
| merchantId | String | 商户ID |
| pickupCode | String | 核销码 |
| operatorOpenid | String | 操作员OpenID |
| operatorName | String | 操作员姓名 |
| verificationType | String | 核销类型：online/offline |
| location | Object | 核销地点 {latitude, longitude, address} |
| traceId | String | 追踪ID |
| verifyTime | Date | 核销时间 |
| syncStatus | String | 同步状态：pending/synced |
| syncTime | Date | 同步时间 |
| metadata | Object | 元数据 |

### orders（订单表 - 新增字段）

| 字段 | 类型 | 说明 |
|-----|------|------|
| pickupOperatorOpenid | String | 核销操作员OpenID |
| pickupLocation | Object | 核销地点 |
| isOfflineSync | Boolean | 是否离线同步 |
| verificationLogs | Array | 核销操作日志数组 |

---

## 安全机制

### 1. 取货码有效期

- 默认有效期：24小时
- 超时后需联系客服重置
- 过期时间记录在 `pickupDeadlineAt` 字段

### 2. 防重复核销

- 使用数据库事务确保原子性
- 核销前二次验证订单状态
- 核销码只能使用一次

### 3. 防篡改验证

- 核销码与订单绑定
- 验证商户权限
- 操作记录完整日志

### 4. 操作日志追溯

- 每次核销生成唯一 traceId
- 记录操作员、时间、地点
- 支持离线核销追溯

---

## 使用示例

### 示例1：扫码核销流程

```javascript
// 1. 扫码获取核销码
const scanResult = await wx.scanCode()
const pickupCode = parsePickupCode(scanResult.result)

// 2. 验证核销码
const validateRes = await call('pickup-verification', {
  action: 'validatePickupCode',
  pickupCode,
  merchantId: currentMerchantId
})

if (validateRes.code === 0) {
  // 3. 显示订单信息，等待确认
  showOrderConfirmDialog(validateRes.data)
}

// 4. 用户确认后执行核销
const verifyRes = await call('pickup-verification', {
  action: 'verifyPickup',
  orderId: validateRes.data.orderId,
  pickupCode,
  merchantId: currentMerchantId,
  location: currentLocation
})

if (verifyRes.code === 0) {
  wx.showToast({ title: '核销成功', icon: 'success' })
}
```

### 示例2：离线核销

```javascript
// 1. 离线核销时，先保存到本地存储
const offlineRecords = wx.getStorageSync('offline_verifications') || []
offlineRecords.push({
  orderId,
  pickupCode,
  merchantId,
  offlineVerifyTime: new Date().toISOString(),
  location: currentLocation,
  operatorName: '张三'
})
wx.setStorageSync('offline_verifications', offlineRecords)

// 2. 网络恢复后同步
wx.onNetworkStatusChange((res) => {
  if (res.isConnected) {
    syncOfflineVerifications()
  }
})

async function syncOfflineVerifications() {
  const records = wx.getStorageSync('offline_verifications') || []
  if (records.length === 0) return

  const syncRes = await call('pickup-verification', {
    action: 'syncOfflineVerification',
    offlineRecords: records
  })

  if (syncRes.code === 0) {
    // 清除已同步的记录
    wx.removeStorageSync('offline_verifications')
    wx.showToast({ title: `同步成功 ${syncRes.data.success} 条`, icon: 'success' })
  }
}
```

---

## 部署说明

1. 在微信开发者工具中右键 `cloud/functions/pickup-verification`
2. 选择"上传并部署：云端安装依赖"
3. 创建 `verification_logs` 数据库集合
4. 配置集合权限

---

## 注意事项

1. **离线核销限制**：离线核销记录应在24小时内同步，否则可能因核销码过期导致同步失败
2. **事务超时**：数据库事务默认超时为10秒，网络不佳时可能失败
3. **权限配置**：确保操作员有对应商户的核销权限
4. **日志清理**：建议定期清理30天前的核销日志

---

## 更新日志

### v1.0.0 (2026-04-28)

- 初始版本
- 支持在线核销和离线核销
- 完整的日志追溯机制
- 事务保证原子性
