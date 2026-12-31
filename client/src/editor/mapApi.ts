// Defensive JSON reader for Keeper Map Editor API calls (fetches use the
// shared bounded transport in `http-resource.ts`). In dev (or with a stale/
// offline Rust backend) a request to `/admin/maps/...` can return an HTML
// index/fallback with HTTP 200 instead of JSON; surface an actionable message
// instead of a raw `Unexpected token '<'` parser error.

import { EDITOR_ERRORS } from "./editor-messages";

export async function readMapApiJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    if (/^\s*<!doctype\s+html|<html[\s>]/i.test(text)) {
      throw new Error(EDITOR_ERRORS.apiReturnedHtml);
    }
    throw new Error(EDITOR_ERRORS.apiInvalidJson);
  }
}
