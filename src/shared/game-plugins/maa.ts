import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, extname, isAbsolute, join, normalize } from 'node:path'
import { promisify } from 'node:util'
import { parse as parseYaml } from 'yaml'
import { parseMaaTaskLog } from '../../task-progress.ts'
import { createMaaObserver, isSixStarLine, maaFailureReason } from '../../maa-log.ts'
import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import type { NativeProfileRoot } from '../../native-profiles.ts'
import type { AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import { runProcess, type Account, type Script } from '@auto-mas/plugin-sdk/server/execution'
import type { RunOptions } from '@auto-mas/plugin-sdk/server/run-lifecycle'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { configName, existingPath, optionalText } from '@auto-mas/plugin-sdk/server/native-program'
import { profileOption, profileSource } from '@auto-mas/plugin-sdk/server/profile-options'
import type { OptionContext, OptionSourceSpec } from '@auto-mas/plugin-sdk/server/option-sources'
import type { FieldOption, OptionResult } from '@auto-mas/plugin-sdk/server/fields'
import {
  compileManagedMaaTasks, describeManagedMaaTasks, maaClientType, maaFightFields, maaGameClock, maaPlanFromLegacy, maaTaskOverrides, maaTaskTags,
  maaTemplateClient, migrateLegacyMaaAccount, normalizeManagedMaaSettings, readMaaFight, staticMaaFight, type MaaFight,
  type TaskRow,
} from './maa-managed-tasks.ts'
import { activityGroup, chooseStage, isLatestStage, isRegularStage, regularStageOptions, stageOpen, weekdayName } from './maa-stages.ts'
import { gameDay } from '@auto-mas/plugin-sdk/server/game-clock'

import { isNativeInstallation, maaCliKind, maaGuiKind, maaGuiProgram, nativeAccountConfig, nativeProgram, runNative, targetSerial, validateNative } from '../../native-maa.ts'
import type { InstallationSnapshot } from '@auto-mas/plugin-sdk/server/environment'
import { errorText, runLogger, type RunLogger } from '@auto-mas/plugin-sdk/server/logging'

const fileExtensions = ['.json', '.toml', '.yaml', '.yml']
const executableNames = ['maa', 'maa.exe', 'maa-cli', 'maa-cli.exe']
const coreLibrary = process.platform === 'win32' ? 'MaaCore.dll' : process.platform === 'darwin' ? 'libMaaCore.dylib' : 'libMaaCore.so'
const exec = promisify(execFile)

function legacyTaskName(config: Input, account: Input) {
  const task = optionalText(account, 'task') || optionalText(config, 'task')
  return task ? configName(task, '任务') : undefined
}

type CliProgram = Pick<InstallationSnapshot, 'kind' | 'path'> | undefined

/** maa-cli of the script's program, with the configuration and data directories of the script. */
export function maaInstallation(program: CliProgram, config: Input) {
  if (!program || program.kind !== maaCliKind) throw new Error('请在托管配置中选择 maa-cli 脚本程序')
  const command = program.path
  const configRoot = optionalText(config, 'configRoot')
  const dataRoot = optionalText(config, 'dataRoot')
  const env = {
    ...(configRoot ? { MAA_CONFIG_DIR: configRoot } : {}),
    ...(dataRoot ? { MAA_DATA_DIR: dataRoot } : {}),
  }
  return { command, env: configRoot || dataRoot ? env : undefined }
}

export async function cliDirectories(files: PluginFiles, dataRoot?: string) {
  // Separate the caches of independently selected MaaCore installations, as before.
  const path = dataRoot && normalize(dataRoot)
  const key = path ? createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex') : 'default'
  const [state, cache] = await Promise.all([files.data('cli', key, 'state'), files.data('cli', key, 'cache')])
  return { MAA_STATE_DIR: state, MAA_CACHE_DIR: cache }
}

function launchMaa(program: CliProgram, config: Input, account: Input, task: string, address?: string) {
  const profile = optionalText(account, 'profile') || optionalText(config, 'profile')
  const args = ['run', task, '--batch']
  if (profile) args.push('--profile', configName(profile, '设备配置'))
  if (address) {
    if (!/^[\w.:[\]-]{1,256}$/u.test(address) || address.startsWith('-')) throw new Error('MAA 的 ADB 设备地址或序列号无效')
    args.push('--addr', address)
  }
  return { ...maaInstallation(program, config), args }
}

async function isFile(path: string) {
  return (await stat(path).catch(error => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
    throw error
  }))?.isFile() === true
}

