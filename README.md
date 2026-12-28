# SFMO 2027 grading

Contest-day grading for the in-person division of the San Francisco Math Open
(Saturday, January 16, 2027). Graders type in the answers written on each paper.
The site marks them against the answer key and keeps the standings up to date.

- `index.html`: the grading site (sign-in required).
- `guts.html`: Guts board for the projector (no sign-in, in-person teams only).
- `mystery.html`: Mystery Dive board for the projector (no sign-in).

It is a static site with no build step. Data lives in the Supabase project
**sfmo-grading**.

## Rounds and scoring

| Round | What is entered | Score |
| --- | --- | --- |
| Individual (20 problems, 60 min) | Each student's 20 answers and tiebreaker estimate, by student ID such as `07A` | 1 point per correct answer |
| Guts (6 sets of 4, 60 min) | Each team's answers, one set at a time | Points per set are set in Admin → Settings (default 1 to 6) |
| Mystery Dive (team round, 15 problems, 45 min) | Each answer a team hands in | See below |

**Teams overall** = 2 × the sum of the members' Individual scores + Guts + Mystery Dive,
as in the competitor packet. The weights are in Admin → Settings.

**Individual tiebreaker.** The Individual sheet ends with a number to estimate.
Its answer goes in Admin → Answer key → Tiebreaker. Among students with the same
score, the closest estimate places higher, whether it is over or under. Someone
who gave no estimate places after those who did. Equally close estimates share the
place. The tiebreaker never changes a score, so it does not affect team totals.

**Mystery Dive.** Every team starts at 200. A score drops 0.01 points a second
while the round clock runs. For each correct answer the team chooses:

- **Rescue:** +20 to its own score.
- **Sabotage:** −10 to another team.

Each problem counts once per team. A team that reaches 0 is at **Rock Bottom**.
It can still sabotage, but it cannot gain points, and it scores 0 for the round.

Admins can start staff events from the Mystery Dive page. Each one treats every
team the same, and each is logged, can be undone, and shows on the board.
The admin can change the numbers before starting one.

| Event | Effect (default) |
| --- | --- |
| Supply drop | +15 to every team not at Rock Bottom |
| Salvage | Every team at Rock Bottom goes back to 10 and can gain points again |
| Calm water | Scores stop dropping for 2 minutes |
| Double rescue | Rescues are worth 2× for 3 minutes |
| Quiet running | No sabotage for 2 minutes |

Answers are compared after removing spaces and case. In the key, `|` separates
answers that are all accepted (for example `3/4|0.75`). Without that, `3/4` and
`0.75` are different answers.

## Score reports

Admin → Reports makes a one-page report for each competitor ID:

- their individual score and place, and a chart of everyone's individual scores with theirs marked;
- each problem: right, wrong or blank, and the share of competitors who got it right;
- their team's total and its three parts, each with its place and a chart of all teams.

Everyone else, teammates included, shows up only as counts. Disqualified people
get no report and are not counted in the charts.

Equal Individual scores go by the tiebreaker. Anything still equal shares a place
and the next one down skips (1st, 2nd, 2nd, 4th). A report says how many others are
on the same place, or that the tiebreaker decided it. Results uses the same rule.

| Download | What it is |
| --- | --- |
| PDFs (ZIP) | One PDF per competitor, named by ID (`07A.pdf`) |
| One PDF to print | The same pages in one file, in ID order |
| CSV | One row per ID: scores, places and the name of its PDF |

The page says so if the scores are not final (a clock still running, or gaps in
the answer key). Reports are made in the browser from the current scores and are
not stored, so download them again after any correction.

**Not built yet: emailing the reports.** The plan is to import competitor emails
by ID and send each person their own PDF. Sending needs an email service's API
key. This site and its repository are public, so the key has to stay on the server
(for example as a Supabase Edge Function secret), and only admins should be able
to read the emails.

## Accounts

Each person signs in with their own name and password. Roles:

- **Admin:** everything, including the answer key, teams, clocks, settings and accounts.
- **Grader:** enters papers and Mystery Dive answers, and sees the results.
- **Parent volunteer:** the same as a grader.

To add parent volunteers, use Admin → Accounts → Add several. Paste one name
per line. Each person gets a password that is shown once, with a page to print.

Accounts are made only from the Accounts page. Signing up any other way gives
no access here, because every rule asks for a row in `staff`. This site never
needs **Authentication → Sign In / Providers → Allow new users to sign up**, so
turn it off unless the online site uses it. Keep **Confirm email** on either way.

## Shared database

The online division has its own site in the same Supabase project. The two are
kept apart, and neither one uses anything of the other's:

| | Grading (this repository) | Online site |
| --- | --- | --- |
| Schema | `public` | `online` |
| People | `public.staff` | its own list, inside `online` |
| Sign-ins | end in `@sfmo.local` | any other ending |
| Names in the browser and for realtime | start with `sfmo-grading-` | any other start |

