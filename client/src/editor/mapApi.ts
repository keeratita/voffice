// Defensive JSON reader for Keeper Map Editor API calls (fetches use the
// shared bounded transport in `http-resource.ts`). In dev (or with a stale/
// offline Rust backend) a request to `/admin/maps/...` can return an HTML
// index/fallback with HTTP 200 instead of JSON; surface an actionable message
// instead of a raw `Unexpected token '<'` parser error.

export async function readMapApiJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    if (/^\s*<!doctype\s+html|<html[\s>]/i.test(text)) {
      throw new Error(
        "Map API returned HTML instead of JSON. The Rust server is likely an older build or not reachable through the dev proxy — restart it (scripts/dev.sh restart, or rebuild and restart cargo run), then reload."
      );
    }
    throw new Error("Map API returned invalid JSON — restart the Rust server and try again.");
  }
}
