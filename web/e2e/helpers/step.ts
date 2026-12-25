export async function runE2eStep(
    name: string,
    fn: () => Promise<void> | void,
): Promise<void> {
    try {
        await fn();
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`[step: ${name}] ${msg}`, { cause: error });
    }
}