- `schema.sql` creates and changes things only in `public`, and stops if it would
  land anywhere else. The account functions change a sign-in only if it belongs
  to someone in `staff` and ends in `@sfmo.local`.
- A sign-in that is not in `staff` reads nothing here and changes nothing here.
  The two projector boards are public, as before.
- Nothing in `public` may refer to `online`, or the other way round: no foreign
  keys, views, triggers or functions across the two.

These parts of the project are still shared, so a change to one affects both sites:

- **Realtime:** the free plan allows 200 connections, 100 messages a second and
  100 channel joins a second for the whole project. Each open grading laptop uses
  one connection; the boards use none. If realtime runs out, the grading site
  reads the changes every 15 seconds instead, and saving works as usual.
- **The database itself:** 500 MB, and the same processor, memory and connections.
- **The `auth` schema:** a trigger on `auth.users` would also run when a grading
  account is made. Neither side should add one.
- **Project settings:** the API keys, the sign-up and password rules, and the
  exposed schemas (`public` has to stay on that list).
- **Pausing, restoring or deleting the project,** which does it to both.

## Publishing on GitHub Pages

1. In the repository on GitHub, open **Settings → Pages**.
2. Under "Build and deployment", set **Source** to **Deploy from a branch**.
3. Pick the branch that holds this site and the **/ (root)** folder, then **Save**.
4. After a minute or two the site is at `https://mathcosine.github.io/sfmo2027irl/`.
   The boards are `…/guts.html` and `…/mystery.html`.

Every later push to that branch goes live by itself within a few minutes.

After changing any file, raise `APP_VERSION` in `assets/config.js`. Then
change every `?v=` in the HTML and JS files to the new value
(`npm test` checks that they all match). Pages open on the day then load the
new files instead of old cached ones.

Supabase pauses free projects after about a week with no use. Open the site a
day or two before the contest. If the project is paused, restore it from the
Supabase dashboard.

## Practice mode

Add `?demo=1` to any page, for example `index.html?demo=1`. Everything stays in
that browser and never reaches the real results. Any name signs in, and the
password `admin` opens the admin pages. Admin → Settings → Load a sample
contest fills it with made-up teams and papers to try things on.

## Contest-day checklist

**Before the day**

- [ ] Admin → Answer key: enter all three keys and the tiebreaker answer. Results → Problem check shows
      which answers people got wrong most often, which catches key typos.
- [ ] Admin → Teams: type the in-person team numbers (for example `2, 7, 11, 15-18`),
      or import the registration CSV, which leaves out online teams.
- [ ] Admin → Accounts: every grader and volunteer has an account and their password.
- [ ] Admin → Settings: check the guts points per set, the Mystery Dive numbers
      and the weights.
- [ ] Practice once with `?demo=1`, then do a rehearsal on the real site. After the
      rehearsal, use Admin → Settings → Clear results.

**On the day**

- [ ] Projector laptop: open the Guts board link from Admin → Clocks and press F11.
- [ ] Start each round's clock from Admin → Clocks or from the round's page.
- [ ] The Guts board freezes 10 minutes before the end (Admin → Clocks).
      Entering keeps working, and the Results page stays live.
- [ ] If the network drops, keep the paper. Anything not saved shows a message
      and stays in the boxes until it saves.

**Afterwards**

- [ ] Results → Download CSV for each tab.
- [ ] Admin → Reports: read the notes at the top, look at a few reports, then download the ZIP.

## Files

| Path | What it is |
| --- | --- |
| `assets/config.js` | Supabase URL and public key, contest settings, `APP_VERSION` |
| `assets/scoring.js` | All scoring rules (shared by the site, the boards and the tests) |
| `assets/report.js` | Score reports: numbers, page layout and the ZIP |
| `assets/store.js` | Data layer: live Supabase, or practice mode in the browser |
| `assets/app.js`, `assets/screens-*.js` | The grading site |
| `assets/board-*.js`, `assets/board.css` | The projector boards |
| `supabase/schema.sql` | Tables, row-level security and functions (safe to run again) |
| `assets/fonts/` | Fraunces, Schibsted Grotesk and JetBrains Mono (SIL Open Font License); the `.ttf` files are for the PDFs |
| `assets/vendor/` | supabase-js, and jsPDF (loaded only when a PDF is made) |

## Tests

```sh
npm test                       # scoring rules and score reports
DATABASE_URL=postgres://… npm run test:db   # schema on a throwaway Postgres 16
npm run test:e2e               # browser tests (needs Playwright)
```

The database test makes and drops its own database, and refuses to run on a
Supabase server. It includes a stand-in for the online site and checks that
nothing here reads or changes it. The browser tests use practice mode, and a
stand-in for Supabase for the live code.

It also measures size. A full contest (60 teams, 240 sheets,
360 guts sets, 3000 Mystery Dive actions) uses about 1 MB, well inside the free
tier's 500 MB.
