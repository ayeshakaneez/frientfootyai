# Footy AI for Android

The Android project runs independently of the Desktop app.

## Set up a new Windows laptop

This repository contains the React Native client, FastAPI backend, SQL Server schema code, roster data and Android build scripts. The project runs on a laptop with an Android phone connected by USB. The phone uses port 8002 to reach the laptop. Port 8081 is for the optional development preview.

### 1. Install the source and dependencies

Use Git, Node.js with npm, Python 3.12, SQL Server Express with a running `.\SQLEXPRESS` instance, and Microsoft ODBC Driver 18 for SQL Server. The commands assume a fresh folder on the D drive. The launchers and Metro configuration use this folder layout.

```powershell
git clone https://github.com/ayeshakaneez/frientfootyai.git D:\Friend_Footy_Ai
Set-Location D:\Friend_Footy_Ai
npm ci
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.runtime.txt
```

### 2. Prepare the database and roster

Use a Windows account with permission to create the database and tables. The database module creates `Friend_Footy_DB` if needed. The following commands initialise the tables and import the team and player JSON files in `backend/data/rosters` on a fresh installation.

```powershell
Set-Location D:\Friend_Footy_Ai\backend
..\.venv\Scripts\python.exe -m scripts.seed_roster
Set-Location ..
```

The separate `scripts/seed-roster.sql` script is only for copying reference rows from an existing `Final_footy_DB` on the same server. Skip it for a fresh installation. Each installation starts with its own match history, users and favourites.

### 3. Restore local tools and models

- Put FFmpeg and FFprobe in `tools\ffmpeg.exe` and `tools\ffprobe.exe`. Extract Android Platform Tools under `tools\platform-tools` so it contains `adb.exe`.
- Obtain the matching model files from an authorised source. Put `best.pt`, `ball_detector_best.pt`, `final_model_80.pth`, `checkpoint_088.pt` and its accompanying `config.json` in `backend\models`. The application needs the tracking weights for video analysis.
- For commentary, faster-whisper uses the small model under `backend\models\whisper`. Prepare the Whisper and PaddleOCR downloads before working offline.
- For written summaries, install Ollama on the laptop, run `ollama pull gemma3:4b` once and keep Ollama running.

### 4. Run the app

