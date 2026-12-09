import crypto from 'crypto';

let devFallbackSecret = null;

/**
 * Returns the configured JWT signing secret.
 * Fails closed in production if JWT_SECRET is missing; in non-production,
 * generates an ephemeral per-process random secret so no secret is hardcoded.
 */
export const getJwtSecret = () => {
  const configured = process.env.JWT_SECRET && process.env.JWT_SECRET.trim();
  if (configured) {
    return configured;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET environment variable must be set in production.');
  }

  if (!devFallbackSecret) {
    devFallbackSecret = crypto.randomBytes(32).toString('hex');
    console.warn(
      '[Auth] JWT_SECRET is not set; using an ephemeral random secret for this development process.'
    );
  }
  return devFallbackSecret;
};
