/**
 * 将 cloud/functions/common/wechatPayCore.js 同步到依赖的云函数目录。
 * 用法：node scripts/sync-wechat-pay-core.js
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const src = path.join(root, 'cloud', 'functions', 'common', 'wechatPayCore.js')
const targets = ['order', 'payment', 'booking']

if (!fs.existsSync(src)) {
  console.error('missing', src)
  process.exit(1)
}

const content = fs.readFileSync(src, 'utf8')
for (const name of targets) {
  const dest = path.join(root, 'cloud', 'functions', name, 'wechatPayCore.js')
  fs.writeFileSync(dest, content, 'utf8')
  console.log('ok', dest)
}
