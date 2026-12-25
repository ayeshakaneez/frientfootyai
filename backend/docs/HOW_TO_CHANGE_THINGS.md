# Footy AI — How to Change Things (plain-language guide)

## Open Home with or without signing in

In [features.yaml](../features.yaml), set `authentication` to `enabled: no` for guest mode or `enabled: yes` for the account screens. Save and refresh the React page. On startup, [SplashScreen.jsx](../../src/screens/SplashScreen.jsx) waits for the timer and the switch before opening Home or Sign In.

Both modes show the same saved matches. Guest mode clears the previous browser login. The `delete_match` switch still controls deletion separately.

With `authentication` off, set `guest_favorites_backend` to yes to share one SQL Favorites list across all guest browsers. Any guest can add or remove a card from this list. Set it to no and keep `favorite_matches` on to use the previous browser list. Save and refresh. Switching preserves both lists separately. Guest uploads keep `matches.user_id` equal to `NULL`.

## Choose a team on Match Summary

In [features.yaml](../features.yaml), set `summary_team_filter` and `summary_team_chips` to yes and refresh. Click a team at the top right of the green Match Summary card to see its goals, committed fouls, passes, highlights and written summary. **All Teams** restores every event, including those without a confirmed team.

Turn off just `summary_team_chips` to put the buttons back on the scoreboard. Turn off `summary_team_filter` to hide all team controls.

## Save the written summary

Set `save_written_summary` to `enabled: yes` in [features.yaml](../features.yaml) and refresh. Open a single or combined match, click **Generate written summary**, and reopen it from History. You can read the paragraph with Ollama closed. **Regenerate Summary** replaces the saved text after Gemma succeeds. All Teams and each team keep separate paragraphs.

Set the switch to `no` and refresh to generate temporary summaries. That leaves the saved rows in place. Permanently deleting a History card removes its summaries in either mode.

## Show the passes leading to a goal

In [features.yaml](../features.yaml), set `show_goal_build_up` to yes and refresh Match Summary. Set it to no to hide the sequence. Each goal can show up to three connected passes. A name or a shirt number is enough to label a player. The function `getGoalBuildUp` in [eventVisibility.js](../../src/services/eventVisibility.js) contains the limit `maxPasses`.

Keep `detect_passes` and `passer_name` on for new videos. Older matches need saved pass details to show this section. Hiding the team pass list or assist caption leaves the sequence available.

## Choose which pass information to show

In [features.yaml](../features.yaml), edit `enabled` under `show_pass_count` and `show_pass_details`. Save and refresh Match Summary.

| Team totals | Pass details | What appears |
| --- | --- | --- |
| yes | yes | Each team has a total and a list of passes underneath. |
| yes | no | Just the team totals. |
| no | yes | Individual passes in the events list. |
| no | no | Passes are hidden on Match Summary. |

`detect_passes` saves events for new uploads and `passer_name` tries to identify both players. A shirt number alone appears as **#9**. The screen shows **Unknown** if neither the name nor the number is available. Older matches without saved passes need another analysis. Assists have separate switches.

## Trace a feature in the React web app

Open the project in VS Code. Start with the screen you see, follow its button to the API call, then open the Python function for that address.

