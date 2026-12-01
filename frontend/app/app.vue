<template>
  <div class="min-h-screen flex flex-col">
    <NavBar />
    <main class="flex-1">
      <NuxtPage />
    </main>

    <footer class="border-t hairline mt-14 bg-bg-light">
      <div class="max-w-[1240px] mx-auto px-6 md:px-8 py-8">
        <div class="flex flex-col md:flex-row md:items-start justify-between gap-5">
          <div>
            <div class="flex items-center gap-2.5">
              <span class="w-[17px] h-[17px] border-[1.5px] border-text-primary rounded-[4px] grid place-items-center text-[9px] font-bold leading-none">AI</span>
              <span class="text-[14px] font-bold text-text-primary">Knowledge Hub</span>
            </div>
            <p class="text-[12px] text-text-muted mt-2 max-w-[340px] leading-relaxed">
              收录 GitHub 上的 AI 开源项目与入门文章，数据每周同步。
            </p>
          </div>

          <div class="md:text-right">
            <p class="font-mono text-[11.5px] text-text-muted">数据来源：GitHub API</p>
            <p class="mt-1.5 text-[12px]">
              <NuxtLink to="/about" class="text-text-secondary hover:text-text-primary">关于本站</NuxtLink>
            </p>
          </div>
        </div>

        <div class="mt-6 pt-4 border-t hairline flex flex-col sm:flex-row justify-between gap-2">
          <p class="text-[11.5px] text-text-muted">© {{ new Date().getFullYear() }} AI Knowledge Hub</p>
          <p class="font-mono text-[11.5px] text-text-muted">第 {{ currentWeek }} 周 / {{ new Date().getFullYear() }}</p>
        </div>
      </div>
    </footer>

    <!-- 全局推荐入口：首页与推荐页不显示，滚动 400px 后淡入 -->
    <Transition name="cta-fade">
      <NuxtLink
        v-if="showFloatCta && scrolled"
        to="/recommend"
        class="fixed z-40 bottom-5 right-5 md:bottom-6 md:right-6 inline-flex items-center gap-2 pl-3.5 pr-4 py-2.5 rounded-full bg-accent text-white text-[13px] font-medium shadow-[0_6px_18px_rgba(37,87,214,0.25)] hover:bg-[#1b46b0] transition-colors"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8"/>
        </svg>
        帮我选项目
      </NuxtLink>
    </Transition>
  </div>
</template>

<script setup lang="ts">
const route = useRoute()

// 首页已有入口带、推荐页本身不需要，其余页面保留悬浮入口
const showFloatCta = computed(() => !['/', '/recommend'].includes(route.path))

// 滚动超过 400px 才出现，避免首屏和顶栏按钮重复
const scrolled = ref(false)
const onScroll = () => {
  scrolled.value = window.scrollY > 400
}

onMounted(() => {
  onScroll()
  window.addEventListener('scroll', onScroll, { passive: true })
})

onUnmounted(() => {
  window.removeEventListener('scroll', onScroll)
})

// 切页时回到顶部，按钮需要重新隐藏
watch(() => route.path, () => {
  scrolled.value = window.scrollY > 400
})

const currentWeek = computed(() => {
  const now = new Date()
  const start = new Date(now.getFullYear(), 0, 1)
  const diff = now.getTime() - start.getTime()
  const oneWeek = 1000 * 60 * 60 * 24 * 7
  return Math.ceil(diff / oneWeek).toString().padStart(2, '0')
})
</script>

<style>
.cta-fade-enter-active,
.cta-fade-leave-active {
  transition: opacity 0.22s ease, transform 0.22s ease;
}
.cta-fade-enter-from,
.cta-fade-leave-to {
  opacity: 0;
  transform: translateY(6px);
}
@media (prefers-reduced-motion: reduce) {
  .cta-fade-enter-active,
  .cta-fade-leave-active {
    transition: none;
  }
}
</style>
