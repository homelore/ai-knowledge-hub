<template>
  <header class="sticky top-0 z-50 backdrop-blur-md bg-bg-soft border-b hairline">
    <div class="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
      <!-- Logo / 刊名 -->
      <NuxtLink to="/" class="flex items-baseline gap-2 group">
        <span class="display text-2xl leading-none">AI</span>
        <span class="text-text-primary text-[15px] tracking-wide hidden sm:inline group-hover:text-accent-sienna transition-colors">
          Knowledge Hub
        </span>
      </NuxtLink>

      <!-- 桌面导航 -->
      <nav class="hidden md:flex items-center gap-7">
        <NuxtLink
          v-for="item in navItems"
          :key="item.to"
          :to="item.to"
          class="link-underline text-sm transition-colors"
          :class="isActive(item.to) ? 'text-accent-sienna' : 'text-text-secondary hover:text-text-primary'"
        >
          {{ item.label }}
        </NuxtLink>
      </nav>

      <!-- 右侧：周编号 -->
      <div class="hidden sm:flex items-center gap-2">
        <span class="font-mono text-[10px] tracking-widest2 uppercase text-text-muted">
          {{ currentWeek }}
        </span>
      </div>

      <!-- 移动端菜单按钮 -->
      <button class="md:hidden text-text-primary p-2" @click="mobileMenuOpen = !mobileMenuOpen" aria-label="菜单">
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
      <nav class="px-6 py-3 flex flex-col">
        <NuxtLink
          v-for="item in navItems"
          :key="item.to"
          :to="item.to"
          class="text-sm py-3 border-b hairline last:border-0 transition-colors"
          :class="isActive(item.to) ? 'text-accent-sienna' : 'text-text-secondary'"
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
  { to: '/repos', label: '仓库动态' },
  { to: '/recommend', label: '项目推荐' },
  { to: '/topics/llm', label: '主题分类' },
  { to: '/articles/llm-explained', label: '科普文章' },
  { to: '/about', label: '关于' }
]

const isActive = (to: string) => {
  if (to === '/') return route.path === '/'
  return route.path.startsWith(to.split('[')[0])
}

const currentWeek = computed(() => {
  const now = new Date()
  const start = new Date(now.getFullYear(), 0, 1)
  const diff = now.getTime() - start.getTime()
  const oneWeek = 1000 * 60 * 60 * 24 * 7
  return 'Week ' + Math.ceil(diff / oneWeek).toString().padStart(2, '0')
})
</script>
