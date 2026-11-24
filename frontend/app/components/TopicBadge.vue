<template>
  <span
    class="inline-flex items-center font-medium tracking-wide rounded-chip border transition-colors"
    :class="[
      size === 'sm' ? 'text-[10px] px-2 py-0.5' : 'text-[11px] px-2.5 py-1'
    ]"
    :style="{
      color: topicColor,
      borderColor: topicColor + '55',
      backgroundColor: topicColor + '12'
    }"
  >
    <slot />
  </span>
</template>

<script setup lang="ts">
interface Props {
  name: string
  size?: 'sm' | 'md'
}

const props = withDefaults(defineProps<Props>(), {
  size: 'md'
})

// 编辑档案风：低饱和印刷色（与 tailwind topic 调色板一致）
const colorMap: Record<string, string> = {
  llm: '#9c3a12',
  rag: '#2d6a4f',
  agent: '#1d4e89',
  transformer: '#a8761a',
  diffusion: '#7c3a5c',
  mlops: '#5c5c5c'
}

const topicColor = computed(() => {
  return colorMap[props.name] || '#8a8478'
})
</script>
