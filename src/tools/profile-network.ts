/**
 * Shared handler factory for the simple per-network profile endpoints
 * (`/profiles/:id/<network>/<action>`): validate, call, serialize.
 */

import type { PostProxyClient } from "../api/client.js";
import { getApiKey } from "../auth/credentials.js";
import { createError, ErrorCodes } from "../utils/errors.js";
import { logError, logToolCall } from "../utils/logger.js";

export type ProfileNetworkArgs = { profile_id: string; [key: string]: unknown };

interface Options {
  /** Arguments that must be present, besides profile_id. */
  required?: string[];
  /** Defaults to GET; writes send the remaining arguments as the JSON body. */
  method?: "GET" | "POST" | "PATCH";
}

export function profileNetworkTool(tool: string, network: string, action: string, options: Options = {}) {
  const { required = [], method = "GET" } = options;

  return async (client: PostProxyClient, args: ProfileNetworkArgs) => {
    logToolCall(tool, args);

    for (const key of ["profile_id", ...required]) {
      const value = args?.[key];
      if (value === undefined || value === null || value === "") {
        throw createError(ErrorCodes.VALIDATION_ERROR, `${key} is required`);
      }
    }
    if (!getApiKey()) {
      throw createError(ErrorCodes.AUTH_MISSING, "API key is not configured");
    }

    const { profile_id, ...rest } = args;
    try {
      const result =
        method === "GET"
          ? await client.profileNetworkGet(profile_id, network, action, rest)
          : await client.profileNetworkWrite(profile_id, method, network, action, rest);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (error) {
      logError(error as Error, tool);
      throw createError(ErrorCodes.API_ERROR, `${tool} failed: ${(error as Error).message}`);
    }
  };
}
