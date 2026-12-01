<template>
  <div class="py-12 md:py-16">
    <div class="max-w-4xl mx-auto px-6">
      <!-- 头部 -->
      <div class="text-center mb-16">
        <div class="w-20 h-20 mx-auto rounded-card bg-text-primary flex items-center justify-center text-bg-card display text-2xl mb-6">
          AI
        </div>
        <span class="kicker mb-3">关于本刊</span>
        <h1 class="display text-3xl md:text-4xl text-text-primary mb-4">
          关于 AI Knowledge Hub
        </h1>
        <p class="text-text-secondary text-lg max-w-2xl mx-auto">
          一站式探索人工智能的世界，从科普知识到前沿技术动态
        </p>
      </div>

      <!-- 统计卡片 -->
      <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-16">
        <div v-for="stat in statsList" :key="stat.label" class="card p-5 text-center">
          <div class="display text-2xl md:text-3xl text-text-primary tnum mb-1">{{ stat.value }}</div>
          <div class="text-text-muted text-xs tracking-wide">{{ stat.label }}</div>
        </div>
      </div>

      <!-- 项目介绍 -->
      <div class="card p-6 md:p-8 mb-8">
        <h2 class="display text-xl text-text-primary mb-4 flex items-center gap-2">
          <span class="text-xl text-accent-sienna">Ⅰ</span>
          项目目标
        </h2>
        <p class="text-text-secondary leading-relaxed mb-4">
          AI Knowledge Hub 致力于打造一个 AI 知识聚合平台，让每个人都能方便地了解人工智能的最新进展。
        </p>
        <p class="text-text-secondary leading-relaxed">
          我们相信，AI 不应该只是少数专家的领域。通过清晰的科普内容和客观的数据追踪，让更多人能够理解和参与到这场技术变革中。
        </p>
      </div>

      <!-- 更新机制 -->
      <div class="card p-6 md:p-8 mb-8">
        <h2 class="display text-xl text-text-primary mb-6 flex items-center gap-2">
          <span class="text-xl text-accent-sienna">Ⅱ</span>
          数据更新机制
        </h2>

        <div class="space-y-6">
          <div v-for="(step, i) in updateSteps" :key="i" class="flex gap-4">
            <div
              class="w-10 h-10 rounded-card flex items-center justify-center shrink-0 display tnum"
              :style="{ backgroundColor: stepColor(i) + '14', color: stepColor(i) }"
            >
              {{ i + 1 }}
            </div>
            <div>
              <h3 class="text-text-primary font-medium mb-1">{{ step.title }}</h3>
              <p class="text-text-secondary text-sm">{{ step.desc }}</p>
            </div>
          </div>
        </div>
      </div>

      <!-- 技术栈 -->
      <div class="card p-6 md:p-8">
        <h2 class="display text-xl text-text-primary mb-6 flex items-center gap-2">
          <span class="text-xl text-accent-sienna">Ⅲ</span>
          技术栈
        </h2>

        <div class="grid grid-cols-2 md:grid-cols-3 gap-4">
          <div
            v-for="tech in techStack"
            :key="tech.name"
            class="flex items-center gap-3 p-3 rounded-card"
            :style="{ backgroundColor: tech.color + '10' }"
          >
            <div class="w-10 h-10 rounded-card flex items-center justify-center text-lg shrink-0" :style="{ backgroundColor: tech.color + '18' }">
              {{ tech.icon }}
            </div>
            <div class="min-w-0">
              <div class="text-text-primary font-medium text-sm">{{ tech.name }}</div>
              <div class="text-text-muted text-xs">{{ tech.desc }}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
const { fetchStats } = useApi()

// 服务端预取统计数据
const { data: stats } = await useAsyncData('about-stats', () => fetchStats())

const statsList = computed(() => {
  const s = stats.value
  if (!s) {
    return [
      { value: '...', label: '收录仓库' },
      { value: '...', label: 'AI 主题' },
      { value: '...', label: '科普文章' },
      { value: '...', label: '本周新增' }
    ]
  }
  return [
    { value: s.total_repos.toString(), label: '收录仓库' },
    { value: s.total_topics.toString(), label: 'AI 主题' },
    { value: s.total_articles.toString(), label: '科普文章' },
    { value: `+${s.weekly_new_repos}`, label: '本周新增' }
  ]
})

const updateSteps = [
  { title: '定时触发', desc: '每周一 09:00（北京时间），Agent 自动启动拉取任务' },
  { title: 'GitHub API 拉取', desc: '遍历 AI 相关主题，调用 GitHub Search API 搜索热门仓库' },
  { title: '筛选与分类', desc: '按 star 数量筛选，自动分类到对应主题，计算本周增长量' },
  { title: '更新入库', desc: '更新仓库信息、Release 动态和 Star 历史数据' }
]

const stepColors = ['#b8420f', '#2f6b4f', '#2b4a7a', '#a8761a']
const stepColor = (i: number) => stepColors[i % stepColors.length]

const techStack = [
  { name: 'Vue 3', desc: '前端框架', icon: '💚', color: '#42b883' },
  { name: 'Nuxt', desc: '元框架', icon: '⚡', color: '#00dc82' },
  { name: 'Tailwind CSS', desc: '样式框架', icon: '🎨', color: '#38bdf8' },
  { name: 'FastAPI', desc: 'Web 框架', icon: '🚀', color: '#009688' },
  { name: 'SQLite', desc: '数据存储', icon: '🗄️', color: '#003b57' },
  { name: 'GitHub API', desc: '数据来源', icon: '🐙', color: '#333333' }
]
</script>
