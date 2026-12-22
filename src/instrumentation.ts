/** Runs once when the server starts: restores the job queue and installs missing tools. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { boot } = await import("./lib/server/boot");
    void boot();
  }
}
