# ☁️ CloudCore Trainee Academy

An interactive, game-style onboarding site for new CloudCore trainees.
It's pure HTML/CSS/JS: no build step and no server needed.

**15 chapters** in the official training order: Welcome → Networking → Linux → Windows → Basic Storage → NetApp → SAN → Object Storage → Hardware → Network / Storage / General Virtualization → Commvault → Final break-and-fix lab → Shift & office week.

Each chapter has:
- 📖 **Term flip-cards** per subsection (≈440 terms in total)
- ❓ **Mini quiz** after every subsection, with instant feedback, XP and stars. Answers are shuffled every attempt, and each subsection has a pool of **extra questions** used only after a failed attempt, so retries show new questions (editable in Edit mode)
- 🎮 **90 mini-games of 15 kinds**, all collected on the **Arcade** page:
  - Puzzle-style: 🟪 Connections (find 4 groups of 4), 🟩 Word Guess (6 tries), 📍 Pinpoint (guess the term from clues)
  - Quick-fire: ⚡ Term Blitz (60-second speed round built from each chapter's terms), ⚖️ True/False with lives
  - Matching: 🧠 Memory, 🔗 Match-up, 🧺 Sort-it, ☑️ Pick-all, 🔢 Put-in-order
  - Hands-on: 🧮 Subnet Sniper, 🔐 Permission Painter (chmod), ⌨️ Linux/CMD terminal, 💽 RAID builder, ✍️ Fill the gap
- 🧪 **Labs**: the team's lab checklists, plus links to outside labs (Linux Survival, OverTheWire, Killercoda, NetApp Lab on Demand, VMware HOL…)
- 🏆 **Chapter test** placeholders, ready for the trainers to fill in

Basic Storage has three interactive labs with 14 missions: disk anatomy, a RAID builder (you can fail disks!), architecture and protocol sorting, "put the steps in order" processes (FC LUN, NFS mount, DB restore), snapshot and efficiency sorting, and backup-restore puzzles.

Every chapter has a **📋 All terms** page listing the whole chapter on one screen, with a 🔎 research shortcut per term (printable). The orientation stresses that the cards are only the headline: trainees must research each term to understand what happens behind the scenes.

**🪢 Protocol Hangman** (top bar, and on the Arcade page): a just-for-fun survival game. Each round is one protocol (mostly networking, plus storage, identity and email). The trainee guesses it from a clue, with 6 misses per round and an optional 💡 hint that costs a miss. Words come in completely random order (any round can be easy or hard), and a run doesn't repeat a word until it has used them all. Losing a round ends the run, and **🏳️ End run** stops it any time (mid-round or after a win), keeping the rounds survived so far. Two modes, each with its own leaderboard: **🔤 Acronym** (guess the acronym from a clue) and **📜 Full name** (spell out the whole name with no acronym and no description: just the category and the letter slots; the description shows once the round is won or lost). In full-name mode the word PROTOCOL is filled in for free, and its letters don't count as hits. The 💡 there reveals one letter. Names that are just the acronym again (QUIC, Kerberos…) are skipped in that mode. An optional `full` field in `js/hangman.js` overrides the spelled-out answer. **Anyone can play**, not just trainees: without a trainee selected, the player picks a name for the leaderboard (saved in that browser). A selected trainee plays as themselves. The **leaderboard** ranks everyone by the most rounds survived in one run. It's kept in the sheet's **Hangman** and **Hangman (full name)** tabs (on this computer only when there's no sheet). In trainer mode, 🗑 next to a name removes it from the leaderboard, for good: the old score can't be saved back, and the player's own best for that mode resets the next time they open Hangman (new scores count as usual). Edit the word list in `js/hangman.js`. Hangman doesn't give XP or count toward course progress.

**Aa Font & text size** (top bar): six fonts, including an extra-legible one and Lexend for easier reading, plus four text sizes. The choice is saved per browser, like 🌙 dark mode.

## Trainee tracking

- On first visit, each trainee picks or creates their **name** (no password). Each name has its own XP, cards, quizzes, mini-games, labs and test scores.
- **📈 My progress** shows a per-chapter report.
- **With the progress sheet connected (below), the sheet is the single source of truth.** Every change is saved there within a few seconds, and progress is loaded from there, so a trainee can continue on any computer just by picking their name. The browser only keeps a cache. If the sheet can't be reached, progress is kept on that computer and saved as soon as it's back online.
- Without a sheet, progress is stored only in the browser (localStorage). Use **Export my progress** and **Import** to move it.

### Trainer progress sheet (Google Sheets)

When `js/sync-config.js` has a URL, the Google Sheet holds every trainee's progress. The site saves about 4 seconds after any change, and right away when a test is submitted or the tab is closed. The sheet gets:
- **Trainees**: one row per trainee: name, last update, overall %, XP/level, terms, quizzes, mini-games, labs, tests submitted, % per chapter, and the full progress JSON.
- **Test answers**: one row per trainee per chapter test, with each question and the trainee's answer.
- **Progress data** (hidden tab): each trainee's full saved progress, split over as many cells as needed. Don't edit it by hand.

The **Trainees** tab is the trainee list. To remove a trainee, use 🗑 in trainer mode (it deletes their rows in all three tabs), or delete their row in Trainees.

One-time setup:
1. Create a new Google Sheet (e.g. "CloudCore Academy – Progress").
2. **Extensions → Apps Script**. Delete the sample code, paste in all of [`sync/Code.gs`](sync/Code.gs), and save.
3. **Deploy → New deployment →** gear icon **→ Web app**. Set *Execute as*: **Me**, and *Who has access*: **Anyone**. Click **Deploy** and approve the permissions.
4. Copy the **Web app URL** (it ends with `/exec`), put it in `url` in `js/sync-config.js`, then commit and push.

### Automatic script deploys

The workflow `.github/workflows/deploy-apps-script.yml` pushes `sync/Code.gs` to the Apps Script project and updates the live web app (same URL) on every push to `main` that changes `sync/`. It skips until it's set up:
1. Turn on the **Google Apps Script API** at https://script.google.com/home/usersettings.
2. On your computer, run `npx @google/clasp@2.4.2 login` and approve in the browser. This creates `.clasprc.json` in your home folder.
3. Save it as a repo secret. In PowerShell: `Get-Content $HOME\.clasprc.json -Raw | gh secret set CLASPRC_JSON`
4. Save the script's ID (**Apps Script → ⚙️ Project Settings → IDs**) as a repo variable: `gh variable set APPS_SCRIPT_ID --body "<script id>"`

The secret is a Google sign-in token for the account that owns the script. GitHub keeps it hidden from the logs and from pull requests opened by forks. To revoke it, remove "clasp" at https://myaccount.google.com/permissions.

### 🧑‍🏫 Trainer mode

Trainers and trainees use the same site. Trainers unlock extra features with a **trainer password**:
- the **🧑‍🏫 Trainer** button (top bar) opens a **dashboard of every trainee**, read live from the sheet: last active, overall %, XP, terms, quizzes, games, labs and tests. You can sort and filter it. Click a trainee to see their per-chapter progress, their **written test answers**, and **exactly what they completed**: for every chapter, which terms they learned, each quiz's best score (and whether the last try failed), each mini-game, each lab step or mission, and their test status. The **🔍 Done and not done** section has tabs for *Everything / Not done / Done* and a **📋 Still to do** summary (terms not learned, quizzes not passed, mini-games, labs and tests left). Any columns you add to the Trainees tab show up there too.
- **Grading written tests:** under each submitted test answer, pick **✅ Yes**, **❌ No** or **💬 Yes, with comments** (and write the comments), then **Save grade**. The grade goes to the *Test answers* tab (columns *Grade*, *Trainer comments*, *Graded on*). The trainee sees the verdict and comments on their test page and on *My progress*. The dashboard counts the tests still waiting for a grade, and flags tests changed after grading.
- **✏️ Edit** mode appears only in trainer mode.
- **🗑 Remove trainee** on a trainee's dashboard page, or 🗑 on their card on the "Who's learning?" page, removes them for everyone: their progress and test answers are deleted from the sheet and from the site.

The password is checked by the Apps Script, so it's never in the site's code. To set it, open Apps Script, go to **⚙️ Project Settings → Script properties → Add script property**, and add `TRAINER_PASSWORD` = your password. To change it later, edit that property. No redeploy is needed. Trainer mode lasts for the browser tab session. **🔒 Lock trainer mode** ends it. After 20 wrong passwords in 10 minutes, logins pause for 10 minutes.

The sheet itself stays private to whoever you share it with.

The URL and key are visible in the site's code, so anyone technical could send fake rows. That's fine for training progress, but don't put sensitive data in the sheet. If you ever change `SHARED_KEY` in `Code.gs`, change `key` in `js/sync-config.js` to match. After editing `Code.gs`, redeploy with **Deploy → Manage deployments → Edit → New version**, or let the workflow do it (see *Automatic script deploys*).

## Run it locally

Open `index.html` in a browser, or serve the folder:

```bash
python -m http.server 8765
```

Then browse to http://localhost:8765.

## Editing content (terms, quizzes, labs, tests)

All content lives in **`js/content.js`**.

**The easy way: in the site**
1. Click **✏️ Edit** in the top bar.
   (Only in trainer mode when a progress sheet is connected; see *Trainer mode*.)
2. Edit chapter details, section titles, terms, quiz questions (pick the correct answer with the radio button), labs, and chapter tests. Add or delete anything with the + and 🗑 buttons.
3. Edits save automatically **in your browser only**.
4. Click **⬇ Export content.js** and replace `js/content.js` in the repo with the downloaded file. Everyone sees the changes once the file is committed.

Advanced edits (e.g. the mini-games) go through **{ } Edit chapter JSON** or **{ } Course JSON**.

**Or edit the file directly.** The shape is documented at the top of `js/content.js`.

### Chapter tests

The trainers' **written tests** are built in (chapters 2–8 and 10–13; Hardware has none yet), translated to English.

**🔒 The tests are password-protected.** In `js/content.js` they're encrypted (AES-256-GCM, key derived from the password with PBKDF2-SHA256, 250k iterations), so they can't be read from the source. The password is not stored anywhere in the repo; trainers hand it out. Entering it unlocks all tests for that browser tab session. Trainees' saved answers are kept regardless of the lock. To edit the tests, unlock them, use Edit mode, then **Export content.js**: the tests are re-encrypted automatically.
- Trainees type their answers per question (with a/b/c sub-questions). Answers **autosave** per trainee.
- Trainees click **Submit for review**, and send the answers with **Download my answers** (a .txt file) or with their exported progress file. A trainer who imports the progress file can switch to that trainee and read the answers on the test page.
- Submitting completes the chapter's test step.

Each chapter's test is `test: { url, questions: [], written: [] }`. In Edit mode, open the 🏆 step to:
- edit or add **written questions** (optional heading, sub-questions, a fixed-width block for tables/output, bonus flag);
- add optional **multiple-choice** questions (auto-graded, 70% pass mark);
- or link an outside test in `url`.

The original test photos stay in the local `tests/` folder, which is not uploaded to GitHub.

## Hosting (GitHub Pages, automatic)

The workflow `.github/workflows/deploy-pages.yml` publishes the site on **every push to `main`**. It also checks that `js/content.js` still loads, so a broken edit won't go live.

One-time setup: **Settings → Pages → Source: "GitHub Actions"**.
After that, every push goes live at `https://<user>.github.io/cloudcore_training/` within about a minute. You can follow each deploy in the **Actions** tab, and re-run one by hand there with "Run workflow".

⚠️ GitHub Pages sites on free accounts are **public**.
