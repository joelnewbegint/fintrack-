// Centralized feature flags (toggle instantly without editing .env)
export const FEATURES = {
  EVIDENCE: String(process.env.FEATURE_EVIDENCE ?? 'true').toLowerCase() !== 'false',
};
