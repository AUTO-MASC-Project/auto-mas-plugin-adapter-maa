import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import type { FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { createMaa, maaTaskSettings } from './shared/game-plugins/maa.ts'
import { mergeMaaSettingsFor, readMaaSettingsFor, startUpLevel } from './shared/game-plugins/maa-managed-tasks.ts'
import { describeNativeTasks } from './native-fight.ts'
import type { ScriptManager } from '@auto-mas/plugin-sdk/server/script-manager'
import type { UiRegistry } from '@auto-mas/plugin-sdk/server/ui'
import type { Runner } from '@auto-mas/plugin-sdk/server/execution'
import { isNativeInstallation, maaCliKind, maaGuiKind, nativeAccountConfig, nativeAccountStatus, openNativeAccount, restoreNativeAccount, scriptGuiProgram } from './native-maa.ts'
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
        root: fileURLToPath(new URL('./client/', import.meta.url)), entry: 'maa-task-settings.js',
        level: { read: readMaaSettingsFor, merge: mergeMaaSettingsFor },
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
        const level = actor?.level ?? 1
        const checkCurrent = () => { if (isCurrent?.() === false) throw new Error('托管授权已变更') }
        // StartUp belongs to who maintains the environment (readMaaSettingsFor / mergeMaaSettingsFor).
        const forLevel = <T extends { tasks: { key: string }[] }>(settings: T): T =>
          level < startUpLevel ? { ...settings, tasks: settings.tasks.filter(task => task.key !== 'StartUp') } : settings
        try {
          if (isNativeInstallation(script.installation)) {
            const canOpen = level >= 4
            const status = account ? await nativeAccountStatus(profileRoot, script, account.id, canOpen) : { configured: false }
            const config = account ? await nativeAccountConfig(profileRoot, script.id, account.id) : undefined
            checkCurrent()
            return forLevel({ native: true, tasks: config ? describeNativeTasks(config.tasks, config) : [], canOpen, ...status })
          }
          const settings = await maaTaskSettings(files, script, account)
          checkCurrent()
          return forLevel(settings)
        } catch (error) {
          // Messages may name files on the host.
          if (level >= 4) throw error
          throw new Error('无法读取此账号的任务设置')
        }
      } }, { 'maa.native.open': async (input, _actor, isCurrent) => {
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
      }, 'maa.native.restore': async (input, _actor, isCurrent) => {
        const { script, account } = nativeAccount(input)
        const command = await scriptGuiProgram(script)
        if (isCurrent?.() === false) throw new Error('授权已变更')
        const runner = scope.get('mas.runner') as Runner
        const release = runner.claimInstallation(dirname(command))
        try {
          return { backups: await restoreNativeAccount(profileRoot, script, account.id, input.backupId, isCurrent) }
        } finally { release() }
      } }, {
        // Opening and restoring the native window stay at the default level 4: both act on the host's desktop.
        queries: { 'maa.task.settings': input => input.accountId === undefined ? 3 : 2 },
      })
    })
  } })
}
