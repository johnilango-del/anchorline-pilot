# Anchorline pilot

Reads US company news twice a day, trades a $100,000 Alpaca **paper** account within fixed limits, and emails a daily report.

## Setup, one step at a time

1. **Create the database tables.** In Supabase, open your project, then SQL Editor. Paste everything from `supabase/schema.sql` and press Run. It should say "Success". Running it twice is harmless.
2. **Fill in `.env.local`.** It is a hidden file: in Finder, press `Cmd + Shift + .` to see it, then open it with TextEdit. Paste each value straight after its `=` sign, with no spaces or quotes. `REPORT_TO`, `CONTROL_SENDER` and `CRON_SECRET` are already filled in.
   - Alpaca: switch to the **Paper** account first, then create the keys there.
   - Gmail: use an *app password* (16 letters), not your normal password. Use a Gmail account made for this pilot, because the system marks emails in it as read.
   - Supabase: use the project URL and the **secret** key.
3. **Check every key.** Run `npm run check`. It places no orders and sends no emails. Fix anything marked PROBLEM.
4. **Do a practice run.** Run `npm run practice`. It shows what the AI *would* buy, and buys nothing.
5. **Look at the pages.** Run `npm run dev`, then open http://localhost:3000.
6. **Upload to GitHub.** Create a new **private** repository, then choose "uploading an existing file". Drag in these items only:
   - Folders: `app`, `components`, `lib`, `scripts`, `supabase`, `tests`
   - Files: `package.json`, `package-lock.json`, `next.config.ts`, `tsconfig.json`, `vercel.json`, `README.md`
   - **Never upload** `.env.local`, `node_modules`, `.next` or `.claude`
7. **Import into Vercel.** Add New, Project, then pick the repository. Before pressing Deploy, open Environment Variables and paste the whole contents of `.env.local`; Vercel splits it into the 10 settings. Then deploy.
8. **Test a real run.** In Vercel: Settings, Cron Jobs, then Run next to `/api/cron/evening`. This is a real run: it can place paper orders and it sends the report email. Wait about 3 minutes, then look at the `/health` page.
9. **Test an instruction.** From the control address, email the pilot's Gmail something like "Please keep at least 12% in cash and avoid tech stocks". The next run applies it and replies. To withdraw an instruction, reply and say so.

Share the main address Vercel shows under "Domains". The longer addresses for single deployments may ask visitors to log in.

If you change a setting in Vercel later, redeploy for it to take effect.

## What runs when

| Run | India time | What it does |
|---|---|---|
| Evening | 6:30 to 7:29 pm, every day | Reads email, sells, buys (orders wait for the US open), sends the report |
| Midnight | 12:30 to 1:29 am, every day | Reads email, sells, buys immediately |

On Friday 18 December's US trading day, the midnight run (early Saturday in India) sells everything and buys nothing.

## Where things are

- `lib/config.ts`: dates, AI model, prices, sizes
- `lib/rules.ts`: the hard rules, checked before every order
- `lib/run.ts`: the order of steps in a run; each step is in `lib/steps/`
- `npm test`: plays through the whole pilot with a pretend market, inbox and AI
