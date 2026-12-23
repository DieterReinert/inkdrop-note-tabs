// Child of the archive-contract test. Stop without unwinding the writer.
import { distribution, host } from './host.mjs'
const [, , dir, stage] = process.argv
const h = await host(null, 'modern', {}, dir),
  plugin = await distribution('modern')
await h.start(plugin)
h.open('X')
h.edit('in flight')
const { fs } = h.env,
  { writeFile, rename } = fs
function interrupt(at) {
  if (stage === at) process.exit(67)
}
fs.writeFile = async (file, raw, enc) => {
  interrupt('before')
  await writeFile(file, stage === 'partial' ? raw.slice(0, 11) : raw, enc)
  interrupt('partial')
}
fs.rename = async (from, to) => {
  interrupt('pending')
  await rename(from, to)
  interrupt('committed')
}
interrupt('debounce')
await plugin.deactivate()
throw Error('did not reach interruption point')