export async function commandPath(value: string) {
  if (!isAbsolute(value) && !executableNames.includes(value.toLowerCase())) throw new Error('请选择 maa-cli 的可执行文件')
  const names = value === 'maa' ? ['maa', 'maa-cli'] : [value]
  const paths = isAbsolute(value) ? [value] : (process.env.PATH ?? '').split(delimiter).flatMap(directory => {
    if (!isAbsolute(directory)) return []
    return names.map(name => join(directory, process.platform === 'win32' && !extname(name) ? `${name}.exe` : name))
  })
  let gui = false
  for (const candidate of paths) {
    if (!await isFile(candidate)) continue
    if (basename(candidate).toLowerCase() === 'maa.exe' && await isFile(join(dirname(candidate), 'MAA.deps.json')) && await isFile(join(dirname(candidate), 'MAA.dll'))) {
      gui = true
      continue
    }
    if (await access(candidate, constants.X_OK).then(() => true, () => false)) return candidate
  }
  if (gui) throw new Error('当前路径是 Windows 图形版 MAA.exe，请选择独立的 maa-cli 可执行文件')
  throw new Error('找不到 maa-cli 可执行文件，请设置路径或将 maa/maa-cli 加入 PATH')
}

/** The MAA profiles folder of the effective configuration, or null in native mode where profiles do not apply. */
function maaProfileDirectory(files: PluginFiles) {
  // key, watch and resolve of one query share the lookup, which starts maa-cli.
  const lookups = new WeakMap<OptionContext, Promise<string | null>>()
  return (context: OptionContext) => {
    let lookup = lookups.get(context)
    if (!lookup) {
      const { config, installation } = context
      lookup = installation?.kind !== maaCliKind ? Promise.resolve(null)
        : maaConfigReader(files, {}, maaInstallation(installation, config), undefined, undefined, context.signal).root().then(root => join(root, 'profiles'))
      lookups.set(context, lookup)
    }
    return lookup
  }
}

const stageFeed = 'https://api.maa.plus/MaaAssistantArknights/api/gui/StageActivityV2.json'

/** The catalog region of a stage query: `server` (runs), else the client type of the edited or saved account. */
async function stageServer({ values, account, script, installation }: OptionContext, profileRoot: NativeProfileRoot) {
  const native = !values.server && account && script && isNativeInstallation(installation)
    ? (await nativeAccountConfig(profileRoot, script.id, account.id))?.client : undefined
  // The StartUp override wins over the server MAA itself uses.
  const server = typeof values.server === 'string' && values.server ? values.server
    : maaClientType({ ...record(account?.accountConfig), ...native ? { maaClient: native } : {},
      ...values.taskSettings !== undefined ? { taskSettings: values.taskSettings } : {} })
  return server === 'Bilibili' ? 'Official' : server
}

function activityTime(value: unknown, offset: number) {
  if (typeof value !== 'string' || !/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/u.test(value)) return NaN
  return Date.parse(value.replaceAll('/', '-').replace(' ', 'T') + 'Z') - offset * 3_600_000
}

