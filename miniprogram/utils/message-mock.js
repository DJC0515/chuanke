const CONVERSATIONS = [
  {
    id: 'c1',
    name: '校园二手铺',
    avatar: 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?auto=format&fit=crop&w=120&q=80',
    online: true,
    unread: 2,
    timeText: '10:20',
    preview: '你好，这个什么时候方便取货？',
    relatedText: '关联订单：二手自行车',
    messages: [
      { id: 'm1', side: 'left', type: 'text', text: '你好，请问这个二手自行车还在吗？', time: '10:15' },
      { id: 'm2', side: 'right', type: 'text', text: '在的，车况很好，8成新', time: '10:16' },
      { id: 'm3', side: 'left', type: 'text', text: '方便看一下实物照片吗？', time: '10:17' },
      {
        id: 'm4',
        side: 'left',
        type: 'goods',
        time: '10:18',
        goods: {
          title: '二手自行车 8成新',
          price: 180,
          shop: '校园二手铺',
          cover: 'https://images.unsplash.com/photo-1485965120184-e220f721d03e?auto=format&fit=crop&w=800&q=80'
        }
      },
      { id: 'm5', side: 'left', type: 'text', text: '看起来不错，什么时候方便取货？', time: '10:20' },
      { id: 'm6', side: 'right', type: 'text', text: '明天下午2点后都可以，我在宿舍楼下', time: '10:21' }
    ]
  },
  {
    id: 'c2',
    name: '学生创业咖啡馆',
    avatar: 'https://images.unsplash.com/photo-1542909168-82c3e7fdca5c?auto=format&fit=crop&w=120&q=80',
    online: true,
    unread: 0,
    timeText: '昨天',
    preview: '您的订单已经准备好了，欢迎来取',
    relatedText: '关联订单：自制柠檬茶',
    messages: [
      { id: 'm1', side: 'left', type: 'text', text: '您的订单已经准备好了，欢迎来取', time: '昨天 17:30' }
    ]
  },
  {
    id: 'c3',
    name: '音乐教室',
    avatar: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=120&q=80',
    online: false,
    unread: 0,
    timeText: '昨天',
    preview: '好的，明天下午两点见',
    relatedText: '关联订单：吉他教学一对一',
    messages: [{ id: 'm1', side: 'left', type: 'text', text: '好的，明天下午两点见', time: '昨天 20:11' }]
  },
  {
    id: 'c4',
    name: '平台客服',
    avatar: 'https://images.unsplash.com/photo-1487412720507-e7ab37603c6f?auto=format&fit=crop&w=120&q=80',
    online: false,
    unread: 0,
    timeText: '周一',
    preview: '您好，有什么可以帮助您的吗？',
    relatedText: '',
    messages: [{ id: 'm1', side: 'left', type: 'text', text: '您好，有什么可以帮助您的吗？', time: '周一 11:20' }]
  },
  {
    id: 'c5',
    name: '光影工作室',
    avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=120&q=80',
    online: false,
    unread: 1,
    timeText: '周日',
    preview: '摄影服务已完成，请查收照片',
    relatedText: '关联订单：摄影服务毕业写真',
    messages: [{ id: 'm1', side: 'left', type: 'text', text: '摄影服务已完成，请查收照片', time: '周日 09:08' }]
  }
]

function getConversations() {
  return CONVERSATIONS.map((x) => ({ ...x }))
}

function getConversationById(id) {
  const hit = CONVERSATIONS.find((x) => x.id === id)
  return hit ? { ...hit, messages: (hit.messages || []).map((m) => ({ ...m })) } : null
}

module.exports = {
  getConversations,
  getConversationById
}
