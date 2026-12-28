// Lazy Map Editor Tier-1 worker: pure-TS layout compile + composeStackMap +
// hard-pixel audit off the main thread. Falls back to main-thread execution in
// environments without module workers (see EditorShellComponent).

/// <reference lib="webworker" />
import type { LayoutSpecV3 } from "../map/compiler/types";
import type {
  EditorCompileRequest,
  EditorCompileResponse,
} from "./compile-protocol";
import { buildEditorCompileOutput } from "./compile";

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = (event: MessageEvent<EditorCompileRequest>) => {
  const request = event.data;
  let response: EditorCompileResponse;
  try {
    const output = buildEditorCompileOutput(
      request.spec as LayoutSpecV3,
      request.images,
      request.background as Parameters<typeof buildEditorCompileOutput>[2]
    );
    response = { id: request.id, ok: true, output };
  } catch (err) {
    response = {
      id: request.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const transfer: Transferable[] = [];
  if (response.output?.frame?.data.buffer) transfer.push(response.output.frame.data.buffer);
  workerScope.postMessage(response, transfer);
};
