# 微信支付联调冒烟报告

- 生成时间：2026-04-17 16:30:03
- 运行模式：dry-run
- 请求数：3

## 结果明细

### 1. 读取支付通知配置摘要

- 云函数：`payment`
- 模式：`dry-run`

请求参数：
```json
{
  "action": "getNotifyConfigSummary"
}
```

返回结果：
```json
null
```

### 2. 回放支付成功通知

- 云函数：`payment`
- 模式：`dry-run`

请求参数：
```json
{
  "action": "handleWechatPayNotify",
  "body": {
    "id": "EV-20260417-PAY-SUCCESS-001",
    "create_time": "2026-04-17T10:00:00+08:00",
    "event_type": "TRANSACTION.SUCCESS",
    "resource_type": "encrypt-resource",
    "summary": "支付成功",
    "plaintext": {
      "mchid": "1900000001",
      "sp_mchid": "1900000001",
      "sub_mchid": "1900009999",
      "appid": "wx1234567890abcdef",
      "out_trade_no": "HY202604170001",
      "transaction_id": "4200002404202604170000000001",
      "trade_state": "SUCCESS",
      "success_time": "2026-04-17T10:00:01+08:00",
      "amount": {
        "total": 100,
        "payer_total": 100,
        "currency": "CNY",
        "payer_currency": "CNY"
      },
      "payer": {
        "sp_openid": "oUpF8uMuAJO_M2pxb1Q9zNjWeS6o"
      }
    }
  },
  "headers": {
    "Wechatpay-Timestamp": "1713340800",
    "Wechatpay-Nonce": "manual-smoke-check",
    "Wechatpay-Serial": "YOUR_PLATFORM_SERIAL",
    "Wechatpay-Signature": "YOUR_SIGNATURE_BASE64"
  }
}
```

返回结果：
```json
null
```

### 3. 回放退款成功通知

- 云函数：`payment`
- 模式：`dry-run`

请求参数：
```json
{
  "action": "handleWechatPayNotify",
  "body": {
    "id": "EV-20260417-REFUND-SUCCESS-001",
    "create_time": "2026-04-17T10:10:00+08:00",
    "event_type": "REFUND.SUCCESS",
    "resource_type": "encrypt-resource",
    "summary": "退款成功",
    "plaintext": {
      "refund_id": "5030070950202604170000000001",
      "out_refund_no": "RFO202604170001",
      "out_trade_no": "HY202604170001",
      "transaction_id": "4200002404202604170000000001",
      "refund_status": "SUCCESS",
      "success_time": "2026-04-17T10:10:01+08:00",
      "amount": {
        "total": 100,
        "refund": 100,
        "payer_total": 100,
        "payer_refund": 100,
        "currency": "CNY"
      }
    }
  },
  "headers": {
    "Wechatpay-Timestamp": "1713340800",
    "Wechatpay-Nonce": "manual-smoke-check",
    "Wechatpay-Serial": "YOUR_PLATFORM_SERIAL",
    "Wechatpay-Signature": "YOUR_SIGNATURE_BASE64"
  }
}
```

返回结果：
```json
null
```

## 备注

- dry-run 仅用于生成推荐请求，不会触发真实云函数。
- live 模式需提供 CLOUD_INVOKER。
- 生产联调时，请替换为真实微信回调请求头（签名/时间戳/随机串）。
