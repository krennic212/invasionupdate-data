# invasionupdate-data

Public data feed for **Invasion Update** (https://invasionupdate.grok.me).
This repo holds only the harvest scripts, the workflow, and the data files. It has no app code and no secrets. The only photos are copies of images from official single-person releases (`data/photos/`).

## Files

- `data/harvest.json`: the feed. A JSON array of case rows taken from **official federal sources only**
  (dhs.gov, ice.gov, cbp.gov, justice.gov and other federal agency sites). Every row has `sourceUrl`, `when` (date), `photo: ""`, and
  `status`, which is `"approved"` or `"pending"`.
- `data/harvest-meta.json`: `{ updatedAt, rows, approved, pending, photos, reviewRows, lastAddedAt, lastAddedCount, lastAdded, source }`. `updatedAt` is the last time the feed changed (new rows, an approval, or a photo). `lastAddedAt` / `lastAddedCount` / `lastAdded` are the time and names of the last run that actually added people; runs that add nobody keep the previous values.
- **DHS "Worst of the Worst" feed (separate from `harvest.json`, Krennic 2026-11-28).** `data/wow/<ST>.json` (one file per arrest state, `other.json` when no state), `data/wow-index.json` (`{fields, rows: [[id, name, origin, city, shard, dated]]}` for search) and `data/wow-meta.json` (counts, bytes per shard, `updatedAt`). Published at `https://krennic212.github.io/invasionupdate-data/wow/<ST>.json`, `/wow-index.json` and `/wow-meta.json`. Source: https://www.dhs.gov/wow, scraped by `scripts/wow-scrape.mjs` and mapped by `scripts/import-wow.mjs`, checked by `scripts/validate-wow.mjs`.
  - Each card gives only country of origin, name, "Arrested: City, State", a crimes list and sometimes a gang affiliation. It never says charged or convicted, so every row is labeled `As posted`. The non-citizen wording is the page's own ("criminal aliens arrested by ICE") plus the card's country. A card whose country is United States is never imported. Photos are always blank.
  - Cards that link no DHS release have **no date**: `when: null` and `dateNotPosted: true` (show "Date not posted", sort below dated cases). They are never "newest" and never reach `highlights.json` or the daily counts, which read `harvest.json` only. `sourceUrl` is a per-person DHS deep link (name + state filter).
  - Held rows (same name as an existing row with no matching country or state, same name twice in a state, crime text about a minor victim, odd names) go to `review.json` with `via: "dhs.gov/wow"` and a `holdReason`.
- `data/shocking-cases.json`: curated **Most Shocking** tab, `{ title, cases: [{ id, headline, reason }] }` in display order. Each id refers to an approved row in `data/harvest.json`. Published at https://krennic212.github.io/invasionupdate-data/shocking-cases.json.
- `data/harvest-status.json`: notes from the last run that changed something.
- `data/review.json`: rows from reporter / news / non-agency X posts (except the trusted reporter @BillMelugin_, Krennic decision 2026-10-09) and news sites, plus official X rows held by a guard (minor, at large, non-citizen not stated, stage). These rows are **never** published by this feed and are kept here for review only.
- Official agency X posts (handles in `scripts/x-handles.mjs`, from HARVEST_HANDLES minus reporters / media / activists) **do** go live, approved, via `scripts/x-scan.mjs` (see `docs/x-scan.md`). `sourceUrl` is the `https://x.com/<handle>/status/<id>` post.
- `data/pending.json`: optional intake. Rows dropped here are sorted on the next run. Official sources go to the feed, and anything else goes to `review.json`.

Served at **https://krennic212.github.io/invasionupdate-data/harvest.json** (plus `harvest-meta.json` and `harvest-status.json`). `review.json` is not deployed.

## Rules the scripts enforce

- Only official federal or agency sources go live, plus the trusted reporter @BillMelugin_ (trusted reporter: Krennic decision 2026-10-09; every other guard still applies and his posts never supply photos, see docs/x-scan.md).
- A person is added only when the release itself names them **and** describes them with its own non-citizen wording
  ("illegal alien", "national", "citizen of", "unlawfully present"). Immigration status is never inferred.
- The charge label is the release's sentence, copied word for word (DOJ/DHS wording included). The `Charged` / `Convicted` / `Removed`
  prefix comes from the verbs in that sentence or the release title.
- A past record is not a charge: when the sentence says "criminal history includes", "prior convictions / arrests for", "previously convicted of" or similar, the prefix is never `Charged` (and never taken from the headline); it is `As posted` unless the text outside that clause says removed / convicted / sentenced. Severity weight for these rows is the non-conviction 90%.
- A place is never a person: names that are a US state, a city in `scripts/city-geo.json`, "City, State", contain County / City / Parish / etc., are a single word, or match the headline's "in <Place>" are rejected by `scripts/parse.mjs`, and `scripts/guards.mjs` holds any such row ("not a person") for every writer.
- Duplicates are removed when they are the same person on the same release. Co-defendants are never merged.
- **Photos (official releases only).** A row gets a photo only when:
  - it is approved and passes every guard;
  - its official release page produced exactly one row and names exactly one person, and the title doesn't describe several defendants;
  - the release body has one image whose alt text, title, caption or file name names that person (or says booking/mugshot). Seals, logos, banners, theme art and generic or og:image defaults are skipped.

  The image is copied to `data/photos/<id>.jpg` (300 KB or less) and served from this Pages site. `photo` holds the Pages URL and `photoSourceUrl` holds the original. Rows from reporter / news posts never get photos. An official agency X row may carry the post's own image only after a person / agent has looked at it and confirmed one person's headshot or booking photo (`scripts/x-photo.mjs`), with the same one-row, unheld, repo-hosted rules.
  Each release is checked once, and the result is stored in `data/photo-checks.json`. `scripts/validate.mjs` fails the run if any photo breaks these rules or its file is missing.
- **Visual check: no child, no second visible face.** A photo must show one person only: no child, and no second person whose face can be seen (an officer with their back to the camera is fine). Code cannot check this reliably, so the hourly job never publishes a new release photo by itself. When `scripts/photos.mjs` finds one, it saves the file to `data/photos/` and holds the row: `photo: ""`, `photoHold: "needs visual check"`, check result `held`. A person or agent then looks at the image and runs `node scripts/photo-review.mjs <rowId or exact name> --ok "<what you saw>"` to publish it. This includes the single-person headshot or booking crop case: code can't confirm a crop, so a person confirms it. To refuse a photo, run `--drop "<reason>"`, which clears `photo`, keeps the file and records the reason in `photoHold`. A release photo can only go live if its check on record has a `reviewed` note, and a row with `photoHold` never carries a photo. `validate.mjs` fails the run otherwise. X photos follow the same rule through `scripts/x-photo.mjs --reviewed` / `--none`.
- **Victim names (shared rule for every writer).** If row text names a victim (for example "murder of 16-year-old Eddie Polec", "victim, Jane Roe,", "victim Jane Roe"), the name is replaced with a neutral description: "a 16-year-old victim" when an age is given, otherwise "the victim". A surname used on its own later in the same row is replaced too. The defendant's own name is never touched. The patterns are deliberately conservative (`scripts/victims.mjs`). The scrub runs when the release harvest and the X scan build rows, and again in the shared normalize step (`scripts/dedupe.mjs`, run on `harvest.json` and `review.json` every workflow run). `validate.mjs` fails the run if a victim name is still present.
- The feed never shrinks. `scripts/validate.mjs` fails the run if any existing row would disappear.

## Approval gate and hard guards

`AUTO_APPROVE: "true"` is set in `.github/workflows/hourly-harvest.yml`, so new official rows go live right away (`"status": "approved"`).
The site shows only rows marked `"approved"`.

These hard guards (`scripts/guards.mjs`) apply **even with auto-approve on**. A row that trips one is written as `"pending"`, with a `holdReason`, and stays off the site until a person approves it:

- The release indicates the person is a **minor or juvenile**.
- **Stage escalation.** The label would be later than the source's own wording, so a charged, indicted or arrested person is never labeled Convicted or Sentenced. "Prior conviction" and "previously removed" never set the stage.
- The person is a **suspect still at large**.
- The source sentence **doesn't state the person is a non-citizen** (dual citizens included).

To approve, open **Actions → Hourly harvest → Run workflow**.
- `all` approves every pending row that has no `holdReason`.
- A held row is approved only when you name its `id`, which also clears its `holdReason`.

Locally: `node scripts/approve.mjs all` or `node scripts/approve.mjs <id>,<id>`.
To require approval for every new row, set `AUTO_APPROVE: "false"`.

## Schedule

The workflow runs hourly at :47 (`47 * * * *`) and can also be started by hand. It commits (`[skip ci]`) and redeploys Pages **only when rows change**.

Spotted a mistake? Open an issue: https://github.com/krennic212/invasionupdate-data/issues