/** Side-story stages of `server` from the MAA cloud catalog; those not open right now are listed as disabled. */
async function activityStages(context: OptionContext, server: string) {
  const catalog = record(await context.fetch.json(stageFeed, { ttlMs: 30 * 60_000 })) ?? {}
  if (!record(record(catalog.Official)?.sideStoryStage)) throw new Error('活动关卡目录无效')
  const region = record(catalog[server])
  const entries = record(region?.sideStoryStage)
  if (!entries) {
    context.stale('MAA 云端没有该服务器的活动关卡，仅列出常驻关卡')
    return []
  }
  const open = new Map<string, FieldOption>()
  const closed = new Map<string, FieldOption>()
  const now = Date.now()
  for (const entry of Object.values(entries)) {
    const { Activity, Stages } = record(entry) ?? {}
    const { UtcStartTime, UtcExpireTime, TimeZone, StageName } = record(Activity) ?? {}
    const offset = typeof TimeZone === 'number' ? TimeZone : 8
    const start = activityTime(UtcStartTime, offset)
    const end = activityTime(UtcExpireTime, offset)
    if (!Array.isArray(Stages) || Number.isNaN(start) || Number.isNaN(end)) continue
    const active = start <= now && now < end
    const state = active ? '' : now < start ? '未开始' : '已结束'
    const name = typeof StageName === 'string' && StageName ? StageName : ''
    for (const stage of Stages) {
      const { Value, Display } = record(stage) ?? {}
      if (typeof Value !== 'string' || !Value || open.has(Value) || (!active && closed.has(Value))) continue
      const description = [name, state].filter(Boolean).join(' · ')
      ;(active ? open : closed).set(Value, { value: Value, label: typeof Display === 'string' && Display ? Display : Value, group: activityGroup,
        ...description ? { description } : {}, ...active ? {} : { disabled: true } })
    }
  }
  // A rerun of an old stage is open even though its first run ended.
  return [...open.values(), ...[...closed.values()].filter(option => !open.has(String(option.value)))]
}

/** Activity stage codes of the catalog mapped to whether they are open now; undefined when the catalog could not be read. */
export function activityAvailability(result: OptionResult | undefined): ReadonlyMap<string, boolean> | undefined {
  if (!result || result.state === 'failed' || !result.applicable) return undefined
  const activities = result.options.filter(option => option.group === activityGroup)
  if (!activities.length && result.state === 'stale') return undefined
  return new Map(activities.map(option => [String(option.value), option.disabled !== true]))
}

const stageSource = (profileRoot: NativeProfileRoot): OptionSourceSpec => ({
  cache: { key: context => stageServer(context, profileRoot) },
  cloud: ['api.maa.plus'],
  fallback: regularStageOptions,
  async resolve(context) {
    const activities = await activityStages(context, await stageServer(context, profileRoot)).catch(error => {
      context.stale(`${error instanceof Error ? error.message : String(error)}，仅列出常驻关卡`)
      return []
    })
    return [...activities, ...regularStageOptions.filter(stage => !activities.some(activity => activity.value === stage.value))]
  },
})

async function findConfig(directory: string, name: string, label: string, required = true) {
  const files = await Promise.all(fileExtensions.map(async ext => {
    const path = join(directory, `${name}${ext}`)
    return await isFile(path) ? path : undefined
  }))
  const matches = files.filter(path => path !== undefined)
  if (required && !matches.length) throw new Error(`${label}不存在，请检查名称和 maa-cli 配置目录`)
  if (matches.length > 1) throw new Error(`${label}有多个同名文件，请为各配置使用不同名称`)
  return matches[0]
}

function record(value: unknown): Input | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : undefined
}

function withLoginSelector(task: Input, loginAccount: string) {
  const tasks = Array.isArray(task.tasks) ? task.tasks : []
  const first = record(tasks[0])
  const params = record(first?.params)
  const conditional = first?.variants !== undefined && (!Array.isArray(first.variants) || first.variants.length > 0)
  const disabled = params?.enable !== undefined && params.enable !== true
  if (first?.type !== 'StartUp' || conditional || disabled) {
    throw new Error('已指定登录账号，账号任务需要先启用无条件的启动游戏（StartUp）')
  }
  const patchParams = (entry: Input) => {
    const params = record(entry.params)
    if (entry.params !== undefined && !params) throw new Error('MAA StartUp 的 params 必须是对象')
    return { ...entry, params: { ...params, account_name: loginAccount } }
  }
  // Every later StartUp must use the same selector, including its variants.
  return { ...task, tasks: tasks.map(value => {
    const item = record(value)
    if (item?.type !== 'StartUp') return value
    const result = patchParams(item)
    if (item.variants !== undefined) {
      if (!Array.isArray(item.variants) || item.variants.some(variant => !record(variant))) throw new Error('MAA StartUp 的 variants 必须是对象列表')
      return { ...result, variants: item.variants.map(patchParams) }
    }
    return result
  }) }
}

