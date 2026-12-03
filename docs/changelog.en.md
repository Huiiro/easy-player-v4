# Easy Player Changelog

[简体中文](changelog.zh.md)

This document lists features, improvements, and fixes in descending version order.

## v3.5.1

- Added Wired Frosted Glass and Amber Vinyl player backgrounds. Wired Frosted Glass provides brightness, frost, emboss, wire, disturbance, and speed controls; both backgrounds support reduced motion and GPU-unavailable fallbacks.
- Improved Stage background scenery, cameras, and occlusion rendering, reducing repeated calculations and refining background transitions and resource cleanup.
- Improved lyric scrolling and word-timed animation by reducing redundant style updates and scroll layout work. Animations stop while the page is hidden and realign when it becomes visible again.
- Refined Auto Mix bass handoff timing and correction strength to retain more of the full-band fade envelope, and avoided trimming fading outros prematurely before vocal analysis.
- Improved the optional vocal-separation component with on-demand tail analysis, sample-aligned reuse of vocal estimates covering the transition region, and cache hits that skip model loading.
- Added developer tools for Auto Mix evaluation and A/B listening, comparing transition candidates, native-engine rendering, fixed entry timing, and optional vocal separation, with waveform, spectrum, and transition measurements.
- Fixed an out-of-bounds read in transition preview rendering with a single frame and one gain point, added native regression coverage, and improved developer-tool type and static checks.

## v3.5.0

- Rebuilt the recommendation core around long-term, short-term, and session profiles derived from listening, likes, playlists, and tags. Unified scoring for daily recommendations and smart shuffle, with improved handling of repeats, quick skips, and negative feedback.
- Added a recommendation analysis page with audio matching evidence, similar tracks, and taste profiles, including auditions, pinned comparisons, and live-ranking or daily-recommendation views.
- Added local audio feature analysis for rhythm, timbre, harmony, loudness, and dynamics. Inspect BPM, confidence, and alternate tempos, correct half/double-time readings, or rerun detection. Background analysis pauses during playback.
- Added similar-track radio that starts from a seed song and selects subsequent tracks using content similarity, listening preferences, and the current track.
- Reworked the audio engine and DSP pipeline, improving processing order, signal-path and output-status displays, adding live EQ spectrum and output clip-guard status, and refining stream-end and device-failure handling.
- Added local audio processing profiles with save, apply, and delete actions for DSP parameters and order, playback speed, resampling, DoP, and transitions, plus audio-setting reset and engine restart controls.
- Reworked tag management, single-track and batch editing, and tag displays in song lists and the player. Multi-tag filtering now matches any selected tag, with improved ordering and keyboard controls.
- Improved song-table information columns and display settings. Added an option to queue and immediately play dropped audio files.
- Fixed labels distinguishing smart shuffle from regular shuffle, improved safeguards that stop automatic skipping after repeated playback failures, and refined player, menu, and related layouts.
- Fixed Windows taskbar window previews and thumbnail playback button updates, improving cleanup during window replacement and shutdown and native module package validation.

## v3.4.4

- Unified lyric format detection between the main process and player, improving recognition of LRC, ELRC, YRC, KRC, TTML, and plain text.
- Fixed embedded lyrics failing to load when synchronization fields are absent. Improved support for text tags and synchronized lyrics, filtered invalid timestamps, and preserved millisecond precision.
- Improved player background transitions by waiting for the incoming background to be ready, reducing flashes during track and background changes. Refined artwork decode reuse and animated background resource management.
- Improved custom background file import and access, reducing repeated image data transfers, retaining compatibility with older background settings, and cleaning up unused files.
- Improved startup and Home loading with deferred artwork loading for offscreen sections and idle search-index worker cleanup to reduce background resource use.
- Improved compatible playback session and queue snapshots, flushing complete state on exit while retaining efficient track-switch saves and restoration in older players.
- Refined lyric scrolling and rendering with lyric effects disabled, and improved resource cleanup during track switching, background media access, and application shutdown.

