# 退款服务云函数

企业级标准实现的退款闭环功能，支持用户申请退款、商户审核退款、执行退款等完整流程。

## 功能特性

### ✅ 已实现
- 用户申请退款（全额/部分）
- 商户审核退款（通过/驳回）
- 商户执行退款（调用微信支付API）
- 退款状态查询
- 完整的审计日志

###  安全特性
- **幂等性保证**：防止重复提交
- **权限校验**：用户只能操作自己的订单，商户只能操作自己商户的订单
- **状态校验**：严格的状态机流转控制
- **事务处理**：保证数据一致性
- **审计日志**：所有操作可追溯

## API 接口

### 1. 用户申请退款

**Action**: `applyRefund` 或 `createRefundApply`

**请求参数**:
```javascript
{
  action: 'applyRefund',
  orderId: '订单ID',
  reason: '退款原因',
  refundAmountFen: 退款金额（分，可选，默认全额）
}
```

**返回示例**:
```javascript
{
  code: 0,
  message: 'success',
  data: {
    orderId: 'xxx',
    orderNo: 'HY20260428001',
    refundApplyStatus: 'pending_review',
    requestedAmount: 10000,
    message: '退款申请已提交，等待商户审核'
  },
  traceId: 'trace_xxx'
}
```

**错误码**:
- `4001`: 订单状态不允许退款
- `4002`: 退款金额超出可退金额
- `4003`: 已有待审核的退款申请（幂等）
- `403`: 无权操作该订单

---

### 2. 商户审核退款

**Action**: `reviewRefund` 或 `merchantReviewRefund`

**请求参数**:
```javascript
{
  action: 'reviewRefund',
  orderId: '订单ID',
  merchantId: '商户ID',
  approved: true,  // true=通过，false=驳回
  rejectReason: '驳回原因（驳回时必填）'
}
```

**返回示例**:
```javascript
{
  code: 0,
  message: 'success',
  data: {
    orderId: 'xxx',
    orderNo: 'HY20260428001',
    refundApplyStatus: 'approved',
    message: '退款审核已通过，请执行退款'
  },
  traceId: 'trace_xxx'
}
```

**错误码**:
- `4005`: 退款申请不在待审核状态
- `4005`: 退款已审核（幂等）
- `422`: 驳回原因不能为空

---

### 3. 执行退款

**Action**: `executeRefund`

**请求参数**:
```javascript
{
  action: 'executeRefund',
  orderId: '订单ID',
  merchantId: '商户ID'
}
```

**返回示例**:
```javascript
{
  code: 0,
  message: 'success',
  data: {
    orderId: 'xxx',
    orderNo: 'HY20260428001',
    paymentStatus: 'refund_processing',
    refundAmount: 10000,
    message: '退款执行成功'
  },
  traceId: 'trace_xxx'
}
```

**错误码**:
- `4006`: 退款申请未审核通过
- `4006`: 退款已执行（幂等）
- `4007`: 退款执行失败

---

### 4. 查询退款状态

**Action**: `getRefundStatus`

**请求参数**:
```javascript
{
  action: 'getRefundStatus',
  orderId: '订单ID'
}
```

**返回示例**:
```javascript
{
  code: 0,
  message: 'success',
  data: {
    orderId: 'xxx',
    orderNo: 'HY20260428001',
    refundApplyStatus: 'approved',
    refundRequestedAmount: 10000,
    refundAmount: 0,
    refundReason: '商品质量问题',
    refundApplyTime: '2026-04-28T10:00:00.000Z',
    refundReviewTime: '2026-04-28T11:00:00.000Z',
    refundTime: null,
    paymentStatus: 'paid'
  },
  traceId: 'trace_xxx'
}
```

## 状态机

### 退款申请状态流转

```
无退款(none)
    ↓ 用户申请退款
待审核(pending_review)
    ↓ 商户审核通过
审核通过(approved)
    ↓ 执行退款
处理中(processing)
    ↓ 微信退款成功
退款成功(success)

或者：
待审核(pending_review)
    ↓ 商户审核驳回
已驳回(rejected)
```

### 订单支付状态流转