function maaConfigReader(files: PluginFiles, script: Pick<Script, 'env'>, installation: ReturnType<typeof maaInstallation>, command?: string, cwd?: string, signal?: AbortSignal) {
  const env = installation.env
  const query = async (args: string[], label: string) => {
    const executable = command ?? await commandPath(installation.command)
    const directories = await cliDirectories(files, env?.MAA_DATA_DIR)
    try {
      const { stdout } = await exec(executable, args, { cwd, env: { ...process.env, ...script.env, ...env, ...directories }, signal, windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 })
      return stdout.trim()
    } catch {
      signal?.throwIfAborted()
      throw new Error(label)
    }
  }
  const root = async () => existingPath(env?.MAA_CONFIG_DIR || await query(['dir', 'config'], '无法查询 maa-cli 配置目录，请检查所选 CLI 或指定目录'), 'maa-cli 配置目录', true)
  const readConfig = async (path: string, label: string) => {
    try {
      const ext = extname(path)
      const content = ext === '.toml' ? await query(['convert', path, '-f', 'json'], `maa-cli 无法转换${label}`) : await readFile(path, { encoding: 'utf8', signal })
      const input = content.replace(/^\uFEFF/u, '')
      const value = record(ext === '.json' || ext === '.toml' ? JSON.parse(input) : parseYaml(input, { maxAliasCount: 25 }))
      if (!value) throw new Error('Invalid configuration object')
      return value
    } catch {
      signal?.throwIfAborted()
      throw new Error(`${label}内容无效，请检查文件格式`)
    }
  }
  return { root, readConfig }
}

/** The account's task file, the template of its maa-cli runs; read again each time, so edits to the file apply. */
async function readLegacyTask(root: string, name: string, reader: ReturnType<typeof maaConfigReader>, allowCliConversion = true) {
  const path = await findConfig(join(root, 'tasks'), name, '旧版 MAA 任务配置', false)
  if (!path || (!allowCliConversion && extname(path) === '.toml')) return undefined
  const task = await reader.readConfig(path, '旧版 MAA 任务配置')
  if (!Array.isArray(task.tasks)) throw new Error('旧版 MAA 任务配置缺少任务列表')
  return task
}

async function maaAccountTags(files: PluginFiles, config: Input, account: Input) {
  if (config.mode === 'native') return [{ text: 'MAA 原生', tone: 'info' as const }]
  const name = legacyTaskName(config, account)
  const fight = readMaaFight(account)
  const alternates = fight.candidates.slice(1).map(candidate => candidate.stage)
  if (!name) return maaTaskTags(compileManagedMaaTasks(account.taskSettings, undefined, staticMaaFight(fight)), alternates)

  // Listing accounts must not launch maa-cli to locate or convert an external configuration.
  const root = optionalText(config, 'configRoot')
  if (root) {
    // Reads a JSON or YAML file only, so maa-cli itself is not needed here.
    const reader = maaConfigReader(files, {}, { command: '', env: undefined })
    const task = await readLegacyTask(root, name, reader, false).catch(() => undefined)
    if (task) {
      try { return maaTaskTags(compileManagedMaaTasks(account.taskSettings, task, staticMaaFight(fight)), alternates) }
      catch { return maaTaskTags(task) }
    }
  }
  return [{ text: '任务：外部配置', tone: 'info' as const }]
}

async function legacyTaskForEditor(files: PluginFiles, script: Script, account: Input) {
  const config = record(script.adapterConfig) ?? {}
  try {
    const name = legacyTaskName(config, account)
    if (!name) return undefined
    const reader = maaConfigReader(files, script, maaInstallation(script.installation, config), undefined, script.cwd)
    return await readLegacyTask(await reader.root(), name, reader)
  } catch {
    // A stale external configuration must not prevent opening or editing the account.
    return undefined
  }
}