## v3.4.3

- Added a playlist reorder mode with drag-and-drop placement and saved custom song order, respected by default sorting.
- Improved track switching in large queues by saving playback sessions separately from the full queue and coalescing asynchronous writes, reducing repeated serialization and synchronous database work while retaining restoration of older playback state.
- Improved word-timed lyric animation, playback progress rendering, and animated backgrounds, reducing repeated calculations and resource use while paused.
- Improved daily discovery recommendations by rotating songs against recent recommendation history to reduce repeats across consecutive days, and refined the recommendations page layout.
- Added options to pin audio controls and lightweight mode to the header, plus a toggle for the Easy Lyrics link. Refined settings, search overlays, and footer menus.
- Clarified forced output sample rates versus automatic resampling, explained the Windows mix rate used by WASAPI shared mode, and adjusted sample-rate control availability.
- Made remote music source credential encryption and decryption asynchronous to reduce main-thread blocking while retaining credential error messages.
- Added MIT licenses for the application and plugin SDK, third-party notices, and bundled dependency license files, with a link in Settings.
- Updated Electron, SQLite, automatic updates, audio metadata, and other runtime dependencies, and removed the unused browser metadata dependency.

## v3.4.2

- Added a splash screen that shows initialization progress before the main window opens.
- Added the Modern player layout with bottom playback controls and optional auto-hide. Switch to the Classic layout in Settings.
- Added a player appearance drawer for artwork, backgrounds, lyric sizing and colors, and bar or dot spectrum styles.
- Added a Stage background with music-reactive cameras and lightsticks. It supports single and mixed colors, with density, uniformity, and brightness controls.
- Added the Frosted Glass interface effect and refined Liquid Glass controls for blur, dispersion, and surface appearance.
- Added artist portrait lookup through the NetEase Cloud Music, Kugou Music, and QQ Music source plugins, with options to restore local artwork and clear cached portraits.
- Fixed the local folder hierarchy in library browsing and refined player titles, volume icons, and settings layouts.
- Reduced redundant draws and texture uploads for static and paused scenes, sped up artwork color processing for mesh backgrounds, and improved resource cleanup when switching backgrounds or closing views.
- Fixed release builds that failed when the SoundTouch source download timed out by using a local source archive verified with SHA-512.

## v3.4.0

- Added in-app update checks, downloads, and restart-to-install controls, with optional startup checks, update notifications, and per-version dismissal.
- Added settings search to locate groups by setting names, descriptions, and keywords.
- Added library folder monitoring to import new songs from enabled folders and subfolders, including startup checks, folder management, and optional import notifications. Fixed repeated imports after file deletion.
- Added drag-and-drop import of local audio files and folders. Improved missing-song cleanup and added relocation matching against a newly selected music folder.
- Added duplicate detection with quick file-hash and metadata checks, local audio fingerprint matching, progress, analysis caching, and confirmation before cleanup. Similar recordings are review candidates; files are not deleted automatically.
- Added Windows system media controls with song details, artwork, and playback actions. Improved the taskbar playback bar, thumbnail buttons, and artwork updates.
- Added network proxy modes for direct connections, system settings, and custom HTTP, HTTPS, or SOCKS5 proxies, covering host-managed plugin requests, plugin installation, and host media resolution and downloads. Settings persist across restarts.
- Added a built-in Liquid Glass toggle that works with theme colors, custom images, and videos, with consistent materials for sidebars, footers, dialogs, menus, and controls. Improved live refraction, scrolling, and resource cleanup, and expanded glass styling variables for theme plugins.
- Added a particle-flow player background. Improved mesh backgrounds, ambient colors, artwork, and background transitions, and reduced animation overhead when pages are hidden or reduced motion is enabled.
- Improved installation, status checks, and cache management for the optional Auto Mix vocal-separation component, along with cross-format transitions. Crossfades and Auto Mix pause at playback speeds other than 1x and resume at normal speed.
- Fixed YRC word-timed lyric parsing and lyric wave animations, and refined lyric zoom, offset controls, and desktop lyrics settings.
- Improved player, footer, and More menu layouts and interactions. Unified dialog styling and fixed cleanup after closing, with refinements to search overlays, page scrolling, and settings layouts.
- Fixed default playlist sorting and multi-selection actions, and improved list loading, page transitions, and performance during playback.
- Improved Windows and macOS ARM64 builds and runtime dependency packaging, pinned and verified media-resolution and audio-fingerprint tools, and added on-demand Auto Mix component downloads.

