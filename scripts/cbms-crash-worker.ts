import { processCbmsReviewQueue } from "@/modules/cbms/cbms-review.service";

if (process.env.APP_ENV !== "test" || process.env.CBMS_SIMULATION_ENABLED !== "true") {
  throw new Error("Crash worker requires disposable CBMS simulation.");
}

await processCbmsReviewQueue({
  send: async () => {
    process.stdout.write("CBMS_CLAIMED\n");
    return new Promise(() => {});
  },
}, 1);