/**
 * The rows of the task form. An account with a task file shows the file read now (the template, `template: 'file'`); the
 * form draws the saved overrides over it. `template: 'unreadable'` means the file exists by name but cannot be read here.
 */
export async function maaTaskSettings(files: PluginFiles, script: Script, selected?: Account): Promise<{ tasks: TaskRow[]; template?: 'file' | 'unreadable' }> {
  const account = record(selected?.accountConfig) ?? {}
  const named = legacyTaskName(record(script.adapterConfig) ?? {}, account)
  const base = named ? await legacyTaskForEditor(files, script, account) : undefined
  return { tasks: describeManagedMaaTasks(base), ...named ? { template: base ? 'file' : 'unreadable' } : {} }
}

const stageName = (selected: string, stage: string) => selected === stage ? `「${stage}」` : `「${selected}」（${stage}）`

/** Reads the MAA stage catalog of a server: the `maa.stages` option source. */
export type StageCatalog = (server: string) => Promise<OptionResult | undefined>

/**
 * Today's Fight values: the first of the stage and its alternates open on the run's game day, as the original's StagePlan
 * (docs/contracts/plans.md §3.2). Open days come from `maa.stages`; codes it does not know are left to MAA.
 */
async function todayFight(script: Script, stages: StageCatalog | undefined, logger: RunLogger): Promise<MaaFight> {
  const account = record(script.accountConfig) ?? {}
  const { candidates, ...fight } = readMaaFight(account)
  const checked = [...candidates.map(candidate => candidate.stage), ...fight.remainStage ? [fight.remainStage] : []]
  if (!checked.length) return fight
  const day = script.day ?? gameDay(maaGameClock(account))
  const activities = checked.every(isRegularStage) ? undefined
    : activityAvailability(await stages?.(maaClientType(account)).catch(error => { logger.debug(`读取活动关卡失败：${errorText(error)}`); return undefined }))
  if (!activities && !checked.every(stage => isRegularStage(stage) || isLatestStage(stage))) logger.warn('无法读取活动关卡的开放时间，活动关卡按开放处理')
  const result: MaaFight = { ...fight }
  if (candidates.length) {
    const choice = chooseStage(candidates, day.weekday, activities)
    result.stage = choice.stage
    const skipped = choice.skipped.length ? `（${choice.skipped.join('；')}）` : ''
    logger[choice.chosen ? 'info' : 'warn'](choice.chosen ? `理智作战：${weekdayName(day.weekday)}使用${choice.chosen.label}${stageName(choice.chosen.stage, choice.stage!)}${skipped}`
      : `理智作战：今天（${weekdayName(day.weekday)}）没有开放的关卡，跳过日常作战${skipped}`)
  }
  if (fight.remainStage) {
    const remain = stageOpen(fight.remainStage, day.weekday, activities)
    if (remain.open) {
      result.remainStage = remain.stage
      if (remain.stage !== fight.remainStage) logger.info(`剩余理智关卡${stageName(fight.remainStage, remain.stage)}`)
    } else {
      logger.warn(`剩余理智关卡「${fight.remainStage}」${remain.reason}，本次不使用`)
      delete result.remainStage
    }
  }
  return result
}