## v3.3.1

- Added a persistent Windows playback bar beside the system tray, showing the song title and artist, with previous, play/pause, and next controls and a toggle in System settings.

## v3.3.0

- Added a plugin management page for on-demand installation, updates, enabling, disabling, and removal of official source and theme plugins, plus log filtering, export, and clearing. Startup does not download plugins automatically.
- Moved NetEase Cloud Music, Kugou, and QQ Music lyrics, artwork, and metadata, plus Bilibili and YouTube media search and downloads, into independent official plugins, with a public plugin SDK.
- Moved Black Hole, Rainy Night, Aurora, Ocean, Sunset, Forest, Matrix, Starfield, Star Trails, and DNA backgrounds into separately installable theme plugins. Added local third-party data and shader theme packages; official code backgrounds run in sandboxed frames.
- Added WebDAV, SMB, FTP, explicit and implicit FTPS, and SFTP remote file sources, and expanded Subsonic support. Unified connection and authentication settings, encrypted credential storage, SFTP host fingerprint verification, and remote song caching.
- Added source metadata search and preview with selective local file updates for tags, artwork, and lyrics. Added tag reload, revision checks to prevent stale edits, and restrictions on modifying files in playback.
- Expanded lyrics management with a timeline editor, original/translation/romanization processing, format conversion, import, export, and saving. Added per-song lyric offsets and batch flags for instrumental tracks and disabled network lyrics.
- Added Auto Mix with beat, key, and boundary-silence analysis for adaptive crossfades, including continuous transitions across PCM sample rates, channel layouts, and bit depths. An optional local stem runtime provides vocal protection and entry near the next vocal; without it, standard Auto Mix remains available.
- Added a compact player layout and refined artwork, lyrics, footer, and audio controls, including footer auto-hide and swipe interactions, narrow-window layouts, and page transitions.
- Expanded Windows window materials with Mica and Acrylic, and unified theme colors, background transitions, and custom theme resource rendering.
- Improved global and source search, album browsing, song sorting and columns, playlist headers, card motion, sidebar covers, and menu positioning.
- Added batch song preferences and clearing of less-recommended records, and refined recommendation feedback and genre separator handling.
- Fixed old tracks returning after queue clearing, navigation resets on queue refresh, and stale asynchronous track-switch updates. Improved window readiness, desktop lyrics stacking, downloaded audio finalization, and temporary file paths.

## v3.2.2

