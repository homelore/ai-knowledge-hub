<template>
  <div class="py-12 md:py-16">
    <div class="max-w-7xl mx-auto px-6">
      <NuxtLink to="/repos" class="inline-flex items-center gap-1 text-text-muted text-sm hover:text-accent-sienna transition-colors mb-6">
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"/>
        </svg>
        返回全部仓库
      </NuxtLink>

      <div v-if="loading" class="animate-pulse mb-10">
        <div class="h-12 bg-text-muted/15 rounded w-48 mb-3"></div>
        <div class="h-5 bg-text-muted/10 rounded w-96 max-w-full"></div>
      </div>

      <template v-else-if="topic">
        <!-- 主题头部 -->
        <div class="card p-6 md:p-8 mb-10">
          <div class="flex items-start gap-4">
            <div
              class="w-16 h-16 rounded-card flex items-center justify-center text-3xl shrink-0"
              :style="{ backgroundColor: topicColor + '14' }"
            >
              {{ topic.icon }}
            </div>
            <div class="flex-1 min-w-0">
              <h1 class="display text-3xl text-text-primary mb-2">
                {{ topic.display_name }}
              </h1>
              <p class="text-text-secondary leading-relaxed max-w-2xl">
                {{ topic.description }}
              </p>
              <div class="mt-4">
                <span
                  class="chip border"
                  :style="{ color: topicColor, borderColor: topicColor + '55', backgroundColor: topicColor + '12' }"
                >
                  <span class="tnum mr-1">{{ topic.repo_count }}</span> 个仓库
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- 仓库列表 -->
        <div class="mb-12">
          <div class="flex items-baseline justify-between mb-6">
            <h2 class="display text-xl text-text-primary">相关仓库</h2>
            <span class="text-xs text-text-muted tnum">{{ topicRepos.length }} 个</span>
          </div>
          <div v-if="reposLoading" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            <div v-for="i in 6" :key="i" class="card p-5 h-48 animate-pulse">
              <div class="h-5 bg-text-muted/15 rounded w-3/4 mb-4"></div>
              <div class="h-4 bg-text-muted/10 rounded w-full mb-2"></div>
              <div class="h-4 bg-text-muted/10 rounded w-5/6 mb-4"></div>
              <div class="h-6 bg-text-muted/10 rounded w-20"></div>
            </div>
          </div>
          <div v-else class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            <RepoCard v-for="repo in topicRepos" :key="repo.id" :repo="repo" />
          </div>
        </div>

        <!-- 相关主题 -->
        <div class="mb-12">
          <h2 class="display text-xl text-text-primary mb-6">相关主题</h2>
          <div class="flex flex-wrap gap-3">
            <NuxtLink
              v-for="t in relatedTopics"
              :key="t.name"
              :to="`/topics/${t.name}`"
              class="chip border py-2 px-4 transition-all hover:-translate-y-0.5"
              :style="{ color: colorFor(t.name), borderColor: colorFor(t.name) + '55', backgroundColor: colorFor(t.name) + '12' }"
            >
              <span class="mr-1.5">{{ t.icon }}</span>
              {{ t.display_name }}
            </NuxtLink>
          </div>
        </div>

        <!-- 相关文章 -->
        <div v-if="relatedArticles.length > 0">
          <h2 class="display text-xl text-text-primary mb-6">相关科普文章</h2>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-5">
            <ArticleCard v-for="article in relatedArticles" :key="article.id" :article="article" />
          </div>
        </div>
      </template>

      <div v-else class="text-center py-16">
        <p class="text-text-secondary">主题不存在</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import RepoCard from '~/components/RepoCard.vue'
import ArticleCard from '~/components/ArticleCard.vue'

const { fetchTopic, fetchTopicRepos, fetchTopics, fetchArticles } = useApi()

const route = useRoute()
const topicName = computed(() => route.params.topic as string)

// 服务端预取：主题信息 + 仓库 + 相关文章
const { data, pending } = await useAsyncData(
  () => `topic-page-${topicName.value}`,
  async () => {
    const [topicData, reposData, topicsData, articlesData] = await Promise.all([
      fetchTopic(topicName.value),
      fetchTopicRepos(topicName.value),
      fetchTopics(),
      fetchArticles({ tag: topicName.value, limit: 3 })
    ])
    return {
      topic: topicData,
      repos: reposData,
      topics: topicsData,
      articles: articlesData
    }
  }
)

const loading = computed(() => pending.value)
const reposLoading = computed(() => pending.value)

const topic = computed(() => data.value?.topic ?? null)
const topicRepos = computed(() => data.value?.repos ?? [])
const allTopics = computed(() => data.value?.topics ?? [])
const relatedArticles = computed(() => data.value?.articles ?? [])

// 编辑档案风：覆盖后端亮色，统一用低饱和印刷色
const earthyColors: Record<string, string> = {
  llm: '#9c3a12',
  rag: '#2d6a4f',
  agent: '#1d4e89',
  transformer: '#a8761a',
  diffusion: '#7c3a5c',
  mlops: '#5c5c5c'
}
const colorFor = (name: string) => earthyColors[name] || '#8a8478'
const topicColor = computed(() => colorFor(topicName.value))

const relatedTopics = computed(() => {
  return allTopics.value.filter(t => t.name !== topicName.value).slice(0, 5)
})
</script>
