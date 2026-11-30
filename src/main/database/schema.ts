export const DATABASE_SCHEMA_VERSION = 3

export const schemaV3 = `
  CREATE TABLE IF NOT EXISTS song_audio_features (
    song_id INTEGER PRIMARY KEY REFERENCES song(id) ON DELETE CASCADE,
    file_version TEXT NOT NULL,
    feature_version INTEGER NOT NULL,
    features_json TEXT,
    retry_after INTEGER NOT NULL DEFAULT 0
  );

  CREATE TRIGGER IF NOT EXISTS invalidate_song_audio_features
  AFTER UPDATE OF audio, source_id, duration, file_size ON song
  WHEN OLD.audio IS NOT NEW.audio OR OLD.source_id IS NOT NEW.source_id
    OR OLD.duration IS NOT NEW.duration OR OLD.file_size IS NOT NEW.file_size
  BEGIN
    DELETE FROM song_audio_features WHERE song_id = NEW.id;
  END;

  CREATE TABLE IF NOT EXISTS song_recommendation_tempo (
    song_id INTEGER PRIMARY KEY REFERENCES song(id) ON DELETE CASCADE,
    bpm REAL NOT NULL CHECK (bpm >= 35 AND bpm <= 300)
  );

  CREATE TRIGGER IF NOT EXISTS invalidate_song_recommendation_tempo
  AFTER UPDATE OF audio, source_id ON song
  WHEN OLD.audio IS NOT NEW.audio OR OLD.source_id IS NOT NEW.source_id
  BEGIN
    DELETE FROM song_recommendation_tempo WHERE song_id = NEW.id;
  END;

  CREATE TABLE IF NOT EXISTS recommendation_feedback (
    id INTEGER PRIMARY KEY,
    song_id INTEGER NOT NULL REFERENCES song(id) ON DELETE CASCADE,
    occurred_at INTEGER NOT NULL,
    preference INTEGER CHECK (preference IN (-1, 0, 1)),
    CHECK (occurred_at >= 0)
  );
  CREATE INDEX IF NOT EXISTS idx_recommendation_feedback_song
    ON recommendation_feedback(song_id, occurred_at, id);

  INSERT INTO recommendation_feedback (song_id, occurred_at, preference)
  SELECT s.id, CAST(unixepoch('subsec') * 1000 AS INTEGER), s.preference
  FROM song s WHERE s.preference != 0 AND NOT EXISTS (
    SELECT 1 FROM recommendation_feedback f WHERE f.song_id = s.id
  );

  CREATE TABLE IF NOT EXISTS recommendation_play_context (
    play_id INTEGER PRIMARY KEY REFERENCES play_history(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    queue_kind TEXT NOT NULL CHECK (queue_kind IN ('ordered', 'shuffle', 'recommendation'))
  );
  CREATE TABLE IF NOT EXISTS recommendation_audio_revision (
    song_id INTEGER PRIMARY KEY REFERENCES song_audio_features(song_id) ON DELETE CASCADE,
    analyzed_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_play_history_started ON play_history(started_at);
`

// Seed the default positions from the order existing playlists displayed.
export const schemaV2 = `
  WITH ordered AS (
    SELECT id, ROW_NUMBER() OVER (
      PARTITION BY song_list_id ORDER BY created_at, id
    ) - 1 AS position
    FROM song_list_item
  )
  UPDATE song_list_item
  SET position = ordered.position
  FROM ordered
  WHERE song_list_item.id = ordered.id AND song_list_item.position IS NOT ordered.position;
`