| What you do | Where to start | What runs next |
|---|---|---|
| Start the project | [Python app](../backend/app.py) and [React routes](../../src/App.jsx) | Python prepares the static folder and database when it imports the app. At server startup, it restores batches and cleans expired uploads. React chooses a screen from the browser address. |
| Register or sign in | [Registration](../../src/screens/AuthScreen.jsx) or [sign-in](../../src/screens/AuthScreen.jsx) | The form calls `signUp` or `signIn` in [api.js](../../src/services/api.js). The [users router](../backend/routers/users.py) checks SQL Server and returns the account or an error. |
| Open Home or History | [Home](../../src/screens/HomeScreen.jsx) or [History](../../src/screens/MatchHistoryScreen.jsx) | `fetchAllMatches` asks for `/api/history`. The API returns one entry per single match or completed batch. React loads the details for each card. |
| Save favorites in this browser | [FavoriteButton](../../src/components/MatchCard.jsx) and [favorites.js](../../src/services/favorites.js) | For signed-in users, set `favorite_matches` to yes and `favorite_matches_backend` to no in [features.yaml](../features.yaml). Each account has its own local list. |
| Save favorites in SQL Server | [useDatabaseFavorites](../../src/services/favorites.js) and [favorites.py](../backend/routers/favorites.py) | Set both `authentication` and `favorite_matches_backend` to yes, refresh and sign in. This takes priority over browser storage. Remove changes only your saved list. For signed-in users, turning off both `favorite_matches_backend` and `favorite_matches` hides Favorites. Switching modes preserves both lists separately. |
| Delete a match card | [DeleteMatchButton](../../src/components/MatchCard.jsx) and [history.py](../backend/routers/history.py) | Set `delete_match` in [features.yaml](../features.yaml). Confirming sends the card's match or batch ID. SQL deletes the related occurrences, events, plays and matches together. Video files, players and teams stay in place. |
| Upload a video | [UploadScreen.jsx](../../src/screens/UploadScreen.jsx), function `startUpload` | Build the form here. [api.js](../../src/services/api.js) sends it to `/api/processing/submit-file` or `/api/batches` and keeps track of progress when you leave the screen. |
| Confirm kits and wait | [ProcessingScreen.jsx](../../src/screens/ProcessingScreen.jsx) for both upload types | `checkJobStatus` or `checkBatchStatus` asks the backend for progress. The form sends team names when confirmation is needed. The [processing router](../backend/routers/processing.py) and [batch router](../backend/routers/batches.py) handle those requests. |
| Open a finished match | [Summary](../../src/screens/MatchSummaryScreen.jsx) and [highlights](../../src/screens/Highlights.jsx) | A single match loads `/api/matches/{match_id}`. A batch loads `/api/batches/{batch_id}/match`. The screen displays the score, reel and event clips returned by the backend. |
| Generate the written recap | [MatchSummaryScreen.jsx](../../src/screens/MatchSummaryScreen.jsx), function `generateSummary` | The match or batch router reads saved events. [written_summary.py](../backend/written_summary.py) generates the paragraph and contains the SELECT, INSERT and UPDATE queries. |
| Manage player reference images | [Home → Player photos](../../src/screens/PlayerPhotos.jsx) and [players.py](../backend/routers/players.py) | The `player_reference_images` switch controls the page. `fetchRoster` calls `GET /api/players/roster`. The dropdown shows the team, shirt and name. The Load, Upload and Remove buttons call `updateGallery` with the selected player ID. |

### Follow match 25 from the card to SQL

1. In History, `savedMatches` is the list. Inside its `.map()`, `currentMatch` is the card being drawn. For this example, `currentMatch.matchId` is `25`.
2. Clicking the card calls `openMatch(currentMatch)`. For a single match it opens `/summary` and passes `{ matchId: 25 }`.
3. The summary screen reads `location.state?.matchId`. Then `fetchMatchSummary(25)` calls `GET /api/matches/25`.
4. In Python, `get_match_summary` receives `match_id = 25`. Find `events_query` to see the SQL, `event_rows` to see where it runs, and `events` to see the rows read by column name.
5. Python sends the events back to React. Each event has its own `eventId`. Events from the same match share one match ID.

## Reading match data with SQL

Open `backend/routers/processing.py` and find `get_match_summary`. Its
`SELECT * FROM events WHERE match_id = :match_id ORDER BY event_id` reads the
events for one saved match. The route supplies the number in a dictionary,
such as `{"match_id": 22}`. Use named parameters for values from the screen.
The next query joins `occurrences` to `events` to read each participant.

## Shirt numbers in historical matches

On the upload screen, **Automatic** recognizes the two supplied 2022 final clips
by file content, including renamed copies. For another edit of that final,
select the **2022 World Cup final** lineup before uploading. Confirm the kit
teams as usual. Dembélé wears France #11 in this lineup. Saved events keep
the match-day shirt number. The current-season roster is used for other
uploads with Automatic selected.

## Multiple chunks from one match (2026-11-25)

