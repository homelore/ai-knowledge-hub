<template>
  <div class="max-w-[1240px] mx-auto px-6 md:px-8 pt-8 pb-14">
    <div class="max-w-[760px]">
      <!-- 头部 -->
      <header class="pb-6 mb-6 border-b hairline">
        <h1 class="display text-[28px] md:text-[32px] text-text-primary">关于 AI Knowledge Hub</h1>
        <p class="text-[14px] leading-relaxed text-text-secondary mt-2">
          把 GitHub 上的 AI 开源项目和入门文章整理成一个可以查、可以照着做的档案。
        </p>
      </header>

      <!-- 统计 -->
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-8">
        <div v-for="stat in statsList" :key="stat.label" class="card px-4 py-3.5">
          <div class="text-[12px] text-text-muted mb-1">{{ stat.label }}</div>
          <div class="text-[22px] font-bold tracking-[-0.02em] leading-tight tnum">{{ stat.value }}</div>
        </div>
      </div>

      <!-- 项目目标 -->
      <section class="mb-8">
        <h2 class="text-[14px] font-bold text-text-primary mb-2">项目目标</h2>
        <p class="text-[14px] leading-relaxed text-text-secondary mb-2">
          项目把两件事放在一起：一是持续收录 AI 方向的 GitHub 仓库，保留 star、语言、许可这些可核对的事实；二是为每个方向写一篇从概念讲到可运行代码的文章。
        </p>
        <p class="text-[14px] leading-relaxed text-text-secondary">
          内容以官方文档、论文和本机实际运行结果为依据，不写没有验证过的实测结论。
        </p>
      </section>

      <!-- 更新机制 -->
      <section class="mb-8">
        <h2 class="text-[14px] font-bold text-text-primary mb-3">数据更新机制</h2>
        <ol class="divide-y divide-line-soft border-t hairline">
          <li v-for="(step, i) in updateSteps" :key="step.title" class="grid grid-cols-[32px_minmax(0,1fr)] gap-3 py-3">
            <span class="font-mono text-[11.5px] text-text-muted pt-0.5">{{ String(i + 1).padStart(2, '0') }}</span>
            <div>
              <div class="text-[13.5px] font-semibold text-text-primary">{{ step.title }}</div>
              <p class="text-[12.5px] text-text-secondary leading-relaxed mt-0.5">{{ step.desc }}</p>
            </div>
          </li>
        </ol>
        <p class="text-[11.5px] text-text-muted mt-3">
          说明：star 历史目前只在仓库入库时记录一次快照，周度序列还没有连续采集，所以走势图和"本周增长"要等采集补齐后才准确。
        </p>
      </section>

      <!-- 技术栈 -->
      <section>
        <h2 class="text-[14px] font-bold text-text-primary mb-3">技术栈</h2>
        <ul class="grid grid-cols-1 sm:grid-cols-2 gap-x-8 divide-y divide-line-soft sm:divide-y-0">
          <li
            v-for="tech in techStack"
            :key="tech.name"
            class="flex items-baseline justify-between gap-4 py-2.5 border-b border-line-soft last:border-0"
          >
            <span class="text-[13px] font-medium text-text-primary">{{ tech.name }}</span>
            <span class="text-[12px] text-text-muted text-right">{{ tech.desc }}</span>
          </li>
        </ul>
      </section>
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
      { value: '…', label: '收录仓库' },
      { value: '…', label: 'AI 主题' },
      { value: '…', label: '收录文章' },
      { value: '…', label: '最近同步' }
    ]
  }
  return [
    { value: s.total_repos.toString(), label: '收录仓库' },
    { value: s.total_topics.toString(), label: 'AI 主题' },
    { value: s.total_articles.toString(), label: '收录文章' },
    { value: s.last_fetch_time ? String(s.last_fetch_time).slice(0, 10) : '—', label: '最近同步' }
  ]
})

const updateSteps = [
  { title: '定时触发', desc: '按计划启动拉取任务，遍历 AI 相关主题的仓库。' },
  { title: 'GitHub API 拉取', desc: '通过 GitHub Search API 获取仓库基本信息与 Release。' },
  { title: '筛选与分类', desc: '按 star 排序，归类到对应主题，并保留语言、许可等字段。' },
  { title: '入库', desc: '写入仓库与 Release 数据，同时记录一次 star 快照。' }
]

const techStack = [
  { name: 'Vue 3', desc: '前端框架' },
  { name: 'Nuxt', desc: 'SSR 元框架' },
  { name: 'Tailwind CSS', desc: '样式' },
  { name: 'FastAPI', desc: '后端接口' },
  { name: 'SQLite', desc: '数据存储' },
  { name: 'GitHub API', desc: '数据来源' }
]
</script>
