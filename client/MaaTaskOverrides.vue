<script setup lang="ts">
import { ElAlert, ElButton, ElInput, ElInputNumber, ElMessageBox, ElOption, ElSelect, ElSwitch } from 'element-plus'
import { computed, ref, watch } from 'vue'
import { act, errorMessage, query, type FieldValue, type Option } from '@auto-mas/plugin-sdk/web/api'

type TaskField = { key: string; label: string; kind: 'boolean' | 'number' | 'text' | 'select'; value: FieldValue; min?: number; max?: number; options?: Option[] }
type Task = { key: string; label: string; fields: TaskField[]; note?: string }
type Backup = { id: string; createdAt: number }
type TaskSettings = { native?: boolean; configured?: boolean; canOpen?: boolean; backups?: Backup[]; tasks: Task[]; legacy?: boolean; stageServer?: string }
type Settings = Record<string, Record<string, FieldValue>>

const props = defineProps<{ scriptId: string; accountId?: string; businessOnly?: boolean; modelValue?: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const settings = ref<TaskSettings>()
const loading = ref(false)
const error = ref('')
const draft = computed(() => readSettings(props.modelValue))
const tasks = computed(() => (settings.value?.tasks ?? []).map(task => {
  const enable = task.fields.find(field => field.key === 'enable' && field.kind === 'boolean')
  return { ...task, enabled: enable ? fieldValue(task, enable) === true : undefined }
}))
let saved: Settings = {}
const stageOptions = ref<Option[]>([])
const stageLoading = ref(false)
const stageHint = ref('')
const stageServer = computed(() => {
  if (!settings.value?.tasks.some(task => task.key === 'Fight' && task.fields.some(field => field.key === 'stage'))) return
  return String(draft.value?.StartUp?.client_type ?? settings.value.stageServer ?? 'Official')
})
watch(stageServer, async (server, _, onCleanup) => {
  stageOptions.value = []
  stageHint.value = ''
  stageLoading.value = !!server
  if (!server) return
  const request = new AbortController()
  onCleanup(() => request.abort())
  try {
    const data = await query('maa.stage.options', { server }, request.signal) as { options: Option[]; stale: boolean }
    if (request.signal.aborted) return
    stageOptions.value = data.options
    if (data.stale) stageHint.value = '活动关卡暂时无法更新，仍可选择常驻关卡或输入关卡码。'
  } catch {
    if (!request.signal.aborted) stageHint.value = '无法读取关卡列表，可输入自定义关卡码。'
  } finally {
    if (!request.signal.aborted) stageLoading.value = false
  }
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isScalar(value: unknown): value is FieldValue {
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
}

function readSettings(value?: string): Settings | null {
  if (!value?.trim()) return {}
  try {
    const data: unknown = JSON.parse(value)
    if (isRecord(data) && Object.values(data).every(task => isRecord(task) && Object.values(task).every(isScalar))) {
      return data as Settings
    }
  } catch {
    return null
  }
  return null
}

const notice = ref('')
const selectedBackup = ref('')
watch(() => [props.scriptId, props.accountId, props.businessOnly] as const, async ([scriptId, accountId, businessOnly], _, onCleanup) => {
  const request = new AbortController()
  onCleanup(() => request.abort())
  notice.value = ''
  selectedBackup.value = ''
  settings.value = undefined
  error.value = ''
  loading.value = true
  saved = draft.value ?? {}
  try {
    const result = await query('maa.task.settings', { scriptId, accountId, businessOnly: businessOnly === true }, request.signal)
    if (request.signal.aborted) return
    if (!isRecord(result) || !Array.isArray(result.tasks)) {
      error.value = '无法读取 MAA 任务设置。'
      return
    }
    settings.value = result as TaskSettings
  } catch (cause) {
    if (!request.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}, { immediate: true })

const opening = ref(false)
async function openMaa(seed: 'installed' | 'blank') {
  if (opening.value || !props.accountId) return
  const current = settings.value
  opening.value = true
  notice.value = error.value = ''
  try {
    const result = await act('maa.native.open', { scriptId: props.scriptId, accountId: props.accountId, seed }) as { message: string; backups: Backup[] }
    if (settings.value !== current || !current) return
    current.configured = true
    current.backups = result.backups
    selectedBackup.value = ''
    notice.value = result.message
  } catch (cause) { if (settings.value === current) error.value = errorMessage(cause) }
  finally { opening.value = false }
}

const restoring = ref(false)
const backupDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
async function restoreBackup() {
  const current = settings.value
  const { scriptId, accountId } = props
  const backupId = selectedBackup.value
  if (!accountId || !backupId || !current?.canOpen || opening.value || restoring.value) return
  restoring.value = true
  try {
    await ElMessageBox.confirm('当前配置会先保存为备份。请关闭 MAA 窗口后恢复。', '恢复 MAA 配置', {
      confirmButtonText: '恢复', cancelButtonText: '取消', type: 'warning',
    })
  } catch {
    restoring.value = false
    return
  }
  try {
    if (settings.value !== current) return
    notice.value = error.value = ''
    const result = await act('maa.native.restore', { scriptId, accountId, backupId }) as { backups: Backup[] }
    if (settings.value !== current) return
    current.backups = result.backups
    selectedBackup.value = ''
    notice.value = '已恢复原生 MAA 配置。'
  } catch (cause) {
    if (settings.value === current) error.value = errorMessage(cause)
  } finally { restoring.value = false }
}

function fieldValue(task: Task, field: TaskField) {
  const values = draft.value?.[task.key]
  return values && Object.hasOwn(values, field.key) ? values[field.key] : field.value
}

function fieldMaximum(field: TaskField) {
  const editsClient = settings.value?.tasks.some(task => task.key === 'StartUp' && task.fields.some(field => field.key === 'client_type'))
  if (field.key !== 'series' || !editsClient || !stageServer.value) return field.max
  return ['Official', 'Bilibili'].includes(stageServer.value) ? 10 : 6
}

function updateField(task: Task, field: TaskField, value: unknown) {
  if (!draft.value || !isScalar(value) || value === fieldValue(task, field)) return
  const values = { ...draft.value[task.key], [field.key]: value }
  if (value === field.value && !Object.hasOwn(saved[task.key] ?? {}, field.key)) delete values[field.key]

  const next = { ...draft.value, [task.key]: values }
  if (!Object.keys(values).length) delete next[task.key]
  emit('update:modelValue', Object.keys(next).length ? JSON.stringify(next) : '')
}
</script>

<template>
  <section class="maa-settings" role="region" aria-label="MAA 任务设置" :aria-busy="loading">
    <template v-if="settings?.native">
      <p v-if="!accountId">先保存账号，再打开 MAA 配置。</p>
      <template v-else-if="settings.canOpen">
        <div class="maa-native-actions">
          <ElButton :disabled="opening || restoring" @click="openMaa('blank')">{{ settings.configured ? '用 MAA 编辑' : '用 MAA 编辑（新建空白配置）' }}</ElButton>
          <ElButton v-if="!settings.configured" :disabled="opening" @click="openMaa('installed')">从安装目录配置开始</ElButton>
        </div>
        <small>在后端 Windows 桌面编辑。退出 MAA 后，下次托管使用此账号的配置。</small>
        <div v-if="settings.backups?.length" class="maa-backups">
          <ElSelect v-model="selectedBackup" aria-label="MAA 配置备份" placeholder="选择备份时间" :disabled="opening || restoring">
            <ElOption v-for="point in settings.backups" :key="point.id" :value="point.id" :label="backupDate.format(point.createdAt)" />
          </ElSelect>
          <ElButton :disabled="!selectedBackup || opening" :loading="restoring" @click="restoreBackup">恢复配置</ElButton>
        </div>
      </template>
      <p v-else>原生配置由托管管理员维护。</p>
      <p v-if="notice" role="status">{{ notice }}</p>
    </template>
    <p v-else class="maa-settings-hint">改动只应用到此账号的运行。</p>
    <p v-if="settings?.legacy" class="maa-settings-hint">此账号沿用旧版设置。编辑并保存后将使用可视化任务设置。</p>
    <ElAlert v-if="error || (!settings?.native && draft === null)" type="error" :title="error || '无法编辑已保存的 MAA 任务设置。'" :closable="false" show-icon />
    <p v-else-if="loading" class="maa-settings-hint" role="status">正在读取任务设置…</p>
    <div v-if="tasks.length" class="maa-task-list">
      <details v-for="task in tasks" :key="task.key" class="maa-task" open>
        <summary>
          <span>{{ task.label }}</span>
          <span v-if="task.enabled !== undefined" class="maa-task-state">{{ task.enabled ? '已启用' : '未启用' }}</span>
        </summary>
        <p v-if="task.note" class="maa-settings-hint">{{ task.note }}</p>
        <div v-if="task.fields.length" class="maa-task-fields">
          <div v-for="field in task.fields" :key="field.key" class="maa-task-field">
            <span>{{ field.label }}</span>
            <ElSwitch v-if="field.kind === 'boolean'" :aria-label="field.label" :model-value="fieldValue(task, field) === true"
              :disabled="draft === null" @update:model-value="updateField(task, field, $event)" />
            <ElInputNumber v-else-if="field.kind === 'number'" :aria-label="field.label" :model-value="Number(fieldValue(task, field))"
              :min="field.min" :max="fieldMaximum(field)" :disabled="draft === null" controls-position="right" @update:model-value="updateField(task, field, $event)" />
            <ElSelect v-else-if="field.kind === 'select'" :aria-label="field.label" :model-value="fieldValue(task, field)"
              :disabled="draft === null" @update:model-value="updateField(task, field, $event)">
              <ElOption v-for="option in field.options" :key="`${typeof option.value}:${option.value}`" :label="option.label" :value="option.value" />
            </ElSelect>
            <template v-else-if="task.key === 'Fight' && field.key === 'stage'">
              <ElSelect :aria-label="field.label" :model-value="String(fieldValue(task, field))" filterable allow-create
                default-first-option clearable value-on-clear="" :disabled="draft === null" :loading="stageLoading"
                placeholder="选择或输入关卡码" @update:model-value="updateField(task, field, $event)">
                <ElOption v-for="option in stageOptions" :key="option.value" :label="option.label" :value="option.value" />
              </ElSelect>
              <small v-if="stageHint" class="maa-settings-hint">{{ stageHint }}</small>
            </template>
            <ElInput v-else :aria-label="field.label" :model-value="String(fieldValue(task, field))"
              :disabled="draft === null" @update:model-value="updateField(task, field, $event)" />
          </div>
        </div>
      </details>
    </div>
  </section>
</template>

<style scoped>
.maa-settings { display: grid; gap: 8px; width: 100%; }
.maa-native-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.maa-native-actions :deep(.el-button) { margin: 0; }
.maa-backups { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.maa-backups :deep(.el-select) { width: min(15rem, 100%); }
.maa-settings-hint { color: var(--mas-muted); font-size: 12px; margin: 0; }
.maa-task-list { border: 1px solid var(--mas-border); border-radius: 8px; }
.maa-task { padding: 8px 12px; }
.maa-task + .maa-task { border-top: 1px solid var(--mas-border); }
.maa-task summary { color: var(--mas-text); cursor: pointer; font-weight: 600; }
.maa-task-state { margin-inline-start: 8px; color: var(--mas-muted); font-size: 12px; font-weight: 400; }
.maa-task > p { margin-top: 8px; }
.maa-task-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); gap: 10px 16px; margin-top: 8px; }
.maa-task-field { display: grid; align-content: start; justify-items: start; gap: 5px; min-width: 0; }
.maa-task-field :deep(.el-input-number) { max-width: 100%; }
</style>
