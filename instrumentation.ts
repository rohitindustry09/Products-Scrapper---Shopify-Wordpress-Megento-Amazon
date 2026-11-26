/** Loads saved jobs from disk as soon as the server starts, rather than on the first API call. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { handlers } = await import('./lib/runtime');
    await handlers();
  }
}