```
待支付(unpaid)
    ↓ 支付成功
已支付(paid)
    ↓ 用户申请退款
已支付(paid) + 退款待审核(pending_review)
    ↓ 商户审核通过
已支付(paid) + 退款已审核(approved)
    ↓ 执行退款
退款处理中(refund_processing)
    ↓ 微信退款成功
已退款(refunded)

部分退款流程：
已支付(paid)
    ↓ 部分退款成功
部分退款(partial_refunded)
    ↓ 再次申请退款
...
```

## 部署步骤

### 1. 上传云函数

```bash
# 在微信开发者工具中
1. 右键 cloud/functions/refund 文件夹
2. 选择"上传并部署：云端安装依赖"
3. 等待上传完成
```

### 2. 测试接口

在云开发控制台测试以下场景：

**场景1: 用户申请退款**
```javascript
{
  "action": "applyRefund",
  "orderId": "测试订单ID",
  "reason": "商品质量问题",
  "refundAmountFen": 10000
}
```

**场景2: 商户审核通过**
```javascript
{
  "action": "reviewRefund",
  "orderId": "测试订单ID",
  "merchantId": "测试商户ID",
  "approved": true
}
```

**场景3: 商户执行退款**
```javascript
{
  "action": "executeRefund",
  "orderId": "测试订单ID",
  "merchantId": "测试商户ID"
}
```

### 3. 验证日志

查看云函数日志，确认：
- traceId 全链路追踪正常
- 操作日志记录完整
- 无错误信息

## 安全验证清单

### ✅ 幂等性验证
- [ ] 用户重复申请退款被拒绝
- [ ] 商户重复审核退款被拒绝
- [ ] 重复执行退款被拒绝

### ✅ 权限验证
- [ ] 用户无法申请他人订单退款
- [ ] 商户无法审核其他商户订单
- [ ] 未登录用户无法操作

### ✅ 状态校验
- [ ] 未支付订单无法申请退款
- [ ] 非待审核状态无法审核
- [ ] 非审核通过状态无法执行

### ✅ 金额校验
- [ ] 退款金额不能为0
- [ ] 退款金额不能超过订单总额
- [ ] 部分退款累计不超过订单总额

### ✅ 事务验证
- [ ] 并发申请退款不会超付
- [ ] 网络异常数据不丢失
- [ ] 操作日志和订单状态一致

## 常见问题

### Q1: 退款申请提交后状态一直是pending_review？
**A**: 这是正常状态，等待商户审核即可。商户可以在订单详情页看到待审核的退款申请。

### Q2: 执行退款失败怎么办？
**A**: 检查以下几点：
1. 商户号余额是否充足
2. 微信支付配置是否正确
3. 查看云函数日志中的详细错误信息
4. 确认订单状态是 approved

### Q3: 如何查询退款记录？
**A**: 使用 `getRefundStatus` 接口，或者在微信商户平台查看退款流水。

### Q4: 部分退款如何实现？
**A**: 在申请退款时传入 `refundAmountFen` 参数，小于订单总额即可实现部分退款。支持多次部分退款，但累计金额不能超过订单总额。

## 性能优化建议

1. **缓存退款状态**：前端缓存退款状态，减少不必要的查询
2. **异步通知**：退款成功后通过模板消息通知用户
3. **批量处理**：商户端支持批量审核退款申请
4. **日志分级**：生产环境只记录 WARN 以上级别日志

## 后续优化方向

### 短期优化
- [ ] 退款原因模板化（质量问题/发货慢/其他）
- [ ] 退款金额快捷选择（全额/50%/自定义）
- [ ] 退款进度实时推送

### 中期优化
- [ ] 自动退款规则（24小时未发货自动退款）
- [ ] 退款统计分析（退款率/退款原因分布）
- [ ] 退款纠纷处理（仲裁机制）

### 长期优化
- [ ] 智能退款（AI判断退款合理性）
- [ ] 退款保险（减少商户损失）
- [ ] 退款信用体系（用户退款行为评分）

## 更新日志

### v1.0.0 (2026-04-28)
- ✅ 实现用户申请退款功能
- ✅ 实现商户审核退款功能
- ✅ 实现商户执行退款功能
- ✅ 实现退款状态查询功能
- ✅ 企业级安全加固（幂等性/鉴权/状态校验/事务/审计日志）
- ✅ 完整的状态机设计
- ✅ 详细的API文档

## 许可证

本项目采用 MIT 许可证。
