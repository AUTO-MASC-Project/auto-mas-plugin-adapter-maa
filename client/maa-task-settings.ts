import { createApp, h, shallowRef } from 'vue'
import MaaTaskOverrides from './MaaTaskOverrides.vue'

type FieldContext = { scriptId: string; accountId?: string; businessOnly?: boolean; modelValue?: string; onChange(value: string): void }

export function mount(element: HTMLElement, context: FieldContext) {
  const current = shallowRef(context)
  const css = document.createElement('link')
  css.rel = 'stylesheet'
  css.href = new URL(/* @vite-ignore */ './style.css', import.meta.url).href
  document.head.append(css)
  const app = createApp({ render() {
    const { onChange, ...props } = current.value
    return h(MaaTaskOverrides, { ...props, 'onUpdate:modelValue': onChange })
  } })
  app.mount(element)
  return { update(next: FieldContext) { current.value = { ...next } }, dispose() { app.unmount(); css.remove() } }
}
