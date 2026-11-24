<template>
  <div class="min-h-screen flex flex-col">
    <NavBar />
    <main class="flex-1">
      <NuxtPage />
    </main>

    <!-- 编辑风页脚 -->
    <footer class="border-t hairline mt-20">
      <div class="max-w-6xl mx-auto px-6 py-10">
        <div class="flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div>
            <div class="flex items-baseline gap-2">
              <span class="display text-2xl">AI</span>
              <span class="text-text-secondary text-sm tracking-wide">
                Knowledge Hub
              </span>
            </div>
            <p class="text-text-muted text-xs mt-2 max-w-xs leading-relaxed">
              一份每周更新的 AI 开源项目档案——为学生挑选值得动手的项目。
            </p>
          </div>
          <div class="text-right">
            <p class="font-mono text-[11px] tracking-widest2 uppercase text-text-muted">
              Data · GitHub API
            </p>
            <p class="font-mono text-[11px] text-text-muted mt-1">
              Updated Weekly
            </p>
          </div>
        </div>
        <div class="mt-8 pt-6 border-t hairline flex flex-col sm:flex-row justify-between gap-2">
          <p class="text-text-muted text-xs">
            © {{ new Date().getFullYear() }} AI Knowledge Hub · Editorial Archive
          </p>
          <p class="font-mono text-[11px] text-text-muted">
            {{ currentWeek }} / {{ new Date().getFullYear() }}
          </p>
        </div>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
const currentWeek = computed(() => {
  const now = new Date()
  const start = new Date(now.getFullYear(), 0, 1)
  const diff = now.getTime() - start.getTime()
  const oneWeek = 1000 * 60 * 60 * 24 * 7
  return 'W' + Math.ceil(diff / oneWeek).toString().padStart(2, '0')
})
</script>