Select 2–20 videos on Match Upload, each up to 2 GB. The selection list can be
reordered before upload. One file uses the original single-video flow.
Use clips from the same match. Put a clip with a clear view of both kits
first, then identify the two teams from its player photos. The remaining
clips use those team names and kit colors automatically. You can retry or
exclude a failed video on the processing screen.
When all included videos finish and the highlight is ready, the app opens
the usual match results page. You can return to it through one entry in
History for that upload.

If several saved analyses are confirmed copies of the same footage, a local
history correction can group them under one complete match. Removing that
mapping restores the entries. Their results and video links stay available.

The score and timeline cover all included videos. Under **Match highlights**,
the combined video player appears first, followed by the numbered individual
highlights. Videos with a readable match clock play earliest first. The rest
follow in upload order. Choose **Generate written summary** to get one
paragraph about the whole upload. The paragraph stays on the open page.

When crowd noise masks a goal or penalty call, short English clips can take a
second speech pass. The app checks the recovered words against the first pass.
It can also use the commentator's description of contact to name the fouler.

`features.yaml: batch_uploads.enabled` controls new batch submissions. Clock
reading/ordering lives in `batch_video.py`, durable jobs and routes in
`backend/routers/batches.py`, processing in `src/screens/ProcessingScreen.jsx`,
and the results in `src/screens/MatchSummaryScreen.jsx`. Two advancing OCR
clock readings are required. Timed
chunks come first; untimed chunks follow in upload order. If none are timed,
all use upload order. Stoppage time sorts before the following half.

Each chunk has a SQL match record. The grouping and main reel are retained
under `backend/batches/<id>`. Active sources remain there for retries and are
removed after successful batch assembly. No existing match results are changed.
Overlapping uploads are not deduplicated across chunks. Clockless footage,
unreadable graphics and clocks outside the upper quarter use the fallback.

General attribution checks (2026-11-24): scorer captions reject common words
such as KING unless the full player name appears together on one line.
Speech recognition receives the selected squads' names as spelling hints.
`track_events/attribution.py` separates foul victims from offenders: a strong
victim-team reading identifies the opposing team, but not the offender's name.
The summary API no longer presents a lone victim as the offender. Unknown
identities remain unknown when neither tracks nor speech establish them.
For an unnamed foul, the fallback requires passive foul commentary and
stable ball possession together. It never assigns the offender from
possession alone. "Picked himself up" no longer means a passing action.

Older-match foul names: add reviewed former-player affiliations and source
links to `data/historical_players.json`. `commentary/historical.py` only uses
these when an explicit offender phrase names the player, a selected team
matches, and the affiliation is unambiguous. It does not guess old shirt
numbers or move players between current database squads. Coverage is limited
to reviewed entries; presently Antony at Manchester United is included.

Commentary identity fix (2026-11-24): `commentary/mentions.py` recognises
“illegally” as foul evidence and tolerates repeated, uniquely matched phonetic
name spellings. This allows “Tolby” to match roster player Talbi without
hard-coding a player. Reanalyse old uploads to apply the fix; saved results
are not automatically rewritten. Regression checks: `tests/test_commentary.py`.

This guide is for anyone, including people who don't write code. It tells you
**which file to open** for each kind of change, and whether the change is
something you can do yourself or something a developer must do.

For the full technical detail behind each change, see
[TECHNICAL_GUIDE.md](TECHNICAL_GUIDE.md).

---

## 1. The three parts of Footy AI

Think of Footy AI as three boxes:

| Part | What it is | Where it lives |
|---|---|---|
| **The phone app** | What you install on Android (the APK). Shows matches, goals, highlights. | Folder `D:\Projects\footyai\Footy_AI\footy_ai_app` |
| **The server** | The program on the PC that watches the video, finds goals and names players. The phone talks to it over Wi-Fi. | Folder `D:\Projects\football_summary` |
| **The database** | Where teams, players and analysed matches are stored. | SQL Server on the PC, database name `FootballDB` |

**Most important rule:**
- Changes to the **server** or the **database** take effect without touching the phone.
- Changes to the **phone app's code** need a **new APK** to be built and installed.

