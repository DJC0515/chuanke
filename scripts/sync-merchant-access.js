/**
 * 将 cloud/functions/common/merchantAccess.js 复制到各依赖云函数目录，保持单源维护。
 * 用法：在项目根目录执行 node scripts/sync-merchant-access.js
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const src = path.join(root, 'cloud', 'functions', 'common', 'merchantAccess.js')
const targets = ['im', 'product', 'order', 'service', 'system', 'review', 'booking', 'merchant', 'finance']

if (!fs.existsSync(src)) {
  console.error('missing', src)
  process.exit(1)
}
const content = fs.readFileSync(src, 'utf8')
for (const t of targets) {
  const dest = path.join(root, 'cloud', 'functions', t, 'merchantAccess.js')
  fs.writeFileSync(dest, content, 'utf8')
  console.log('ok', dest)
}
