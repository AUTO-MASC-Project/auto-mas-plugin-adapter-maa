import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import type { AccessService } from '@auto-mas/plugin-sdk/server/access'
import { maa, maaProfiles, maaTaskSettings } from './shared/game-plugins/maa.ts'
import { scopedProfileOptions } from './shared/game-plugins/profile-options.ts'
import type { ScriptManager } from '@auto-mas/plugin-sdk/server/script-manager'
import type { UiRegistry } from '@auto-mas/plugin-sdk/server/ui'
import { createStageOptions } from './stage-options.ts'

export default function createFeature() {
  return adapterFeature(maa, { icon: new URL('./assets/maa.png', import.meta.url), apply(ctx) {
    scopedProfileOptions(ctx, maa.id, 'maa.profiles', maaProfiles)
    ctx.inject(['mas.ui', 'mas.scripts'], scope => {
      const scripts = scope.get('mas.scripts') as ScriptManager
      const ui = scope.get('mas.ui') as UiRegistry
      const stageOptions = createStageOptions()
      ui.scope(scope, undefined, { 'maa.task.settings': async (input, actor, isCurrent) => {
        const script = typeof input.scriptId === 'string' && scripts.get(input.scriptId)
        if (!script || script.adapter !== maa.id) throw new Error('未找到对应的 MAA 托管')
        const account = typeof input.accountId === 'string' ? scripts.getAccount(input.accountId) : undefined
        if (input.accountId && account?.scriptId !== script.id) throw new Error('账号不属于该托管')
        const delegated = actor?.role === 'user'
        const access = scope.get('mas.access') as AccessService | undefined
        const canRead = () => !delegated || (!!account && isCurrent?.() !== false && access?.allows(actor, { scriptId: script.id }))
        if (!canRead()) throw new Error('无法读取此账号的任务设置')
        try {
          const settings = await maaTaskSettings(script, account)
          if (!canRead()) throw new Error('托管授权已变更')
          return delegated || input.businessOnly === true ? { ...settings, tasks: settings.tasks.filter(task => task.key !== 'StartUp') } : settings
        } catch (error) {
          if (!delegated) throw error
          throw new Error('无法读取此账号的任务设置')
        }
      }, 'maa.stage.options': input => stageOptions(input.server) }, {}, {
        queries: { 'maa.stage.options': {}, 'maa.task.settings': input => typeof input.scriptId === 'string' && /^[\w-]+$/u.test(input.scriptId)
          ? { scriptId: input.scriptId } : undefined },
      })
    })
  } })
}