---

## 2. Turning features on and off (no developer needed)

All the feature switches are in **one file**:

> `D:\Projects\football_summary\features.yaml`

### How to change a switch

1. Open `features.yaml` in Notepad (right-click → Open with → Notepad).
2. Find the feature, for example:
   ```
   detect_passes:
     enabled: no
   ```
3. Change `no` to `yes` (or `yes` to `no`). Keep the spaces exactly as they are.
4. Save the file.
5. Analyse a **new** video in the app. That's it — no restart, no new APK.

### What happens when you switch something

- **yes** → the server does the analysis for it **and** the app shows it.
- **no** → the server skips it **and** the app hides it.
- The app checks the switches every time you open a match, so hiding or showing
  also applies to old matches. But a match analysed while a feature was `no`
  never collected that information, so switching it on later won't fill it in.

### The switches

"Rebuild needed" means a developer must build a new APK before you see the
change. Every switch below says **No**: the current app (built 7 Nov 2026 or
later) follows them by itself.

| Switch in `features.yaml` | What it does | On by default? | Rebuild needed? |
|---|---|---|---|
| `detect_goals` | Finds goals. The clip score starts at 0–0 and counts the goals each team scores in the uploaded video. | Yes | No |
| `goal_scorer_name` | Names who scored | Yes | No |
| `assister_name` | Tries to identify and save who assisted each goal on a new upload. | Yes | No |
| `show_assister_on_goal` | Shows the saved name and available shirt number below the matching goal on Match Summary. Refresh the page after a change. Player Performance can stay off. | Yes | No |
| `summary_team_filter` | Filter the Match Summary, highlights and written recap by team | Yes | No |
| `summary_team_chips` | Place the team filter in the Match Summary header and keep the scoreboard static | Yes | No |
| `show_goal_build_up` | Shows up to three connected passes before each goal on Match Summary | Yes | No |
| `score_jump_goals` | Counts a goal the score graphic shows only as a jump of one for each team. Its time and scorer are a guess | No | No |
| `detect_shots` | Lists shots on target, with a clip | No | No |
| `detect_saves` | Lists goalkeeper saves (no clip) | No | No |
| `detect_fouls` | Finds fouls, with a clip | Yes | No |
| `foul_double_check` | Reports a foul only when two kinds of evidence agree (contact, the action-spotting model, a free kick or card right after, the commentator). Fewer false fouls | Yes | No |
| `fouler_name` | Names who committed the foul and who was fouled | Yes | No |
| `detect_cards` | Finds yellow and red cards | No | No |
| `card_double_check` | Reports a card only when two kinds of evidence agree, or the model is very sure | Yes | No |
| `detect_penalties` | Finds penalty kicks | No | No |
| `detect_crosses` | Finds crosses into the box | No | No |
| `detect_passes` | Saves passes without generating pass clips | Yes | No |
| `passer_name` | Tries to identify the passer and receiver on new uploads with `detect_passes` enabled | Yes | No |
| `show_pass_count` | Groups passes by team and shows the total | Yes | No |
| `show_pass_details` | Shows the passer and receiver with available names and shirt numbers | Yes | No |
| `detect_corners` | Lists corners (from the action-spotting model, no player) | No | No |
| `detect_offsides` | Lists offsides (from the action-spotting model, no player) | No | No |
| `detect_free_kicks` | Lists free kicks (from the action-spotting model, no player) | No | No |
| `detect_substitutions` | Lists substitutions (from the action-spotting model, no player) | No | No |
| `highlight_clips` | Cuts video clips and a highlight reel | Yes | No |
| `team_performance` | Shows goals scored and fouls committed by each team | Yes | No |
| `player_performance` | Shows goals scored and fouls committed by each player | Yes | No |
| `performance_search` | Shows the search box and dropdown on both performance sheets | Yes | No |
| `performance_include_assisters` | Includes saved assists in Player Performance | No | No |
| `team_performance_chart` | Shows goals and fouls charts on Team Performance | Yes | No |
| `player_performance_chart` | Shows goals and fouls charts on Player Performance | Yes | No |
| `show_teams_initially` | Opens with all saved teams | No | No |
| `show_team_chart_initially` | Adds the comparison to the team list | No | No |
| `show_players_initially` | Opens with all eligible saved players | No | No |
| `show_player_chart_initially` | Adds the comparison to the player list | No | No |
| `player_team_filter` | Filters a selected player's history by team | Yes | No |
| `player_full_name_match` | Joins saved records by full name and lists all matching roster teams | Yes | No |
| `show_history_events` | Adds the Show events button to Match History in React | Yes | No |
| `home_highlights` | Adds Highlights to Home when at least one group is on | Yes | No |
| `all_match_highlights` | Shows All, Goals and Fouls across saved matches | Yes | No |
| `master_highlights` | Shows saved match reels under Master Highlights | Yes | No |
| `separate_goal_foul_reels` | Adds Goal highlights and Foul highlights to the match summary | No | No |
| `commentary_names` | Listens to English commentary to name players. Off = faster | Yes | No |
| `read_scoreboard` | Reads the TV score graphic. Enter the actual team names when confirming kits so the server can match the broadcast abbreviations. If the scoring team cannot be confirmed, React shows the number of detected goals and marks the team as unconfirmed. | Yes | No |
| `action_spotting` | A trained model that helps find goals and shots | Yes | No |

