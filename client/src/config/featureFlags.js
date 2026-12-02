// Centralized client feature flags (switch off instantly without touching .env)
export const FEATURES = {
  EVIDENCE:
    (typeof window !== 'undefined' &&
      window.localStorage?.getItem('fintrack_feature_evidence') === 'false') ||
    String(import.meta.env?.VITE_FEATURE_EVIDENCE ?? 'true').toLowerCase() === 'false'
      ? false
      : true,
};
