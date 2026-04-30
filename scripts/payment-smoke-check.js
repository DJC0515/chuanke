/**
 * 微信支付联调冒烟脚本（支持 dry-run / 可选真实调用）。
 *
 * 默认模式（dry-run）：
 * - 读取通知样例
 * - 生成 3 个推荐调用请求
 * - 输出一份本地报告（tests/manual/payment-smoke-report.md）
 *
 * 真实调用模式：
 * - 通过环境变量 CLOUD_INVOKER 指定调用器模块路径
 * - 该模块需导出：async function invoke(functionName, data)
 *
 * 用法示例：
 * 1) dry-run（默认）：
 *    node scripts/payment-smoke-check.js
 *
 * 2) 指定输出路径：
 *    node scripts/payment-smoke-check.js --out tests/manual/my-report.md
 *
 * 3) 真实调用（需要先准备调用器）：
 *    set CLOUD_INVOKER=./scripts/payment-cloud-invoker.js
 *    node scripts/payment-smoke-check.js --live
 */
const fs = require('fs')
const path = require('path')

function parseArgs(argv) {
  const args = { live: false, out: '' }
  for (let i = 2; i < argv.length; i += 1) {
    const token = String(argv[i] || '')
    if (token === '--live') args.live = true
    if (token === '--out') {
      args.out = String(argv[i + 1] || '').trim()
      i += 1
    }
  }
  return args
}

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  return JSON.parse(raw)
}

function nowLabel() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`
}

function buildHeadersStub() {
  return {
    'Wechatpay-Timestamp': '1713340800',
    'Wechatpay-Nonce': 'manual-smoke-check',
    'Wechatpay-Serial': 'YOUR_PLATFORM_SERIAL',
    'Wechatpay-Signature': 'YOUR_SIGNATURE_BASE64'
  }
}

async function loadInvoker(root) {
  const invokerPath = String(process.env.CLOUD_INVOKER || '').trim()
  if (!invokerPath) return null
  const abs = path.isAbsolute(invokerPath) ? invokerPath : path.join(root, invokerPath)
  if (!fs.existsSync(abs)) {
    throw new Error(`CLOUD_INVOKER 文件不存在: ${abs}`)
  }
  const mod = require(abs)
  const invoke = typeof mod === 'function' ? mod : mod.invoke
  if (typeof invoke !== 'function') {
    throw new Error(`CLOUD_INVOKER 必须导出 invoke 函数: ${abs}`)
  }
  return invoke
}

function buildRequests(payNotifyBody, refundNotifyBody) {
  const headers = buildHeadersStub()
  return [
    {
      title: '读取支付通知配置摘要',
      functionName: 'payment',
      data: {
        action: 'getNotifyConfigSummary'
      }
    },
    {
      title: '回放支付成功通知',
      functionName: 'payment',
      data: {
        action: 'handleWechatPayNotify',
        body: payNotifyBody,
        headers
      }
    },
    {
      title: '回放退款成功通知',
      functionName: 'payment',
      data: {
        action: 'handleWechatPayNotify',
        body: refundNotifyBody,
        headers
      }
    }
  ]
}

function toMdCode(v) {
  return `\`\`\`json\n${JSON.stringify(v, null, 2)}\n\`\`\``
}

async function run() {
  const root = path.join(__dirname, '..')
  const args = parseArgs(process.argv)
  const reportPath = args.out
    ? path.join(root, args.out)
    : path.join(root, 'tests', 'manual', 'payment-smoke-report.md')

  const payNotify = readJson(path.join(root, 'tests', 'manual', 'payment-notify-pay-success.json'))
  const refundNotify = readJson(path.join(root, 'tests', 'manual', 'payment-notify-refund-success.json'))
  const requests = buildRequests(payNotify, refundNotify)
  const invoke = await loadInvoker(root)
  const canLive = args.live && typeof invoke === 'function'

  const results = []
  for (const req of requests) {
    if (!canLive) {
      results.push({
        ...req,
        mode: 'dry-run',
        response: null
      })
      continue
    }
    try {
      const response = await invoke(req.functionName, req.data)
      results.push({
        ...req,
        mode: 'live',
        response
      })
    } catch (error) {
      results.push({
        ...req,
        mode: 'live',
        error: {
          message: String(error && error.message ? error.message : '未知错误')
        }
      })
    }
  }

  const lines = []
  lines.push('# 微信支付联调冒烟报告')
  lines.push('')
  lines.push(`- 生成时间：${nowLabel()}`)
  lines.push(`- 运行模式：${canLive ? 'live' : 'dry-run'}`)
  lines.push(`- 请求数：${results.length}`)
  lines.push('')
  lines.push('## 结果明细')
  lines.push('')
  results.forEach((item, idx) => {
    lines.push(`### ${idx + 1}. ${item.title}`)
    lines.push('')
    lines.push(`- 云函数：\`${item.functionName}\``)
    lines.push(`- 模式：\`${item.mode}\``)
    lines.push('')
    lines.push('请求参数：')
    lines.push(toMdCode(item.data))
    lines.push('')
    if (item.error) {
      lines.push('调用异常：')
      lines.push(toMdCode(item.error))
      lines.push('')
      return
    }
    if (item.response != null) {
      lines.push('返回结果：')
      lines.push(toMdCode(item.response))
      lines.push('')
      return
    }
    lines.push('返回结果：')
    lines.push('```json\nnull\n```')
    lines.push('')
  })

  lines.push('## 备注')
  lines.push('')
  lines.push('- dry-run 仅用于生成推荐请求，不会触发真实云函数。')
  lines.push('- live 模式需提供 CLOUD_INVOKER。')
  lines.push('- 生产联调时，请替换为真实微信回调请求头（签名/时间戳/随机串）。')
  lines.push('')

  const outDir = path.dirname(reportPath)
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(reportPath, lines.join('\n'), 'utf8')

  console.log(`[payment-smoke-check] mode=${canLive ? 'live' : 'dry-run'}`)
  console.log(`[payment-smoke-check] report=${reportPath}`)
}

run().catch((error) => {
  console.error('[payment-smoke-check] failed', error && error.message ? error.message : error)
  process.exit(1)
})
