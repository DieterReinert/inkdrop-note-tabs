import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { InkdropPlugin } from './plugin.js'

export default new InkdropPlugin(env => {
  const directory = path.join(env.userDataPath, 'plugins', 'note-tabs')
  return { directory, file: path.join(directory, 'session.json'), fs }
})