async function resolveMaaRun(files: PluginFiles, script: Script, signal?: AbortSignal, address?: string, fight?: MaaFight, logger?: RunLogger) {
  signal?.throwIfAborted()
  const account = record(script.accountConfig) ?? {}
  const config = record(script.adapterConfig) ?? {}
  const settings = account.taskSettings
  const legacyName = legacyTaskName(config, account)
  const launch = launchMaa(script.installation, config, account, '', address)
  const command = await commandPath(launch.command)
  const cwd = script.cwd ? await existingPath(script.cwd, 'MAA 工作目录', true) : undefined
  const env = launch.env
  if (env?.MAA_DATA_DIR) {
    const data = await existingPath(env.MAA_DATA_DIR, 'MaaCore 数据目录', true)
    if (!await isFile(join(data, 'lib', coreLibrary))) throw new Error(`MaaCore 数据目录缺少 lib/${coreLibrary}`)
    await existingPath(join(data, 'resource'), 'MaaCore 资源目录', true)
  }
  const reader = maaConfigReader(files, script, launch, command, cwd, signal)
  const profile = optionalText(account, 'profile') || optionalText(config, 'profile')
  const root = profile || env?.MAA_CONFIG_DIR ? await reader.root() : legacyName ? await reader.root().catch(() => {
    signal?.throwIfAborted()
    return undefined
  }) : undefined
  if (root) {
    const profilePath = await findConfig(join(root, 'profiles'), profile || 'default', 'MAA 设备配置', !!profile)
      ?? await findConfig(root, 'asst', 'MAA 设备配置', false)
    if (profilePath) {
      const device = await reader.readConfig(profilePath, 'MAA 设备配置')
      if (device.connection !== undefined && !record(device.connection)) throw new Error('MAA 设备配置中的 connection 必须是对象')
      const path = optionalText(record(device.connection) ?? {}, 'adb_path')
      if (path && isAbsolute(path) && !await isFile(path)) throw new Error('MAA 设备配置里的 ADB 程序不存在')
    }
  }
  const legacyTask = root && legacyName ? await readLegacyTask(root, legacyName, reader) : undefined
  if (legacyName && !legacyTask) logger?.warn(`找不到 MAA 任务文件「${legacyName}」，本次按 MASuzuran 的任务设置运行`)
  const configured = fight ?? staticMaaFight(readMaaFight(account))
  // The task file is the template; the account's task settings and Fight fields override it key by key.
  const task = compileManagedMaaTasks(settings, legacyTask, configured, logger?.warn)
  const loginAccount = optionalText(script, 'loginAccount')
  return { command, args: launch.args, cwd, env, loginAccount, task: loginAccount ? withLoginSelector(task, loginAccount) : task }
}

async function validateMaaRun(files: PluginFiles, profileRoot: NativeProfileRoot, script: Script, signal?: AbortSignal) {
  if (isNativeInstallation(script.installation)) { await validateNative(profileRoot, script); return }
  await resolveMaaRun(files, script, signal)
}

async function runMaa(files: PluginFiles, profileRoot: NativeProfileRoot, stages: StageCatalog | undefined, script: Script, options: RunOptions) {
  const logger = runLogger(options)
  if (isNativeInstallation(script.installation)) {
    const saved = record(script.accountConfig) ?? {}
    const native = script.accountId ? await nativeAccountConfig(profileRoot, script.id, script.accountId) : undefined
    const account: Input = { ...saved, ...native?.client ? { maaClient: native.client } : {} }
    // The host counted the day by the server known when the account was saved.
    const day = maaClientType(account) === maaClientType(saved) ? script.day : undefined
    const fight = await todayFight({ ...script, accountConfig: account, day }, stages, logger)
    return runNative(profileRoot, script, options, { fight, tasks: maaTaskOverrides(saved.taskSettings) })
  }
  const fight = await todayFight(script, stages, logger)
  const { loginAccount, task, ...run } = await resolveMaaRun(files, script, options.signal, targetSerial(options.target), fight, logger)
  const types = (Array.isArray(task.tasks) ? task.tasks : []).map(item => record(item)?.type).filter(type => typeof type === 'string')
  logger.debug(`使用 maa-cli${script.installation?.version ? ` ${script.installation.version}` : ''}，任务：${types.join('、') || '无'}`)
  // maa-cli emits task progress at Info, above its default Warn filter.
  const directories = await cliDirectories(files, run.env?.MAA_DATA_DIR)
  const launch = { ...script, ...run, env: { ...script.env, ...run.env, ...directories, MAA_LOG: 'info' } }
  const directory = await files.work()
  const path = join(directory, 'task.json')
  try {
    await writeFile(path, JSON.stringify(task), { mode: 0o600, signal: options.signal })
    const args = [...run.args]
    args[1] = path
    const seen: string[] = []
    let sixStar = false
    const log = (line: string) => {
      const text = loginAccount ? line.replaceAll(loginAccount, '[已隐藏账号]') : line
      if (seen.length < 1000) seen.push(text)
      if (!sixStar && isSixStarLine(text)) {
        sixStar = true
        options.notice?.({ key: 'six-star', title: '喜报：公招出六星', body: '本次自动代理的公开招募出现了六星干员。' })
      }
      options.log(text)
    }
    try {
      await runProcess({ ...launch, args }, { ...options, log })
    } catch (error) {
      options.signal.throwIfAborted()
      const reason = maaFailureReason(seen)
      if (reason && error instanceof Error && !error.message.includes(reason)) error.message = `${error.message}（${reason}）`
      throw error
    }
  } finally {
    await rm(path, { force: true })
    await rmdir(directory)
  }
}

