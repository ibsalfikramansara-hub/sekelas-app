/**
 * Fungsi serverless Vercel — seluruh logika ada di ../server/app.js (dipakai juga oleh server-portable.js).
 */
const { handle } = require('../server/app');

module.exports = (req, res) => handle(req, res);
