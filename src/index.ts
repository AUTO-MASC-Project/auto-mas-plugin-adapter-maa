import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import type { FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { createMaa, maaTaskSettings } from './shared/game-plugins/maa.ts'
import { mergeMaaSettingsFor, readMaaSettingsFor, startUpLevel } from './shared/game-plugins/maa-managed-tasks.ts'
import { describeNativeTasks } from './native-fight.ts'
import { managedTaskForm, nativeTaskForm } from './task-form.ts'
import type { ScriptManager } from '@auto-mas/plugin-sdk/server/script-manager'
import type { UiRegistry } from '@auto-mas/plugin-sdk/server/ui'
import type { Runner } from '@auto-mas/plugin-sdk/server/execution'
import { isNativeInstallation, maaCliKind, maaGuiKind, nativeAccountConfig, nativeAccountStatus, openNativeAccount, restoreNativeAccount, scriptGuiProgram } from './native-maa.ts'
import { createNativeProfileRoot } from './native-profiles.ts'
import { maaCliProvider, maaGuiProvider } from './maa-program.ts'
import type { Environment } from '@auto-mas/plugin-sdk/server/environment'
import type { Script } from '@auto-mas/plugin-sdk/server/execution'
import { dirname } from 'node:path'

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
      const nativeAccount = (input: Record<string, unknown>) => {
        const saved = typeof input.scriptId === 'string' && scripts.get(input.scriptId)
        const script = saved && withProgram(saved)
        const account = typeof input.accountId === 'string' && scripts.getAccount(input.accountId)
        if (!script || script.adapter !== maa.id || !isNativeInstallation(script.installation) || !account || account.scriptId !== script.id) {
          throw new Error('请选择原生模式托管下的已保存账号')
        }
        return { script, account }
      }
      ui.formSource(scope, 'maa.task.settings', { kind: 'form', access: input => input.accountId === undefined ? 3 : 2,
        level: { read: readMaaSettingsFor, merge: mergeMaaSettingsFor }, load: async (input, actor, isCurrent) => {
        const saved = typeof input.scriptId === 'string' && scripts.get(input.scriptId)
        const script = saved && withProgram(saved)
        if (!script || script.adapter !== maa.id) throw new Error('未找到对应的 MAA 托管')
        const account = typeof input.accountId === 'string' ? scripts.getAccount(input.accountId) : undefined
        if (input.accountId !== undefined && (!account || account.scriptId !== script.id)) throw new Error('账号不属于该托管')
        const level = actor?.level ?? 1
        const checkCurrent = () => { if (isCurrent?.() === false) throw new Error('托管授权已变更') }
        // StartUp belongs to who maintains the environment (readMaaSettingsFor / mergeMaaSettingsFor).
        const forLevel = <T extends { key: string }>(tasks: T[]): T[] => level < startUpLevel ? tasks.filter(task => task.key !== 'StartUp') : tasks
        try {
          if (isNativeInstallation(script.installation)) {
            const canOpen = level >= 4
            const window = account && canOpen ? await nativeAccountStatus(profileRoot, script, account.id) : undefined
            const config = account ? await nativeAccountConfig(profileRoot, script.id, account.id) : undefined
            checkCurrent()
            return nativeTaskForm(config ? forLevel(describeNativeTasks(config.tasks, config)) : [], account !== undefined, window)
          }
          const { tasks, template } = await maaTaskSettings(files, script, account)
          checkCurrent()
          return managedTaskForm(forLevel(tasks), template)
        } catch (error) {
          // Messages may name files on the host.
          if (level >= 4) throw error
          throw new Error('无法读取此账号的任务设置')
        }
      } })
      // Opening and restoring the native window stay at the default level 4: both act on the host's desktop.
      ui.scope(scope, undefined, {}, { 'maa.native.open': async (input, _actor, isCurrent) => {
        const { script, account } = nativeAccount(input)
        const command = await scriptGuiProgram(script)
        if (isCurrent?.() === false) throw new Error('授权已变更')
        const runner = scope.get('mas.runner') as Runner
        const release = runner.claimInstallation(dirname(command))
        try {
          await openNativeAccount(profileRoot, script, account.id, input.seed, release, isCurrent)
          scope.logger('maa').info('已在本机打开账号「%s」的 MAA 编辑窗口', account.name)
          return { message: '已在后端主机打开 MAA，设置完成后请退出窗口。' }
        }
        catch (error) { release(); throw error }
      }, 'maa.native.restore': async (input, _actor, isCurrent) => {
        const { script, account } = nativeAccount(input)
        const command = await scriptGuiProgram(script)
        if (isCurrent?.() === false) throw new Error('授权已变更')
        const runner = scope.get('mas.runner') as Runner
        const release = runner.claimInstallation(dirname(command))
        try {
          await restoreNativeAccount(profileRoot, script, account.id, input.backupId, isCurrent)
          scope.logger('maa').info('已恢复账号「%s」的 MAA 模板', account.name)
          return { message: '已恢复 MAA 模板。' }
        } finally { release() }
      } })
    })
  } })
}
