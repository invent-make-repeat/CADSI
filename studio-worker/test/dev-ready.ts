// Local readiness-wait test only (never deployed): the real Worker, with a CadContainer that simulates a
// slow or once-failed start in memory, so GET /studio/ready can be shown not to start CAD.
import { wrapWorker } from "./harness";
import worker, { CadContainer as Real } from "../src/index";

type ReadyEnv = { READY_TEST_DELAY_MS?: string; READY_TEST_FAIL_ONCE?: string };

export class CadContainer extends Real {
  private testUp = false;
  private testStarts = 0;

  protected running(): boolean { return this.testUp; }

  protected bringContainerUp(): Promise<void> {
    this.testStarts += 1;
    const env = this.env as unknown as ReadyEnv;
    const delay = Number(env.READY_TEST_DELAY_MS ?? 800);
    const failOnce = env.READY_TEST_FAIL_ONCE === "1";
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (failOnce && this.testStarts === 1) { reject(new Error("test start failed")); return; }
        this.testUp = true;
        resolve();
      }, delay);
    });
  }

  protected startCadAfterRestore(): Promise<void> {
    const delay = Number((this.env as unknown as ReadyEnv).READY_TEST_DELAY_MS ?? 800);
    return new Promise((resolve) => setTimeout(resolve, delay));
  }

  async cadReadyStatus() {
    const status = await super.cadReadyStatus();
    return { ...status, starts: this.testStarts };
  }

  async cadWake() {
    const status = await super.cadWake();
    return { ...status, starts: this.testStarts };
  }
}

export { AuthStore } from "../src/index";
export default wrapWorker(worker);