Open **Performance** from Home or Match History. Team Performance opens first.
To show only team totals, set `player_performance` to `enabled: no` and leave
`team_performance` on. Reopen the page to see the change. Both sheets use
saved events, so there is no need to upload the videos again.

With `performance_search` off, click a name in the table to see its history.
With `performance_include_assisters` off, a player appears for a match only
if they scored or committed a foul. Turn it on to include recorded assists
and show an Assists column. The separate `assister_name` switch controls
whether new analyses try to identify assisters.

Both sheets start with a search box and dropdown. To show all team rows
immediately, turn on `show_teams_initially`. To also show the comparison,
turn on `show_team_chart_initially`. The equivalent player settings are
`show_players_initially` and `show_player_chart_initially`. If both search
and the initial list are off, **Show all** opens the table.

Under **Player Performance**, select a player and use **Filter by team**.
Choose **All teams** to restore the complete record. With `player_full_name_match`
on, the dropdown includes every roster team for the same complete name.
Teams with no saved events show **No record found**. Different people with
identical names may be grouped. Turn this switch off to return to the
confirmation checkbox for eligible records with separate IDs.
Set `player_team_filter` to `enabled: no` for the original player screen.

To hide both team charts, set `team_performance_chart` to `enabled: no`.
The team table stays visible. Use `player_performance_chart` for the player
chart. Select a name to see the counts for each match. **Show all** expands
charts with more than five entries.

To open **Highlights** from Home, turn on `home_highlights`. Turn on
`all_match_highlights` for **All**, **Goals** and **Fouls**. Turn on
`master_highlights` for the full reels. Either group works alone. With
both groups off the button disappears. Save and refresh Home.

To hide **Show events**, set `enabled: no` under `show_history_events` and
reopen Match History. Set it to `yes` to show **All**, **Goals** and **Fouls**.
All includes only goals and fouls. This works on saved matches and leaves
the full summary, video processing and stored events unchanged.

For separate videos, leave `highlight_clips` on and set `enabled: true` under
`separate_goal_foul_reels`. New uploads use FFmpeg to make `goals.mp4` and
`fouls.mp4` for the events present. Reopen an older match to play its existing
clips in sequence for each type. Set `enabled: false` to hide both players
and stop creating those extra files. This keeps the full reel and saved clips.

Each block in `features.yaml` also has an `accuracy:` line saying how well that
feature has been tested. Many say "Unmeasured" — treat those results with care.
The full table with numbers and percentages is in [ACCURACY.md](ACCURACY.md).

### Where things appear in the app

| Event type | Match Events list (match summary) | Highlights page |
|---|---|---|
| Goals, fouls, cards, penalties, crosses, shots | Yes, when switched on | Yes, when switched on (they have clips) |
| Passes, saves, corners, offsides, free kicks, substitutions | Yes, when switched on | No — they have no video clips |

