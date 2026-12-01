<template>
  <header class="sticky top-0 z-50 bg-bg-soft border-b hairline">
    <div class="max-w-[1240px] mx-auto px-6 md:px-8 h-[60px] flex items-center gap-8">
      <!-- Logo -->
      <NuxtLink to="/" class="flex items-center gap-2.5 shrink-0">
        <span class="w-[19px] h-[19px] border-[1.5px] border-text-primary rounded-[5px] grid place-items-center text-[9.5px] font-bold leading-none">
          AI
        </span>
        <span class="text-text-primary text-[15px] font-bold tracking-[-0.01em] hidden sm:inline">
          Knowledge Hub
        </span>
      </NuxtLink>

      <!-- 桌面导航 -->
      <nav class="hidden md:flex items-center gap-1">
        <NuxtLink
          v-for="item in desktopItems"
          :key="item.to"
          :to="item.to"
          class="px-3 py-1.5 rounded-md text-[13.5px] transition-colors"
          :class="isActive(item.to) ? 'bg-[#eef0f3] text-text-primary font-semibold' : 'text-text-secondary hover:text-text-primary'"
        >
          {{ item.label }}
        </NuxtLink>
      </nav>

      <!-- 推荐：全站唯一强调按钮 -->
      <NuxtLink
        to="/recommend"
        class="hidden md:inline-flex items-center gap-1.5 ml-auto px-3 py-1.5 rounded-btn bg-accent text-white text-[12.5px] font-medium hover:bg-[#1b46b0] transition-colors"
      >
        帮我选项目
      </NuxtLink>

      <!-- 右侧：周编号 -->
      <div class="hidden sm:flex items-center gap-2 ml-auto md:ml-4">
        <span class="font-mono text-[12px] text-text-muted">
          第 {{ currentWeek }} 周
        </span>
      </div>

      <!-- 移动端菜单按钮 -->
      <button class="md:hidden text-text-primary p-2 ml-auto" @click="mobileMenuOpen = !mobileMenuOpen" aria-label="菜单">
        <svg v-if="!mobileMenuOpen" class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M4 6h16M4 12h16M4 18h16"/>
        </svg>
        <svg v-else class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M6 18L18 6M6 6l12 12"/>
        </svg>
      </button>
    </div>

    <!-- 移动端菜单 -->
    <div v-if="mobileMenuOpen" class="md:hidden border-t hairline bg-bg-light">
      <nav class="px-6 py-2 flex flex-col">
        <NuxtLink
          v-for="item in navItems"
          :key="item.to"
          :to="item.to"
          class="text-[13.5px] py-3 border-b hairline last:border-0"
          :class="item.to === '/recommend'
            ? 'text-accent font-semibold'
            : (isActive(item.to) ? 'text-text-primary font-semibold' : 'text-text-secondary')"
          @click="mobileMenuOpen = false"
        >
          {{ item.label }}
        </NuxtLink>
      </nav>
    </div>
  </header>
</template>

<script setup lang="ts">
const route = useRoute()
const mobileMenuOpen = ref(false)

const navItems = [
  { to: '/', label: '首页' },
  { to: '/repos', label: '仓库' },
  { to: '/recommend', label: '推荐' },
  { to: '/topics/llm', label: '主题' },
  { to: '/articles', label: '文章' },
  { to: '/about', label: '关于' }
]

// 桌面端把"推荐"单独提成按钮，不再占 tab 位
const desktopItems = computed(() => navItems.filter(item => item.to !== '/recommend'))

const isActive = (to: string) => {
  if (to === '/') return route.path === '/'
  if (to === '/topics/llm') return route.path.startsWith('/topics')
  return route.path.startsWith(to.split('[')[0])
}

const currentWeek = computed(() => {
  const now = new Date()
  const start = new Date(now.getFullYear(), 0, 1)
  const diff = now.getTime() - start.getTime()
  const oneWeek = 1000 * 60 * 60 * 24 * 7
  return Math.ceil(diff / oneWeek).toString().padStart(2, '0')
})
</script>
