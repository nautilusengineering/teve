const CURRENT_KEY_ENV = "TEVE_CODE_MODE_SIGNING_KEY";
const PREVIOUS_KEY_ENV = "TEVE_CODE_MODE_PREVIOUS_SIGNING_KEY";

export class ProgramSigningKeyError extends Error {}

export function readProgramSigningKeys(): { current: string; previous?: string } {
  const current = process.env[CURRENT_KEY_ENV];
  if (current === undefined || Buffer.byteLength(current) < 32) {
    throw new ProgramSigningKeyError(`workflow() requires ${CURRENT_KEY_ENV} with a shared key of at least 32 bytes.`);
  }
  const previous = process.env[PREVIOUS_KEY_ENV];
  if (previous !== undefined && Buffer.byteLength(previous) < 32) {
    throw new ProgramSigningKeyError(`When set, ${PREVIOUS_KEY_ENV} must contain at least 32 bytes.`);
  }
  return { current, previous };
}
