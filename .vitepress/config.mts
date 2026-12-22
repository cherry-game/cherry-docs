import { defineConfig } from 'vitepress'

// https://vitepress.dev/reference/site-config
export default defineConfig({
  title: "Cherry",
  description: "Actor Model Game Server Framework Based On Golang",
  head: [
    ['link', { rel: 'icon', href: '/favicon.ico' }]
  ],
  themeConfig: {
    // https://vitepress.dev/reference/default-theme-config
    // 用绝对路径，否则子页面会按相对路径解析成 /core/logo.svg
    logo: '/logo.svg',
    nav: [
      { text: '首页', link: '/' },
      { text: '新手指南', link: '/guides/cherry' },
      { text: '示例', link: '/examples/demo-chat' },
      { text: '核心功能', link: '/core/component' },
      { text: '内置组件', link: '/core/cron' },
      { text: '进阶主题', link: '/advanced/pomelo-protocol' }
    ],

    sidebar: [
      {
        text: '新手指南',
        collapsed: false,
        items: [
          { text: '关于Cherry', link: '/guides/cherry' },
          { text: '架构总览', link: '/guides/architecture' },
          { text: '安装Go', link: '/guides/install-go' },
          { text: '安装开发工具', link: '/guides/install-ide' },
          { text: '安装Nats', link: '/guides/install-nats' },
          { text: '编写一个cherry服务器', link: '/guides/code-cherry' }
        ]
      },
      {
        text: '示例',
        collapsed: false,
        items: [
          { text: '单节点聊天室', link: '/examples/demo-chat' },
          { text: '多节点集群', link: '/examples/demo-cluster' },
          { text: '接入数据库', link: '/examples/demo-gorm' }
        ]
      },
      {
        text: '核心功能',
        collapsed: false,
        items: [
          { text: '组件管理', link: '/core/component' },
          { text: '生命周期', link: '/core/lifecycle' },
          { text: '通信&集群', link: '/core/cluster' },
          { text: 'Actor模型', link: '/core/actor-model' },
          { text: '连接器', link: '/core/connector' },
          { text: '网络数据包', link: '/core/net-packet' },
          { text: 'Profile配置', link: '/core/profile' }
        ]
      },
      {
        text: '内置组件',
        collapsed: false,
        items: [
          { text: 'cron组件', link: '/core/cron' },
          { text: 'data-config组件', link: '/core/data-config' },
          { text: 'gin组件', link: '/core/gin' },
          { text: 'gorm组件', link: '/core/gorm' },
          { text: 'mongo组件', link: '/core/mongo' },
          { text: 'etcd组件', link: '/core/etcd' },
          { text: 'gops组件', link: '/core/gops' }
        ]
      },
      {
        text: '进阶主题',
        collapsed: false,
        items: [
          { text: 'Pomelo协议规范', link: '/advanced/pomelo-protocol' },
          { text: '客户端对接', link: '/advanced/client' },
          { text: '消息序列化', link: '/advanced/serializer' },
          { text: '日志系统', link: '/advanced/logger' },
          { text: '错误码', link: '/advanced/error-code' },
          { text: '扩展包', link: '/advanced/extend' },
          { text: '时间轮', link: '/advanced/time-wheel' },
          { text: '版本迁移指南', link: '/advanced/migration' },
          { text: '更新日志', link: '/advanced/changelog' }
        ]
      }
    ],
    socialLinks: [
      { icon: 'github', link: 'https://github.com/cherry-game/cherry' }
    ],

    footer: {
      message: 'MIT Licensed | Create by <a href="https://github.com/cherry-game" target="_blank">Cherry Game</a>'
    }
  }
})