function maaFromLegacy(legacy: { type: string; config: Input }, scope: 'script' | 'account'): Input {
  const { type, config } = legacy
  if (type === 'MaaConfig' && scope === 'script') {
    // The original drove the Windows GUI from Info.Path; that directory is registered as a script program, not here.
    return {}
  }
  if (type === 'MaaUserConfig' && scope === 'account') {
    const info = record(config.Info) ?? {}
    const login = optionalText(info, 'Id')
    const server = optionalText(info, 'Server') || 'Official'
    // The original keeps full phone numbers; the official client is selected by a masked form.
    const loginAccount = !login || login.includes('[redacted]') ? ''
      : server === 'Official' && /^\d{11}$/u.test(login) ? `${login.slice(0, 3)}****${login.slice(-4)}` : login
    return { ...(loginAccount ? { loginAccount } : {}), ...migrateLegacyMaaAccount(config) }
  }
  return {}
}

const cliSection = 'maa-cli 选项'
const taskSection = 'MAA 任务'
const fightSection = '理智作战'

const spec: Omit<AdapterSpec, 'run'> = {
  id: 'maa', title: '明日方舟 · MAA', group: '游戏专项',
  isolation: { mode: 'copy' },
  parseTaskLog: parseMaaTaskLog,
  // The original defaults: RunTimesLimit 3 and a 10 minute idle limit for the daily phase.
  runDefaults: { attempts: 3, idleMinutes: 10 },
  observeLog: () => createMaaObserver(),
  fromLegacy: maaFromLegacy,
  description: '使用 maa-cli 或 Windows 原生 MAA 执行账号任务。',
  installation: { kinds: [maaCliKind, maaGuiKind], required: true },
  targets: { supports: [{ kind: 'emulator' }, { kind: 'other', note: '由 MAA 按自身设备配置连接' }], games: ['arknights'] },
  notices: [{ key: 'six-star', title: '公招出六星', level: 'success', description: '自动公招出现六星干员时提醒' }],
  exceptions: [{
    kind: 'option.cloud',
    summary: '关卡列表中的活动关卡从 MAA 云端读取',
    reason: '活动关卡只发布在 MAA 云端',
    scope: ['maa.stages'],
  }, {
    kind: 'option.hardcoded',
    summary: '关卡列表中的常驻关卡写在插件里，云端不可用时只列出它们',
    reason: '常驻关卡没有可读的本地数据文件',
    scope: ['maa.stages'],
  }],
  gameClock: ({ account }) => maaGameClock(account),
  plans: {
    fromLegacy: (legacy, scope) => scope === 'plan' && legacy.type === 'MaaPlanConfig' ? maaPlanFromLegacy(legacy.config) : undefined,
  },
  scriptFields: [
    { key: 'configRoot', label: 'maa-cli 配置目录（可选）', kind: 'hostpath', directory: true, level: 4, section: cliSection },
    { key: 'dataRoot', label: 'MaaCore 数据目录（可选）', kind: 'hostpath', directory: true, level: 4, section: cliSection,
      hint: '选择包含 lib 和 resource 的目录。自定义目录中的 MaaCore 不随脚本程序更新。' },
    { key: 'profile', label: '设备配置名（可选）', level: 3, section: cliSection,
      pattern: '(?!-)[^/\\\\:*?"<>|]*[^/\\\\:*?"<>|.]', patternHint: '不能以 - 开头或以 . 结尾，不能含 / \\ : * ? " < > |' },
  ],
  scriptSections: [
    { title: cliSection, description: '仅在脚本程序为 maa-cli 时生效：配置、数据目录和设备配置，留空使用默认位置。图形版 MAA 保存托管后，在账号编辑页点击「用 MAA 编辑」。', collapsed: true },
  ],
  accountFields: [
    { key: 'loginAccount', label: '登录账号', level: 2, section: '登录凭证', hint: '已登录账号的唯一识别值或尾号，运行时自动切换。' },
    { ...profileOption('profile', '设备配置名覆盖（可选）', 'maa.profiles', 'scriptId'), level: 3, section: '运行设备' },
    { key: 'taskSettings', label: 'MAA 任务配置', kind: 'form', form: 'maa.task.settings', maxLength: 16 * 1024, section: taskSection },
    ...maaFightFields(fightSection),
  ],
  accountSections: [
    { title: taskSection, level: 2, description: '这个账号要执行的 MAA 任务及其参数。' },
    { title: fightSection, level: 2, description: '理智作战的关卡与消耗，可在计划表中按天安排，理智作战启用时生效。使用图形版 MAA 或任务文件时，填写的项优先，留空的项沿用 MAA。' },
  ],
  prepare: async (input, previous, context) => {
    const program = context?.installation
    // `mode` follows the selected program; account tags only see the saved configuration.
    if (isNativeInstallation(program)) {
      await nativeProgram(maaGuiProgram(program!))
      return { ...previous, mode: 'native' }
    }
    if (program) await commandPath(maaInstallation(program, {}).command)
    const rawConfigRoot = optionalText(input, 'configRoot')
    const configRoot = rawConfigRoot ? await existingPath(rawConfigRoot, 'maa-cli 配置目录', true) : ''
    const rawDataRoot = optionalText(input, 'dataRoot')
    const dataRoot = rawDataRoot ? await existingPath(rawDataRoot, 'MaaCore 数据目录', true) : ''
    const profile = optionalText(input, 'profile')
    if (profile) configName(profile, '设备配置')
    return { mode: 'cli', configRoot, dataRoot, profile, ...(typeof previous?.task === 'string' ? { task: previous.task } : {}) }
  },
}

