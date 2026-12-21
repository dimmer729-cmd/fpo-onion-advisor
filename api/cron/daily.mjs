// GET /api/cron/daily: the daily advisory. Called by Vercel Cron (vercel.json)
// with "Authorization: Bearer $CRON_SECRET"; you can call it the same way to run
// it now. Add ?force=1 to send again to farmers already done today.
import dailyMod from '../../server/daily.js';
import web from '../../server/vercel.js';
import alerts from '../../server/alerts.js';

export default {
  async fetch(request) {
    if (!process.env.CRON_SECRET) return web.json({ error: 'Set the CRON_SECRET environment variable first.' }, 500);
    if (!web.authorized(request)) return web.json({ error: 'unauthorized' }, 401);
    const force = new URL(request.url).searchParams.get('force') === '1';
    try {
      const summary = await dailyMod.runDaily({ force });
      console.log('daily', JSON.stringify(summary));
      return web.json(summary);
    } catch (e) {
      console.error('daily failed', e);
      await alerts.alertAdmin('Vercel · Daily Advisory', e);
      return web.json({ error: e.message }, 500);
    }
  },
};
