<script setup lang="ts">
const props = defineProps<{ id: string, date: string }>()
const url = computed(() => '/api/calls/' + props.id + '/pcap')
const date = computed(() => new URLSearchParams({ date:props.date }).toString())
</script>

<template>
  <PcapDownload :url="url+'?'+date" :filename="'call-' + id + '.pcap'" />
</template>
