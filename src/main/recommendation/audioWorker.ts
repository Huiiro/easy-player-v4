import { parentPort } from 'node:worker_threads'
import { analyzeTempoRescan, extractAudioFeatures } from '../../../packages/recommendation-core/src'
import type { AudioWorkerRequest } from './audioWorkerClient'

const port = parentPort
if (!port) throw new Error('Audio features require a worker thread')

port.on('message', async (request: AudioWorkerRequest) => {
  try {
    if (request.kind === 'tempo')
      port.postMessage({
        tempo: analyzeTempoRescan(request.input, undefined, request.referenceBpm)
      })
    else port.postMessage({ features: await extractAudioFeatures(request.input) })
  } catch (error) {
    port.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
})