export function createMaa(files: PluginFiles, profileRoot: NativeProfileRoot, stages?: StageCatalog): AdapterSpec {
  return { ...spec,
    optionSources: {
      'maa.profiles': profileSource(maaProfileDirectory(files), fileExtensions),
      'maa.stages': stageSource(profileRoot),
    },
    accountTags: (config, account) => maaAccountTags(files, config, account),
    validateRun: (script, signal) => validateMaaRun(files, profileRoot, script, signal),
    run: (script, options) => runMaa(files, profileRoot, stages, script, options),
    async prepareAccount(script, input, previous = {}, accountId) {
      // `task` names the account's task file, the template of its maa-cli runs; it is not an editable field.
      const { task } = previous
      const settings = input.taskSettings ?? previous.taskSettings
      const fight = readMaaFight(input)
      const normalized = settings === undefined ? undefined : normalizeManagedMaaSettings(settings)
      // `maaClient` is the template's server when the account was saved, for the game clock only; runs read it again.
      let maaClient: unknown = previous.maaClient
      if (isNativeInstallation(script.installation)) {
        const native = accountId ? await nativeAccountConfig(profileRoot, script.id, accountId) : undefined
        maaClient = native?.client ?? maaClient
      } else if (legacyTaskName(record(script.adapterConfig) ?? {}, previous)) {
        const base = await legacyTaskForEditor(files, script, previous)
        if (base) maaClient = maaTemplateClient(base) ?? maaClient
        if (normalized !== undefined) compileManagedMaaTasks(normalized, base, staticMaaFight(fight))
      } else if (normalized !== undefined) {
        compileManagedMaaTasks(normalized, undefined, staticMaaFight(fight))
      }
      return { ...input, ...task !== undefined ? { task } : {}, ...normalized !== undefined ? { taskSettings: normalized } : {},
        ...typeof maaClient === 'string' ? { maaClient } : {} }
    },
  }
}
