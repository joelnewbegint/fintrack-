import express from 'express';
import { protect } from '../middleware/auth.js';
import { FEATURES } from '../config/featureFlags.js';
import { listAllEvidence, listEvidence, getEvidenceFile, uploadEvidence, deleteEvidence } from '../controllers/evidenceController.js';

const router = express.Router();

// Feature flag gate: switch off instantly without touching existing routes
router.use((req, res, next) => {
  if (!FEATURES.EVIDENCE) {
    return res.status(404).json({
      success: false,
      message: 'Evidence feature is currently disabled.',
    });
  }
  return next();
});

router.use(protect);

router.get('/', listAllEvidence);
router.get('/file/:id', getEvidenceFile);
router.get('/:parentId', listEvidence);
router.post('/:parentId', uploadEvidence);
router.delete('/item/:id', deleteEvidence);

export default router;