For a development preview, run `Start.cmd` and open [the preview](http://127.0.0.1:8081). Check [the API feature settings](http://127.0.0.1:8002/api/features) once the server starts.

For a standalone Android build, put JDK 21 at `D:\FootyTools\jdk` and the Android SDK at `D:\FootyTools\sdk`. Install Android platform 37, Build Tools 37.0.0, NDK 27.1.12297006 and CMake 3.22.1. Run `Build-APK.cmd` from the project folder. The script generates the native Android project from `app.json` and `scripts/allow-local-api.js` and builds an ARM64 APK. The first build needs internet access for build dependencies. Keep the generated signing key private and use the same key for future updates.

The repository omits model weights, local tools, installed libraries, generated native build files, APKs, signing keys, videos, database files and user records.

### Source history

The backend builds on [football_summary](https://github.com/DevilSinister/football_summary/tree/jugaad2.0). Earlier client and branch notes in the backend directory describe the upstream project. Use the React Native screens in `src` and the launchers here for this version.

## Use the APK with a USB cable

1. Connect your Android phone to the laptop with a data cable. Keep USB debugging enabled and authorise your own computer on the phone.
2. Double-click **Start-USB.cmd** on the laptop. It starts the local API if needed, reconnects the USB link and opens Footy AI. On first use, it installs **Footy-AI.apk** if the app is missing.
3. Keep the laptop awake and connected. Tap **Upload Match** to choose a video on the phone. Choose clips from just one match if you select multiple videos.

The APK contains the interface. Your laptop runs the video models, SQL Server and the optional local Ollama service for written summaries. A packaged APK needs no Metro server or Expo Go. Double-click **Start-USB.cmd** again after reconnecting the cable. If the app was opened with the laptop disconnected, close the phone app and reopen it after reconnecting.

## Learn the project

| File | What happens here |
| --- | --- |
| src/App.jsx | Choose a screen, load the switches and draw the bottom bar. |
| src/navigation.js | Send a path and optional data to another screen. |
| src/screens/HomeScreen.jsx | Change the home buttons and the limit of five recent matches. |
| src/screens/MatchHistoryScreen.jsx | Show MatchList in history mode or favourites mode. |
| src/components/MatchList.jsx | Fetch matches, then pass one match at a time to MatchCard. |
| src/components/MatchCard.jsx | Show the buttons for one match. A combined match has a batchId. |
| src/screens/UploadScreen.jsx | Pick one or more videos and make the upload form. |
| src/screens/ProcessingScreen.jsx | Show progress, confirm team kits and follow a batch. |
| src/screens/MatchSummaryScreen.jsx | Fetch a single or combined result, then show its score and events. |
| src/screens/Highlights.jsx | Show the highlight library, a particular match or an expanded clip. |
| src/screens/PerformanceScreen.jsx | Search and filter player and team records. |
| src/services/api.js | Send requests to the laptop and read the replies. |
| backend/features.yaml | Change a feature between yes and no, then reopen the screen. |

For example, MatchList fetches the saved matches. If one record has matchId 25, its card receives that record as the match prop. Pressing the highlights button sends that ID through navigation. Highlights reads the ID and requests the corresponding match from the API. No ID is hard-coded in a button.

## Make the same change in each project

Both projects are independent. Find the same file in each project, then edit the matching code. A Desktop edit stays on Desktop.

| Task | Search for this code in both projects |
| --- | --- |
| Add a route in src/App.jsx | `<Route path="/about" element={<AboutScreen />} />` |
| Add a bottom button in src/App.jsx | `<NavItem icon="home" label="Home" to="/home" />` |
| Add a Home button in src/screens/HomeScreen.jsx | `const actions` and `ActionIcon` |
| Show more recent cards in HomeScreen.jsx | `<MatchList home limit={5} />` |
| Add a button to every match card | `openHighlights` in src/components/MatchCard.jsx |
| Filter events in one card | `changeFilter` and `renderEvent` in src/components/MatchEvents.jsx |
| Change a selected team filter | `selectedTeam` in src/screens/MatchSummaryScreen.jsx |
| Change the order of clips | `playNext` in src/components/MatchHighlights.jsx |
| Change video selection | `selectedFiles`, `handleFileSelect` and `moveFile` in src/screens/UploadScreen.jsx |
| Send another upload field | In `startUpload`, put `form.append(...)` before `uploadVideo(...)`. The Python router must also accept the field. |
| Find the request for all saved matches | `fetchAllMatches` and `loadMatchCard` in src/services/api.js |
| Change a performance calculation | src/services/performance.js contains the same calculations in both projects. |

### One button, two interfaces

Inside MatchCard, the variable `match` refers to the card being displayed. Both versions can use the same handler.

```jsx
function openPractice() {
  navigate('/about', { state: { matchId: match.matchId, batchId: match.batchId } });
}
```

The web project uses a button.

```jsx
<button onClick={openPractice}>Practice</button>
```

React Native uses a pressable area and a text label.

```jsx
<Pressable onPress={openPractice}>
  <Label>Practice</Label>
</Pressable>
```

Read the selection in AboutScreen with `const { state } = useLocation();`. Use `state?.batchId` for combined matches and `state?.matchId` for a single match. Import `useLocation` from `react-router-dom` on Desktop and `../navigation` in the phone's screens.

The mobile project uses View for layout, Label for text, TextInput for typing and StyleSheet for appearance. Android has its own file picker and video player. Its navigation helpers live in src/navigation.js. Device storage is handled by src/storage.js.

## Local setup

- **Android API connection** uses 127.0.0.1 on port 8002 through USB. The API is bound to the laptop's loopback address by default.
- **SQL Server** uses .\SQLEXPRESS and Friend_Footy_DB. SQL Server manages the data files locally. The roster seeder loads the reference teams and players.
- **Optional development preview** uses Start-Backend.cmd and Start-Frontend.cmd on port 8081 for the frontend. The APK uses the React Native code bundled when it was built. Rebuild after editing JavaScript or native resources. Editing backend flags needs no APK rebuild.
- **Rebuild** by double-clicking Build-APK.cmd. The ARM64 APK is signed locally. Keep D:\FootyTools\signing private and backed up for updates. To update the installed app after a rebuild, run the following in PowerShell in this folder.

```powershell
.\tools\platform-tools\adb.exe -d install --no-streaming --no-incremental -r .\Footy-AI.apk
```

Do not share signing files, local credentials, database files, uploaded videos or model caches. Installing only the APK on another phone still requires a laptop running the separate backend and a USB link. The ordinary launcher uses only port 8002 and does not stop or restart the Desktop app.
