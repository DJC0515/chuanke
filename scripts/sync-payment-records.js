/**
 * 将 cloud/functions/common 下单源模块复制到 order、booking 云函数目录（微信上传云函数通常仅打包该函数目录）。
 * 包含：paymentRecords.js、cancelRefundUserMessage.js
 * 用法：在项目根目录执行 node scripts/sync-payment-records.js
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const targets = ['order', 'booking']

const copies = [
  { file: 'paymentRecords.js' },
  { file: 'cancelRefundUserMessage.js' }
]

for (const { file } of copies) {
  const src = path.join(root, 'cloud', 'functions', 'common', file)
  if (!fs.existsSync(src)) {
    console.error('missing', src)
    process.exit(1)
  }
  const content = fs.readFileSync(src, 'utf8')
  for (const t of targets) {
    const dest = path.join(root, 'cloud', 'functions', t, file)
    fs.writeFileSync(dest, content, 'utf8')
    console.log('ok', dest)
  }
}
