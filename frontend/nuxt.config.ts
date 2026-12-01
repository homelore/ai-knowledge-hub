// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  modules: ['@nuxtjs/tailwindcss'],
  // 自托管字体（编辑档案风：Fraunces 衬线标题 / Manrope 正文 / JetBrains Mono 数字）
  css: [
    '@fontsource-variable/fraunces',
    '@fontsource-variable/manrope',
    '@fontsource/jetbrains-mono',
    '~/assets/css/main.css'
  ],
  app: {
    head: {
      title: 'AI Knowledge Hub — AI 开源项目与技术文章',
      meta: [
        { name: 'description', content: '收录 GitHub 上的 AI 开源项目与入门文章，按主题和难度归档，附可运行代码示例。' },
        { name: 'theme-color', content: '#f6f7f8' }
      ]
    }
  },
  tailwindcss: {
    configPath: 'tailwind.config.js'
  },
  // API 代理：前端 /api/* 请求转发到后端 FastAPI
  // routeRules 在 dev 和 production 都生效
  routeRules: {
    '/api/**': {
      proxy: 'http://localhost:8000/api/**',
    }
  },
  runtimeConfig: {
    // SSR 期间服务端没有同源代理，需要直连后端内部地址
    // Docker 中通过 NUXT_API_INTERNAL_BASE=http://backend:8000 覆盖
    apiInternalBase: 'http://localhost:8000',
    public: {
      apiBase: ''  // 开发环境走 proxy，生产环境通过 NUXT_PUBLIC_API_BASE 设置
    }
  }
})
