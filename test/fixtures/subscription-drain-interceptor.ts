import { condition, defineQuery, defineSignal, defineUpdate, setHandler, type WorkflowInterceptorsFactory } from "@temporalio/workflow";

export const holdDrain = defineUpdate<void>("testHoldSubscriptionDrain");
export const releaseDrain = defineSignal("testReleaseSubscriptionDrain");
export const drainHeld = defineQuery<boolean>("testSubscriptionDrainHeld");

export const interceptors: WorkflowInterceptorsFactory = () => ({
  inbound: [{
    execute(input, next) {
      let held = false;
      let released = false;
      // Leave one handler unfinished so WorkflowStream.continueAsNew waits
      // for it after detaching pollers and before building the next run's input.
      setHandler(holdDrain, async () => {
        held = true;
        await condition(() => released);
      });
      setHandler(releaseDrain, () => { released = true; });
      setHandler(drainHeld, () => held);
      return next(input);
    },
  }],
});
