<template>
  <div class="max-w-[1240px] mx-auto px-6 md:px-8 pt-8 pb-12">
    <!-- 标题 -->
    <div class="flex flex-wrap items-baseline justify-between gap-3 mb-6">
      <div>
        <h1 class="display text-[28px] md:text-[32px] text-text-primary">文章</h1>
        <p class="text-[13px] text-text-secondary mt-1">从概念讲到能跑起来的代码，按难度和主题归档</p>
      </div>
      <div class="font-mono text-[12px] text-text-muted tnum">
        共 {{ filtered.length }} 篇<template v-if="filtered.length !== articles.length"> / {{ articles.length }}</template>
      </div>
    </div>

    <!-- 筛选 -->
    <div class="flex flex-wrap items-center gap-x-5 gap-y-3 pb-4 mb-5 border-b hairline">
      <div class="flex items-center gap-1.5">
        <span class="text-[12px] text-text-muted mr-1">难度</span>
        <button
          v-for="level in levels"
          :key="level.value"
          class="px-2.5 py-1 text-[12px] rounded-chip border transition-colors"
          :class="difficulty === level.value
            ? 'bg-accent-soft text-accent border-accent/40'
            : 'bg-white text-text-secondary border-line hover:border-[#c9d0d6] hover:text-text-primary'"
          @click="difficulty = level.value"
        >
          {{ level.label }}
        </button>
      </div>

      <div class="flex items-center gap-3">
        <label class="text-[12px] text-text-muted" for="tag">主题</label>
        <select
          id="tag"
          v-model="tag"
          class="bg-white border border-line rounded-chip px-2.5 py-1.5 text-[12.5px] text-text-primary focus:outline-none focus:border-accent/50"
        >
          <option value="">全部</option>
          <option v-for="t in tagOptions" :key="t" :value="t">{{ tagLabel(t) }}</option>
        </select>
      </div>

      <button
        v-if="difficulty || tag"
        class="ml-auto text-[12px] text-text-muted hover:text-text-primary"
        @click="reset"
      >
        清除筛选
      </button>
    </div>

    <!-- 列表 -->
    <div v-if="loading" class="divide-y divide-line-soft border-t hairline">
      <div v-for="i in 6" :key="i" class="py-5 animate-pulse">
        <div class="h-3.5 bg-line rounded w-1/3 mb-2.5"></div>
        <div class="h-3 bg-line-soft rounded w-2/3"></div>
      </div>
    </div>

    <div v-else-if="filtered.length === 0" class="py-14 text-center">
      <p class="text-[13px] text-text-secondary mb-2">没有匹配的文章</p>
      <button class="text-[12.5px] text-accent" @click="reset">清除筛选</button>
    </div>

    <ul v-else class="divide-y divide-line-soft border-t hairline">
      <li v-for="article in filtered" :key="article.id" class="py-4">
        <NuxtLink :to="`/articles/${article.slug}`" class="block group">
          <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-1.5">
            <h2 class="text-[16.5px] font-bold tracking-[-0.015em] text-text-primary group-hover:text-accent">
              {{ article.title }}
            </h2>
            <span class="font-mono text-[11.5px] text-text-muted">{{ levelLabel(article.difficulty) }}</span>
            <span class="font-mono text-[11.5px] text-text-muted">{{ article.read_time }} min</span>
          </div>
          <p class="text-[13px] leading-relaxed text-text-secondary max-w-[820px] line-clamp-2">{{ article.summary }}</p>
          <div class="flex flex-wrap gap-2 mt-2">
            <span
              v-for="t in article.tags"
              :key="t"
              class="text-[11.5px] text-text-muted border border-line rounded-chip px-1.5 py-0.5"
            >
              {{ tagLabel(t) }}
            </span>
          </div>
        </NuxtLink>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
const { fetchArticles } = useApi()

// 全量拉取后在本地筛选：当前总量 40 余篇，一次取完比多套接口简单
const { data, pending } = await useAsyncData('articles-index', () => fetchArticles({ limit: 100 }))

const articles = computed(() => data.value ?? [])
const loading = computed(() => pending.value)

const difficulty = ref('')
const tag = ref('')

const levels = [
  { value: '', label: '全部' },
  { value: 'beginner', label: '入门' },
  { value: 'intermediate', label: '进阶' },
  { value: 'advanced', label: '高级' }
]

const difficultyLabels: Record<string, string> = {
  beginner: '入门',
  intermediate: '进阶',
  advanced: '高级'
}
const levelLabel = (value: string) => difficultyLabels[value] || value

const tagLabels: Record<string, string> = {
  llm: 'LLM',
  rag: 'RAG',
  agent: 'Agent',
  transformer: 'Transformer',
  diffusion: 'Diffusion',
  mlops: 'MLOps'
}
const tagLabel = (value: string) => tagLabels[value] || value

const tagOptions = computed(() => {
  const set = new Set<string>()
  articles.value.forEach(a => (a.tags || []).forEach(t => set.add(t)))
  return Array.from(set).sort()
})

const order: Record<string, number> = { beginner: 0, intermediate: 1, advanced: 2 }

const filtered = computed(() => {
  const list = articles.value.filter(a => {
    if (difficulty.value && a.difficulty !== difficulty.value) return false
    if (tag.value && !(a.tags || []).includes(tag.value)) return false
    return true
  })
  // 默认按难度递进排列，同难度内保持接口顺序
  return list.slice().sort((a, b) => (order[a.difficulty] ?? 9) - (order[b.difficulty] ?? 9))
})

const reset = () => {
  difficulty.value = ''
  tag.value = ''
}
</script>

<style scoped>
.line-clamp-2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
