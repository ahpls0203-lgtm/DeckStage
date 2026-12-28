import { parentPort, workerData } from 'node:worker_threads';
import { importPptxFile } from '@deckstage/pptx';

interface WorkerInput {
  filePath: string;
  sourceId?: string;
}

async function run() {
  const input = workerData as WorkerInput;
  try {
    const res = await importPptxFile({
      filePath: input.filePath,
      sourceId: input.sourceId,
      onProgress: (stage, pct) => {
        parentPort?.postMessage({ type: 'progress', stage, pct });
      },
    });
    parentPort?.postMessage({
      type: 'done',
      result: {
        source: res.source,
        scenes: res.scenes,
        css: res.css,
        stats: res.stats,
      },
    });
  } catch (error) {
    parentPort?.postMessage({
      type: 'error',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

void run();
