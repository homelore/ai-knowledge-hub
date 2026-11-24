<template>
  <NuxtLink :to="`/articles/${article.slug}`" class="block group">
    <div class="card p-5 h-full flex flex-col">
      <!-- 顶部：难度 + 等宽阅读时长 -->
      <div class="flex items-center gap-3 mb-3">
        <span :class="['chip', difficultyColor(article.difficulty)]">
          {{ difficultyLabel(article.difficulty) }}
        </span>
        <span class="text-[11px] text-text-muted tnum">{{ formatReadTime(article.read_time) }}</span>
      </div>

      <!-- 标题（衬线） -->
      <h3 class="display text-lg text-text-primary group-hover:text-accent-sienna transition-colors line-clamp-2 mb-2 leading-snug">
        {{ article.title }}
      </h3>

      <!-- 摘要 -->
      <p class="text-text-secondary text-sm leading-relaxed line-clamp-3 mb-4 flex-1">
        {{ article.summary }}
      </p>

      <!-- 底部：标签 -->
      <div class="flex flex-wrap gap-1.5 pt-3 border-t hairline">
        <TopicBadge v-for="tag in article.tags.slice(0, 3)" :key="tag" :name="tag" size="sm">
          {{ topicName(tag) }}
        </TopicBadge>
      </div>
    </div>
  </NuxtLink>
</template>

<script setup lang="ts">
import TopicBadge from './TopicBadge.vue'

interface Article {
  slug: string
  title: string
  summary: string
  difficulty: string
  read_time: number
  tags: string[]
}

interface Props {
  article: Article
}

defineProps<Props>()

const { formatReadTime, difficultyLabel, difficultyColor } = useFormat()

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
.line-clamp-2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.line-clamp-3 {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
