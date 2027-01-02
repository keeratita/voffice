// Bounded HTTP client for Keeper Map Editor endpoints.

import { fetchWithTimeout, readJsonResponse } from "../app/http-resource";
import type { LayoutSpecV3 } from "../map/compiler/types";
import { EDITOR_ERRORS } from "./editor-messages";
import { readMapApiJson } from "./mapApi";
import type { ServerDiagnosticResponse } from "./shell-types";

export interface DefaultMapResponse {
  mapId?: string;
  revision?: number;
  name?: string;
  spec?: Record<string, unknown>;
}

export async function loadDefaultMap(signal?: AbortSignal): Promise<DefaultMapResponse> {
  const parsed = await fetchWithTimeout(
    "/admin/maps/default",
    { credentials: "same-origin" },
    { outerSignal: signal },
    async (res: Response) => {
      if (!res.ok) {
        throw new Error(
          res.status === 403
            ? EDITOR_ERRORS.keeperOnly
            : res.status === 401
              ? EDITOR_ERRORS.signInAsKeeper
              : EDITOR_ERRORS.loadMapStatus(res.status)
        );
      }
      return readMapApiJson(res);
    }
  );
  if (!parsed || typeof parsed !== "object") {
    throw new Error(EDITOR_ERRORS.invalidApiResponse);
  }
  return parsed as DefaultMapResponse;
}

export function validateMapSpec(spec: LayoutSpecV3) {
  return fetchWithTimeout(
    "/admin/maps/default/validate",
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spec }),
    },
    {},
    readJsonResponse<ServerDiagnosticResponse>
  );
}

export function publishMapSpec(spec: LayoutSpecV3) {
  return fetchWithTimeout(
    "/admin/maps/default/publish",
    {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spec }),
    },
    {},
    readJsonResponse<ServerDiagnosticResponse>
  );
}
