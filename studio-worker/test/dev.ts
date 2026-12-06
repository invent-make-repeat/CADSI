// Local test harness only (never deployed): the real Worker and Durable Object, with the container's port pointed at a
// local Docker container (DEV_CONTAINER_URL), because this box can't run Cloudflare's container emulation.
import { wrapWorker } from "./harness";
import worker, { CadContainer as Real } from "../src/index";

export class CadContainer extends Real {
  protected port(): Fetcher {
    const base = (this.env as unknown as { DEV_CONTAINER_URL: string }).DEV_CONTAINER_URL;
    return { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(String(input).replace("http://container", base), init) } as unknown as Fetcher;
  }
  protected running(): boolean { return true; }
  protected ready(): Promise<void> { return Promise.resolve(); }
}
export { AuthStore } from "../src/index";
export default wrapWorker(worker);
