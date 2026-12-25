/// <reference lib="webworker" />
/** How both workers reply: with what was asked for, or with `{ problem }`. */
import { isErrorReport } from "../../../web/src/types";
import type { FitErrorCode } from "./index";

export async function answer(work: () => Promise<[reply: unknown, transfer?: Transferable[]]>) {
  const page = self as unknown as DedicatedWorkerGlobalScope;
  try {
    const [reply, transfer = []] = await work();
    page.postMessage(isErrorReport(reply) ? { problem: reply } : reply, transfer);
  } catch (error) {
    const { code = "failed", message } = error as Error & { code?: string };
    page.postMessage({ problem: { code, message } });
  }
}

/** Names the problem when a step fails for a reason the engine knows nothing about. */
export async function inWords<T>(code: FitErrorCode, step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch (error) {
    throw Object.assign(new Error(String(error)), { code });
  }
}
