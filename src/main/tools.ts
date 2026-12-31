import { join } from 'node:path'
import { app } from 'electron'

/** Where arduino-cli and its board packages live, and the environment that points it there. */
export function arduinoTools(): { cli: string; env: NodeJS.ProcessEnv } {
  const name = process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli'
  const project = app.getAppPath()
  const cli = app.isPackaged
    ? join(process.resourcesPath, 'arduino-cli', name)
    : (process.env.EMBED_ARDUINO_CLI ??
      join(project, 'vendor', 'arduino-cli', `${process.platform}-${process.arch}`, name))
  const packages = app.isPackaged
    ? join(app.getPath('userData'), 'arduino')
    : (process.env.EMBED_ARDUINO_DATA ?? join(project, '.arduino'))
  return {
    cli,
    env: {
      ...process.env,
      ARDUINO_DIRECTORIES_DATA: join(packages, 'data'),
      ARDUINO_DIRECTORIES_DOWNLOADS: join(packages, 'downloads'),
      ARDUINO_DIRECTORIES_USER: join(packages, 'user'),
      ARDUINO_BUILD_CACHE_PATH: join(app.getPath('userData'), 'build-cache'),
      ARDUINO_UPDATER_ENABLE_NOTIFICATION: 'false'
    }
  }
}

export const MISSING_TOOLS = 'The build tools are missing. Run "npm run setup" in the project folder.'
