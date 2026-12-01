import express from 'express';
import compression from 'compression';
import cors from 'cors';
import { config } from './config.ts';
import { api } from './routes/api.ts';
import { sync } from './routes/sync.ts';
import { runReminders } from './services/reminders.ts';
import { syncContracts } from './services/billing.ts';
import { collectSignedWccs } from './services/signedWcc.ts';
import { calendarFeed, calendarKey } from './services/calendarFeed.ts';
import { getDb } from './db.ts';

/** The API, with no listening, scheduling or static files, so it can run as a local server or a serverless function. */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(compression());
  app.use(cors());
  app.use(express.json({ limit: '25mb' })); // photo uploads arrive base64-encoded in sync batches

  app.get('/api/health', (_req, res) => res.json({ ok: true, db: config.databaseUrl ? 'postgres' : 'pglite', env: process.env.VERCEL_ENV ?? 'local', mail: !!config.smtpUrl }));

  // Called daily by the host's scheduler (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`).
  app.get('/api/cron/reminders', async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'Not authorised' });
    res.json(await runReminders());
  });

  // Nightly: contracts and invoices from Zoho Books (billing pipeline).
  app.get('/api/cron/billing-sync', async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'Not authorised' });
    try {
      const db = await getDb();
      const signed = await collectSignedWccs(db).catch((e) => ({ error: (e as Error).message }));
      res.json({ contracts: await syncContracts(db), signed });
    } catch (e) { res.status(502).json({ error: (e as Error).message }); }
  });

  // Planned visits as a calendar feed for Zoho / Google / phone calendars. The secret key in the link is the access.
  app.get('/api/calendar/:file', async (req, res, next) => {
    try {
      if (req.params.file !== `${calendarKey()}.ics`) return res.status(404).send('Not found');
      res.set('Content-Type', 'text/calendar; charset=utf-8');
      res.set('Cache-Control', 'no-cache, max-age=0');
      res.set('Content-Disposition', 'inline; filename="think-inspect-visits.ics"');
      res.send(await calendarFeed(await getDb()));
    } catch (e) { next(e); }
  });

  // Product photos load in <img> tags (no sign-in header). They show commercial products only, nothing private.
  app.get('/api/product-photo', async (req, res, next) => {
    try {
      const r = (await (await getDb()).query<{ data: Uint8Array; mime: string }>(`SELECT data, mime FROM product_photos WHERE key = $1`, [String(req.query.k ?? '')])).rows[0];
      if (!r) return res.status(404).end();
      res.setHeader('Content-Type', r.mime);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); // the URL carries the version
      res.end(Buffer.from(r.data));
    } catch (e) { next(e); }
  });

  app.use('/api/sync', sync);
  app.use('/api', api);

  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: 'Unexpected server error' });
  });
  return app;
}