### If you make a typo

If a line in `features.yaml` is broken, the server ignores that feature's
setting, uses its default, and writes a warning in the server window. You can
also see the switches the server is using by opening this address in a browser
on the PC: `http://localhost:8000/api/features`.

---

## 3. "I want to…" — which file to change

**Who** column: **You** = anyone can do it by following the steps. **Dev** =
needs a developer. **APK** = the phone app must be rebuilt afterwards.

### Features and analysis

| I want to… | File or place | Who |
|---|---|---|
| Turn a feature on or off | `football_summary\features.yaml` | You |
| Make highlight clips longer or shorter | `football_summary\highlights\segments.py` (the numbers `LEAD_…` and `TAIL_…` seconds) | Dev |
| Choose which events get a video clip | `football_summary\highlights\segments.py` (`CLIP_EVENT_TYPES`) | Dev |
| Change how an event type such as `yellow_card` appears as `Yellow Card` | `backend/routers/processing.py` builds `eventName` in `get_match_summary` | Dev |
| Make goal or foul detection stricter or looser | `football_summary\track_events\detector.py` and `track_events\fouls.py` | Dev |
| Change how many player pictures you can flip through when naming teams | `football_summary\backend\routers\processing.py` (`TEAM_SAMPLE_IMAGES_PER_TEAM`, now 6) | Dev |
| Change how hard the server tries to read shirt numbers | `football_summary\pipeline_config.py` (`jersey_ocr_calls`) | Dev |

### Teams and players

| I want to… | File or place | Who |
|---|---|---|
| Add a missing team (e.g. Egypt) or fix a squad | Copy `football_summary\data\rosters\_template.json`, fill in the team and players, save it in the same folder, then run the "load squads" command in section 4 | You (careful) or Dev |
| Load a whole spreadsheet of squads | Run the "import spreadsheet" command in section 4 | You (careful) or Dev |
| Fix a misspelt team name | The database (table `teams`) — ask a developer | Dev |
| Let a nickname find a team (e.g. "Barca") | Add it to `"aliases"` in that team's file in `data\rosters\`, then run "load squads" | You (careful) |

A team only appears in the app's team list when it has at least one player with
a name in the database.

### The phone app

| I want to… | File | Who |
|---|---|---|
| Point the app at a different PC / new Wi-Fi address | In the app: login screen → **Server settings** → type the PC's address → **Save API address** | You (no rebuild) |
| Change the default server address built into the app | Build command in section 4 (`API_BASE_URL=…`) | Dev + APK |
| Change wording on the team-naming screen | `footy_ai_app\lib\screens\ai_processing_screen.dart` | Dev + APK |
| Change the match summary screen | `footy_ai_app\lib\screens\ai_match_summary.dart` | Dev + APK |
| Change the highlights page or its filter buttons | `footy_ai_app\lib\screens\match_highlights_list.dart` | Dev + APK |
| Change the "Another player" picture button | `footy_ai_app\lib\widgets\kit_sample_viewer.dart` | Dev + APK |
| Change the team search box | `footy_ai_app\lib\widgets\team_picker_sheet.dart` | Dev + APK |
| Change the app's main colours | `footy_ai_app\lib\theme.dart` | Dev + APK |
| Change the app's name on the phone | `footy_ai_app\android\app\src\main\AndroidManifest.xml` (`android:label`) | Dev + APK |

### Server and data

| I want to… | File or place | Who |
|---|---|---|
| Add a new piece of information the app can ask the server for | `football_summary\backend\routers\` (one file per area) | Dev (+ APK to show it) |
| Store a new kind of information in the database | `football_summary\backend\models.py` and `backend\schema.py` | Dev |
| Find analysed matches | Database `FootballDB`, tables `matches`, `events`, `occurrences` | Dev |
| Find video clips on the PC | `football_summary\backend\static\clips\` (one folder per analysis) | You |

---

## 4. Everyday commands

Open **PowerShell**, then copy and paste one line at a time.

**Start the server** (keep this window open while you use the app):
```powershell
cd D:\Projects\football_summary; .\.venv\Scripts\python.exe -m uvicorn backend.app:app --host 0.0.0.0 --port 8000
```

**Check the server is running** (in a browser on the PC): open `http://localhost:8000/health` — it should say `healthy`.