- Added custom themes with JSON and ZIP package import, switching, export, replacement by name, and deletion.
- Added resource manifests for assigning images, fonts, and text to supported regions, including playback thumb images and bundled font licenses.
- Added third-party theme risk notices and a 10-second import preview. Confirm to save, or cancel, press Esc, or let the timeout restore the previous theme. Later switches between installed themes and the default appearance take effect immediately.
- Custom themes replace the main background by default, with an option to retain the existing background. Fixed theme greetings overriding the user's custom home greeting.
- Unified shared control styles and exposed theme variables and public classes for sidebars, buttons, inputs, progress bars, dialogs, drawers, and menus.
- Fixed the primary color showing through transparent or translucent unplayed tracks, making the entire playback progress bar appear the same color.
- Added footer layouts with centered progress or a top progress line, adjustable maximum width and progress area proportions, responsive layouts, and overflow actions in the More menu.
- Added dedicated recommendation playlist pages. Click a playlist name on Home to view the full dated collection, with play-all, search, sorting, and song actions. Cover clicks retain playback controls.
- Regular and recommendation playlists independently remember whether their headers are collapsed or expanded across navigation and restarts.
- Added liked songs and recommendations to Home quick navigation, and matched listening-period and audio-quality icon hover effects to other overview cards.
- Added a song preference button before the player speed control. It cycles through neutral, liked, and disliked, shown as an outlined heart, filled heart, and thumbs-down icon. The larger thumbs-down icon keeps the button dimensions unchanged.
- Added statistics controls and data clearing. Disabling statistics stops recording and hides related statistics, history, and recommendations.
- Added a reset-to-defaults action for interface, player, shortcut, and other preferences while keeping library files and playback statistics.
- Added folder context menu actions to play songs and add them to a playlist.
- Expanded theme authoring documentation with variable defaults and scope, resource manifests, font guidance, and importable examples.

## v3.2.1

- Added configurable local and global shortcuts for seeking forward or backward by 5 seconds, liking songs, recommending songs less, and toggling desktop lyrics.
- Added Ctrl+E as the default shortcut to enable lightweight mode. Exiting lightweight mode remains a manual action.
- Fixed the lightweight mode shortcut when the saved mode did not match the actual window, and fixed interface settings not being saved to the database.
- Added single-song imports to the library, allowing users to select a local audio file.
- Renamed folder import actions to "Import folder".
- Added "Ignore songs shorter than 5 seconds", enabled by default. Folder and single-song imports both honor this setting and report the number of skipped files.
- Moved audio controls from the footer to the header.
- Added an automatically generated build number, available in Settings.
- Added an in-app changelog with offline access and Chinese or English content matching the interface language.
- Improved library search with pinyin, romanization, and relevance sorting, and refined mixed Chinese, English, and Japanese name ordering.

## v3.0.17

- Improved lyrics and desktop lyrics performance.
- Refined text and layout on the settings page.
- Added video background support.

## v3.0.13

- Corrected the position of macOS window controls.
- Improved the liquid background shader and fixed a black screen when opening it for the first time.
- Fixed liquid background reuse when a song has no cover art.
- Corrected song counts shown for parent folders.
- Added support for pressing Esc to leave the player page.

## v3.0.11

- Added a liquid background.

## v3.0.10

- Added support for following the system theme.
- Added the Windows Mica effect.
- Improved application performance and display.
- Fixed lyrics line wrapping and other known issues.

## v3.0.9

- Added macOS support.
- Fixed known issues.

## v3.0.8

- Improved player cover art, panels, and controls.
- Expanded lyrics format support and added romanized lyrics.
- Adjusted lyrics text spacing.

## v3.0.7

- Added customizable lyrics colors.
- Added the ability to add songs to playlists from the player.
- Fixed desktop lyrics layering and improved lyrics performance.
- Fixed playback history sorting.
- Refined interface colors and fixed other known issues.

## v3.0.6

- Improved application performance.
- Fixed display issues.

## v3.0.5

- Fixed application packaging.
- Corrected the stacking order of the scan progress window.
- Fixed lyrics source settings not being saved correctly.
- Fixed issues related to the item loading limit.

## v3.0.4

- Added the download center.
- Added support for copying song titles.
- Improved the interface, settings, and color styles.
- Fixed the selection component and issues preventing text selection.

## v3.0.3

- Added background styles.
- Fixed display issues and problems with the reduced motion setting.
- Refined card styles on the home and settings pages.
- Fixed footer animations.

## v3.0.2

- Fixed the color picker.
- Fixed player panel animations and control interactions.
- Fixed page display issues.

## v3.0.1

- Fixed application updates.
