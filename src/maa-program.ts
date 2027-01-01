import { execFile } from 'node:child_process'
import { chmod, copyFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { fileVersion, releaseUpdater, type GithubResource, type InstallationProvider } from '@auto-mas/plugin-sdk/server/environment'
import { compareMirrorVersions, hostMirrorPlatform } from '@auto-mas/plugin-sdk/server/mirrorchyan'
import { runProcess } from '@auto-mas/plugin-sdk/server/execution'
import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import { cliDirectories, commandPath } from './shared/game-plugins/maa.ts'
import { maaGuiProgram, nativeProgram } from './native-maa.ts'
import { assertWindowsProgramIdle } from '@auto-mas/plugin-sdk/server/native-program'
import { runLogger } from '@auto-mas/plugin-sdk/server/logging'

/**
 * MAA 的两类脚本程序。图形版在运行前从 Mirror酱或 GitHub 更新，应关闭 MAA 自己的自动更新，避免两边同时写入；
 * 用户也可以选「不更新」，完全交给 MAA。maa-cli 从 GitHub 更新可执行文件，并在每次更新检查后运行 `maa update` 更新 MaaCore 和资源。
 */
const exec = promisify(execFile)

const guiRelease: GithubResource = { repository: 'MaaAssistantArknights/MaaAssistantArknights', asset: name => /^MAA-v[\w.-]+-win-x64\.zip$/iu.test(name) }

/** MAA.exe 的产品版本，去掉构建元数据（如 v5.12.3+g1234567）。 */
async function guiVersion(path: string) {
  const version = await fileVersion(maaGuiProgram({ path }))
  return version?.replace(/\+.*$/u, '').trim() || undefined
}

export const maaGuiProvider: InstallationProvider = {
  label: 'MAA（图形版）', pathKind: 'directory',
  pathHint: '选择包含 MAA.exe 的安装目录。运行前会先检查更新，请关闭 MAA 设置中的自动更新；要由 MAA 自行更新，把更新源设为「不更新」。',
  async inspect(path) {
    await nativeProgram(maaGuiProgram({ path }))
    return { name: 'MAA', version: await guiVersion(path) }
  },
  catalog: [{ id: 'maa', label: 'MAA（图形版）', description: '明日方舟小助手 Windows 图形版',
    mirrorchyan: { rid: 'MAA', platform: hostMirrorPlatform() }, github: guiRelease }],
  updater: releaseUpdater({
    mirrorchyan: () => ({ rid: 'MAA', platform: hostMirrorPlatform() }),
    github: () => guiRelease,
    compareVersions: compareMirrorVersions,
    // MAA 的用户配置、日志与缓存。
    preserve: ['config', 'debug', 'cache'],
    async install(installation, artifact, context) {
      await assertWindowsProgramIdle(maaGuiProgram(installation), context.signal)
      await context.installArchive(artifact.file, artifact.type)
    },
  }),
}

/** Rust target triple of maa-cli release assets for this host. */
function cliTarget() {
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'aarch64' : undefined
  if (!arch) return undefined
  if (process.platform === 'win32') return `${arch}-pc-windows-msvc`
  if (process.platform === 'darwin') return 'universal-apple-darwin'
  if (process.platform === 'linux') return `${arch}-unknown-linux-gnu`
  return undefined
}

async function cliVersion(path: string, signal: AbortSignal) {
  const { stdout } = await exec(path, ['--version'], { signal, windowsHide: true, timeout: 8000, maxBuffer: 64 * 1024 })
  return /v?(\d+\.\d+\.\d+(?:-[\w.]+)?)/u.exec(stdout)?.[1]
}

async function findExecutable(root: string, name: string, depth = 0): Promise<string | undefined> {
  const entries = await readdir(root, { withFileTypes: true })
  const file = entries.find(entry => entry.isFile() && entry.name.toLowerCase() === name)
  if (file) return join(root, file.name)
  if (depth >= 2) return undefined
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = await findExecutable(join(root, entry.name), name, depth + 1)
    if (found) return found
  }
  return undefined
}

/** maa-cli provider. `files` is the maa plugin's data, which holds the MaaCore state and cache shared with runs. */
export function maaCliProvider(files: PluginFiles): InstallationProvider {
  return {
    label: 'maa-cli', pathKind: 'file',
    pathHint: '选择 maa-cli 可执行文件（maa 或 maa.exe）。更新只替换这个文件，并用 maa update 更新默认数据目录中的 MaaCore 和资源。',
    async inspect(path, signal) {
      const command = await commandPath(path)
      const version = await cliVersion(command, signal).catch(() => {
        signal.throwIfAborted()
        throw new Error('无法运行所选 maa-cli，请检查文件')
      })
      return { name: 'maa-cli', version }
    },
    updater: releaseUpdater({
      github() {
        const target = cliTarget()
        return target ? { repository: 'MaaAssistantArknights/maa-cli', asset: name => name.includes(target) && /\.(?:zip|tar\.gz|tgz)$/iu.test(name) } : undefined
      },
      async install(installation, artifact, context) {
        const content = await context.extract(artifact.file)
        const name = basename(installation.path).toLowerCase()
        const candidate = await findExecutable(content, name) ?? await findExecutable(content, process.platform === 'win32' ? 'maa.exe' : 'maa')
        if (!candidate) throw new Error('更新包中没有 maa-cli 可执行文件')
        // Only the program file is replaced; the folder may be shared, for example a PATH directory.
        const target = installation.path
        const backup = `${target}.masc-old`
        await rm(backup, { force: true })
        await rename(target, backup)
        try {
          await copyFile(candidate, target)
          const mode = (await stat(candidate)).mode & 0o777
          if (process.platform !== 'win32') await chmod(target, mode | 0o111)
          await cliVersion(target, context.signal)
        } catch (error) {
          await rm(target, { force: true })
          await rename(backup, target)
          throw error
        }
        await rm(backup, { force: true }).catch(() => {})
        runLogger(context).info(`已替换 ${basename(target)}`)
      },
      async afterUpdate(installation, context) {
        const logger = runLogger(context)
        logger.info('正在更新 MaaCore 和资源')
        const command = await commandPath(installation.path)
        const work = await files.work()
        try {
          const directories = await cliDirectories(files)
          const env = { ...directories, TMP: work, TEMP: work, TMPDIR: work }
          await runProcess({ id: installation.id, name: installation.name, adapter: 'maa', command, cwd: dirname(command), env, args: ['update', '--batch'] },
            { signal: context.signal, log: line => context.log(`[maa update] ${line}`) })
        } finally { await rm(work, { recursive: true, force: true }) }
        logger.info('MaaCore 和资源更新检查完成')
      },
    }),
  }
}
