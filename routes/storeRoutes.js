const express = require('express');
const router = express.Router();
const c = require('../controllers/storeController');
const { actionLimiter } = require('../middlewares/rateLimiter');

router.get('/list', c.getList);
router.get('/search', c.search);
router.get('/categories', c.getCategories);
router.get('/featured', c.getFeatured);
router.get('/trending', c.getTrending);
router.get('/stats', c.getStats);
router.get('/leaderboard', c.getLeaderboard);
router.get('/info/:id', c.getInfo);
router.get('/raw/:id', c.getRawCode);
router.get('/download/:id', c.downloadFile);
router.post('/upload', actionLimiter, c.upload);
router.put('/update/:id', actionLimiter, c.update);
router.delete('/delete/:id', actionLimiter, c.delete);
router.post('/like/:id', actionLimiter, c.like);
router.post('/install/:id', actionLimiter, c.install);
router.post('/download/:id', actionLimiter, c.download);

module.exports = router;
