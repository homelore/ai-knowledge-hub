<template>
  <NuxtLink :to="`/repos/${repo.id}`" class="repo-card block group">
    <div class="card p-5 h-full flex flex-col">
      <!-- 头部：仓库名 + 语言 -->
      <div class="flex items-start justify-between gap-3 mb-3">
        <h3 class="display text-lg text-text-primary group-hover:text-accent-sienna transition-colors line-clamp-1 leading-snug">
          {{ repo.full_name }}
        </h3>
        <span v-if="repo.language" class="text-[11px] text-text-muted shrink-0 flex items-center gap-1.5 pt-1">
          <span class="inline-block w-2 h-2 rounded-full" :style="{ backgroundColor: langColor }"></span>
          {{ repo.language }}
        </span>
      </div>

      <!-- 描述 -->
      <p class="text-text-secondary text-sm leading-relaxed line-clamp-2 mb-4 flex-1">
        {{ repo.description }}
      </p>

      <!-- 主题标签 -->
      <div class="flex flex-wrap gap-1.5 mb-4">
        <TopicBadge v-for="topic in repo.topics.slice(0, 3)" :key="topic" :name="topic" size="sm">
          {{ topicName(topic) }}
        </TopicBadge>
      </div>

      <!-- 底部：数据（等宽） -->
      <div class="flex items-center justify-between text-xs pt-3 border-t hairline">
        <div class="flex items-center gap-4">
          <span class="flex items-center gap-1.5 text-text-secondary tnum">
            <svg class="w-3.5 h-3.5 text-accent-gold" fill="currentColor" viewBox="0 0 20 20">
              <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z"/>
            </svg>
            {{ formatNumber(repo.stars) }}
          </span>
          <span class="flex items-center gap-1.5 text-text-muted tnum">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"/>
            </svg>
            {{ formatNumber(repo.forks) }}
          </span>
        </div>
        <span class="flex items-center gap-1 text-accent-sienna font-medium tnum">
          <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 10l7-7m0 0l7 7m-7-7v18"/>
          </svg>
          +{{ formatNumber(repo.weekly_star_gain) }}
        </span>
      </div>
    </div>
  </NuxtLink>
</template>

<script setup lang="ts">
import TopicBadge from './TopicBadge.vue'

interface Repo {
  id: number
  full_name: string
  description: string
  stars: number
  forks: number
  language: string
  weekly_star_gain: number
  topics: string[]
}

interface Props {
  repo: Repo
}

const props = defineProps<Props>()
const { formatNumber } = useFormat()

const langColors: Record<string, string> = {
  Python: '#2d6a4f',
  TypeScript: '#1d4e89',
  JavaScript: '#a8761a',
  Go: '#1d4e89',
  Rust: '#9c3a12',
  Java: '#a8761a'
}
const langColor = computed(() => langColors[props.repo?.language] || '#8a8478')

const topicNames: Record<string, string> = {
  llm: 'LLM',
  rag: 'RAG',
  agent: 'Agent',
  transformer: 'Transformer',
  diffusion: 'Diffusion',
  mlops: 'MLOps'
}
const topicName = (name: string) => topicNames[name] || name
</script>

<style scoped>
.line-clamp-1 {
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.line-clamp-2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
