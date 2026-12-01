import { cleanupE2eData } from "./cleanup";

// Clears leftovers from a crashed or aborted previous run
export default async function globalSetup() {
  await cleanupE2eData();
}