**Find the PC's Wi-Fi address** (to type into the app's Server settings):
```powershell
ipconfig
```
Look for "IPv4 Address" under "Wireless LAN adapter Wi-Fi", for example `192.168.1.20`.

**Load squads from the `data\rosters` files into the database:**
```powershell
cd D:\Projects\football_summary; .\.venv\Scripts\python.exe -m scripts.seed_roster
```
Add `--dry-run` at the end first to see what would change without changing anything.

**Import a squads spreadsheet:**
```powershell
cd D:\Projects\football_summary; .\.venv\Scripts\python.exe -m scripts.import_squads "C:\path\to\squads.xlsx" --dry-run
```
Remove `--dry-run` to really import.

**Build a new APK** (developer; takes about 5 minutes):
```powershell
cd D:\Projects\footyai\Footy_AI\footy_ai_app; flutter build apk --release --dart-define=API_BASE_URL=http://192.168.1.20:8000
```
Replace the address with the PC's address. The APK appears at
`footy_ai_app\build\app\outputs\flutter-apk\app-release.apk`. Copy it to the
phone and open it to install.

---

## 5. When do I need a new APK?

| Change | New APK? |
|---|---|
| Any switch in `features.yaml` | **No** |
| Adding teams or players | **No** |
| Changing analysis rules on the server | **No** |
| Changing the PC's address (use Server settings in the app) | **No** |
| Changing anything in the `footy_ai_app` folder | **Yes** |
| A switch whose `app_rebuild_needed` says `yes` | **Yes** |

---

## 6. Quick fixes

| Problem | Try this |
|---|---|
| App says it can't reach the server | Is the server window open? Are phone and PC on the same Wi-Fi? Is the address in Server settings right (see `ipconfig`)? |
| The team list in the app is empty | The server can't reach the database, or no teams are loaded — run "Load squads". |
| My team isn't in the list | Add it with a roster file (section 3, Teams and players). |
| I changed `features.yaml` but nothing changed | Did you save the file? Did you analyse a **new** video? Check `http://localhost:8000/api/features` on the PC. |
| Analysis is very slow | Normal on this PC: about 7 minutes for a 30-second clip, 30+ minutes for 3 minutes. Turning `commentary_names` off saves time. |
| Both team pictures show the same team | Tap **Another player** on the wrong picture until it shows the other kit. |


### Refresh player photos (React)

`refresh_player_samples` in `features.yaml` enables the Refresh player button on single-video and batch team confirmation. `src/components/PlayerSample.jsx` cycles through the existing `sample_images` returned by kit detection, with `sample_image` as fallback. The button appears only when multiple photos exist, preserves the entered team name, and wraps to the first photo. This matches the upstream Another player control; it does not rerun OCR or modify saved event identities. Refresh the screen after changing the switch.

The backend startup function in `backend/app.py` restores batches and cleans up stale uploads. New accounts are created through Sign Up.


### Generate a written clip summary on the backend computer

Install Ollama, start it, and run `ollama pull gemma3:4b` once while online. Open a saved match and use the written-summary button. The Python backend in `backend/written_summary.py` uses the local model to write a four- or five-sentence paragraph in the style of live football commentary. It uses the saved scorer and fouler when known and closes with a takeaway from that spell of play. Edit `SUMMARY_INSTRUCTIONS` there to change the writing style. Review the recap against the displayed events before sharing it.

### Team confirmation photos

For team confirmation, the outlined player identifies the kit in each photo. The selector keeps bright and striped fabric when comparing shirts and favors representative photos from frames showing both kit groups. Refresh player cycles through alternatives from the same group.

If a few sightings of a different shirt (such as a referee's) form a group by themselves, the selector sets them aside and checks the remaining players again. It shows photos only when both kits have enough distinct evidence. Use **Retry** on an existing failed chunk to run the check again on its saved video.