export const schemaV1 = `
  CREATE TABLE IF NOT EXISTS music_source (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    type TEXT,
    server TEXT,
    base_url TEXT,
    user TEXT,
    secret TEXT,
    auth_type TEXT,
    status TEXT,
    source_order INTEGER DEFAULT 0,
    imported_count INTEGER DEFAULT 0,
    song_count INTEGER DEFAULT 0,
    last_connect DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS folder (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pid INTEGER,
    name TEXT NOT NULL,
    full_path TEXT NOT NULL UNIQUE,
    is_root_path INTEGER NOT NULL,
    import_time TEXT NOT NULL,
    FOREIGN KEY(pid) REFERENCES folder(id)
  );

  CREATE TABLE IF NOT EXISTS song (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    artist TEXT,
    album TEXT,
    duration INTEGER,
    cover TEXT,
    cover_analysis_path TEXT,
    cover_primary TEXT,
    cover_secondary TEXT,
    cover_lyrics_dark INTEGER,
    cover_analysis_version INTEGER,
    audio TEXT NOT NULL UNIQUE,
    folder_id INTEGER NOT NULL,
    is_newest INTEGER DEFAULT 0,
    lrc TEXT,
    lyric_format TEXT,
    translation TEXT,
    translation_format TEXT,
    romanization TEXT,
    romanization_format TEXT,
    year INTEGER,
    genre TEXT,
    bitrate INTEGER,
    sample_rate INTEGER,
    bit_depth INTEGER,
    channels INTEGER,
    format TEXT,
    file_name TEXT,
    file_size INTEGER,
    play_times INTEGER DEFAULT 0,
    track_no INTEGER,
    disk_no INTEGER,
    song_status INTEGER DEFAULT 1,
    source_id INTEGER,
    remote_id TEXT,
    offset_ms INTEGER CHECK(offset_ms BETWEEN -5000 AND 5000),
    disable_network_lyrics INTEGER NOT NULL DEFAULT 0 CHECK(disable_network_lyrics IN (0, 1)),
    instrumental INTEGER NOT NULL DEFAULT 0 CHECK(instrumental IN (0, 1)),
    preference INTEGER NOT NULL DEFAULT 0 CHECK(preference IN (-1, 0, 1)),
    created_at DATETIME DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY(folder_id) REFERENCES folder(id) ON DELETE RESTRICT,
    FOREIGN KEY(source_id) REFERENCES music_source(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS library_import_exclusion (
    audio TEXT PRIMARY KEY,
    excluded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS song_list (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    cover TEXT,
    custom_cover TEXT,
    description TEXT,
    position INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS song_list_item (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_list_id INTEGER NOT NULL,
    song_id INTEGER NOT NULL,
    position INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY(song_list_id) REFERENCES song_list(id) ON DELETE CASCADE,
    FOREIGN KEY(song_id) REFERENCES song(id) ON DELETE CASCADE,
    UNIQUE(song_list_id, song_id)
  );

  CREATE TABLE IF NOT EXISTS tag (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    color TEXT DEFAULT '#888888',
    description TEXT,
    tag_order INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS song_tag (
    song_id INTEGER NOT NULL,
    tag_id INTEGER NOT NULL,
    PRIMARY KEY (song_id, tag_id),
    FOREIGN KEY(song_id) REFERENCES song(id) ON DELETE CASCADE,
    FOREIGN KEY(tag_id) REFERENCES tag(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id INTEGER NOT NULL UNIQUE,
    play_time DATETIME NOT NULL,
    FOREIGN KEY(song_id) REFERENCES song(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS play_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id INTEGER NOT NULL,
    playlist_id INTEGER,
    playlist_name TEXT,
    started_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    played_ms INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    end_reason TEXT,
    start_origin TEXT NOT NULL DEFAULT 'automatic',
    ended_at INTEGER,
    skip_feedback INTEGER NOT NULL DEFAULT 1 CHECK(skip_feedback IN (0, 1)),
    FOREIGN KEY(song_id) REFERENCES song(id) ON DELETE CASCADE,
    FOREIGN KEY(playlist_id) REFERENCES song_list(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS download_task (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT,
    resource_id TEXT,
    sub_id TEXT,
    title TEXT,
    file_path TEXT,
    quality TEXT,
    extra_json TEXT,
    status TEXT,
    progress INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS app_setting (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS recommendation_daily (
    local_date TEXT PRIMARY KEY,
    cutoff_at INTEGER NOT NULL,
    groups_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_song_title ON song(title);
  CREATE INDEX IF NOT EXISTS idx_song_artist ON song(artist);
  CREATE INDEX IF NOT EXISTS idx_song_album ON song(album);
  CREATE INDEX IF NOT EXISTS idx_song_folder_id ON song(folder_id);
  CREATE INDEX IF NOT EXISTS idx_song_source_id ON song(source_id);
  CREATE INDEX IF NOT EXISTS idx_song_source_remote ON song(source_id, remote_id);
  CREATE INDEX IF NOT EXISTS idx_history_play_time ON history(play_time DESC);
  CREATE INDEX IF NOT EXISTS idx_play_history_song_id ON play_history(song_id);
  CREATE INDEX IF NOT EXISTS idx_play_history_song_time ON play_history(song_id, started_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_task
    ON download_task (platform, resource_id, sub_id, quality);

  -- Clear cached artwork analysis whenever the cover changes.
  CREATE TRIGGER IF NOT EXISTS invalidate_song_cover_analysis
  AFTER UPDATE OF cover ON song
  WHEN OLD.cover IS NOT NEW.cover
  BEGIN
    UPDATE song
    SET cover_analysis_path = NULL,
        cover_primary = NULL,
        cover_secondary = NULL,
        cover_lyrics_dark = NULL,
        cover_analysis_version = NULL
    WHERE id = NEW.id;
  END;

  -- Reimporting a song consumes its deletion marker, regardless of the import entry point.
  CREATE TRIGGER IF NOT EXISTS clear_library_import_exclusion
  AFTER INSERT ON song
  BEGIN
    DELETE FROM library_import_exclusion WHERE audio = NEW.audio;
  END;
`
