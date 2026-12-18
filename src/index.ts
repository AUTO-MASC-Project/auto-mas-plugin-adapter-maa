import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import type { AccessService } from '@auto-mas/plugin-sdk/server/access'
import type { FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { createMaa, maaTaskSettings } from './shared/game-plugins/maa.ts'
import { mergeHostedMaaSettings, readHostedMaaSettings } from './shared/game-plugins/maa-managed-tasks.ts'
import type { ScriptManager } from '@auto-mas/plugin-sdk/server/script-manager'
import type { UiRegistry } from '@auto-mas/plugin-sdk/server/ui'
import type { Runner } from '@auto-mas/plugin-sdk/server/execution'
import { isNativeInstallation, maaCliKind, maaGuiKind, nativeAccountStatus, openNativeAccount, restoreNativeAccount, scriptGuiProgram } from './native-maa.ts'
import { createNativeProfileRoot } from './native-profiles.ts'
import { maaCliProvider, maaGuiProvider } from './maa-program.ts'
import type { Environment } from '@auto-mas/plugin-sdk/server/environment'
import type { Script } from '@auto-mas/plugin-sdk/server/execution'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export default function createFeature(runtime: FeatureRuntime) {
  const files = runtime.files.forPlugin('maa')
  const profileRoot = createNativeProfileRoot(files, runtime.dataDir)
  // Runs read stage open days through the registered `maa.stages` source, which owns the cloud access and its cache.
  let stageRegistry: UiRegistry | undefined
  const maa = createMaa(files, profileRoot, async server => stageRegistry?.resolveOptions('maa.stages', { values: { server } }))
  return adapterFeature(maa, { icon: new URL('./assets/maa.png', import.meta.url), apply(ctx) {
    ctx.inject(['mas.environment'], scope => {
      const environment = scope.get('mas.environment') as Environment
      scope.effect(() => environment.installations.register(maaGuiKind, maaGuiProvider))
      scope.effect(() => environment.installations.register(maaCliKind, maaCliProvider(files)))
    })
    ctx.inject(['mas.ui', 'mas.scripts'], scope => {
      const scripts = scope.get('mas.scripts') as ScriptManager
      const withProgram = <T extends Script>(script: T): T => {
        const installation = script.installationId ? scripts.installation(script.installationId) : undefined
        return installation ? { ...script, installation } : script
      }
      const ui = scope.get('mas.ui') as UiRegistry
      scope.effect(() => {
        stageRegistry = ui
        return () => { if (stageRegistry === ui) stageRegistry = undefined }
      })
      ui.fieldEditor(scope, 'maa-task-settings', {
        root: fileURLToPath(new URL('./client/', import.meta.url)), entry: 'maa-task-settings.js', access: {},
        hosted: { read: readHostedMaaSettings, merge: mergeHostedMaaSettings },
      })
      const nativeAccount = (input: Record<string, unknown>) => {
        const saved = typeof input.scriptId === 'string' && scripts.get(input.scriptId)
        const script = saved && withProgram(saved)
        const account = typeof input.accountId === 'string' && scripts.getAccount(input.accountId)
        if (!script || script.adapter !== maa.id || !isNativeInstallation(script.installation) || !account || account.scriptId !== script.id) {
          throw new Error('请选择原生模式托管下的已保存账号')
        }
        return { script, account }
      }
      ui.scope(scope, undefined, { 'maa.task.settings': async (input, actor, isCurrent) => {
        const saved = typeof input.scriptId === 'string' && scripts.get(input.scriptId)
        const script = saved && withProgram(saved)
        if (!script || script.adapter !== maa.id) throw new Error('未找到对应的 MAA 托管')
        const account = typeof input.accountId === 'string' ? scripts.getAccount(input.accountId) : undefined
        if (input.accountId !== undefined && (!account || account.scriptId !== script.id)) throw new Error('账号不属于该托管')
        const access = scope.get('mas.access') as AccessService | undefined
        const target = { scriptId: script.id, ...(account ? { accountId: account.id } : {}) }
        const workspace = { ...target, capability: 'workspace.manage' as const }
        const edit = { ...target, capability: 'accounts.edit' as const }
        const managesWorkspace = () => actor?.role !== 'user' || (!!access && 'accountLevel' in access && access.allows(actor, workspace))
        const canRead = () => isCurrent?.() !== false && (managesWorkspace() || (!!account && access?.allows(actor, edit)))
        if (!canRead()) throw new Error('无法读取此账号的任务设置')
        try {
          if (isNativeInstallation(script.installation)) {
            const canOpen = actor?.role === 'admin' && input.businessOnly !== true
            const status = account ? await nativeAccountStatus(profileRoot, script, account.id, canOpen) : { configured: false }
            if (!canRead()) throw new Error('托管授权已变更')
            return { native: true, tasks: [], canOpen, ...status }
          }
          const settings = await maaTaskSettings(files, script, account)
          if (!canRead()) throw new Error('托管授权已变更')
          return !managesWorkspace() || input.businessOnly === true ? { ...settings, tasks: settings.tasks.filter(task => task.key !== 'StartUp') } : settings
        } catch (error) {
          if (managesWorkspace()) throw error
          throw new Error('无法读取此账号的任务设置')
        }
      } }, { 'maa.native.open': async (input, actor, isCurrent) => {
        if (actor?.role !== 'admin') throw new Error('请使用管理员账号打开后端桌面窗口')
        const { script, account } = nativeAccount(input)
        const command = await scriptGuiProgram(script)
        if (isCurrent?.() === false) throw new Error('授权已变更')
        const runner = scope.get('mas.runner') as Runner
        const release = runner.claimInstallation(dirname(command))
        try {
          const backups = await openNativeAccount(profileRoot, script, account.id, input.seed, release, isCurrent)
          return { backups, message: '已在后端主机打开 MAA，设置完成后请退出窗口。' }
        }
        catch (error) { release(); throw error }
      }, 'maa.native.restore': async (input, actor, isCurrent) => {
        if (actor?.role !== 'admin') throw new Error('请使用管理员账号恢复原生配置')
        const { script, account } = nativeAccount(input)
        const command = await scriptGuiProgram(script)
        if (isCurrent?.() === false) throw new Error('授权已变更')
        const runner = scope.get('mas.runner') as Runner
        const release = runner.claimInstallation(dirname(command))
        try {
          return { backups: await restoreNativeAccount(profileRoot, script, account.id, input.backupId, isCurrent) }
        } finally { release() }
      } }, {
        queries: { 'maa.task.settings': input => {
          if (typeof input.scriptId !== 'string' || !/^[\w-]+$/u.test(input.scriptId)) return
          if (input.accountId === undefined || input.businessOnly !== true) return { capability: 'workspace.manage' as const, scriptId: input.scriptId }
          if (typeof input.accountId === 'string' && /^[\w-]+$/u.test(input.accountId)) {
            return { capability: 'accounts.edit' as const, scriptId: input.scriptId, accountId: input.accountId }
          }
        } },
      })
    })
  } })
}
