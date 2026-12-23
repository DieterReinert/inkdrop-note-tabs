import { path } from 'inkdrop'
import { InkdropPlugin } from './plugin.js'

export default new InkdropPlugin(env => {
  const directory = path.join(env.userDataPath, 'plugins', 'note-tabs')
  return { directory, file: path.join(directory, 'session.json'), fs: env.fs }
})
