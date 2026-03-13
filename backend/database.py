import sqlite3
import os

DB_PATH = os.path.join(os.path.dirname(__file__), '..', 'data', 'youtube.db')

def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    conn = get_db()
    c = conn.cursor()

    c.execute('''
        CREATE TABLE IF NOT EXISTS channels (
            id TEXT PRIMARY KEY,
            name TEXT,
            gmail TEXT,
            thumbnail TEXT,
            token_json TEXT,
            added_at TEXT DEFAULT (datetime('now'))
        )
    ''')

    c.execute('''
        CREATE TABLE IF NOT EXISTS daily_stats (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            channel_id TEXT,
            date TEXT,
            views INTEGER DEFAULT 0,
            subscribers INTEGER DEFAULT 0,
            watch_time_minutes REAL DEFAULT 0,
            estimated_revenue REAL DEFAULT 0,
            impressions INTEGER DEFAULT 0,
            ctr REAL DEFAULT 0,
            UNIQUE(channel_id, date)
        )
    ''')

    c.execute('''
        CREATE TABLE IF NOT EXISTS videos (
            id TEXT PRIMARY KEY,
            channel_id TEXT,
            title TEXT,
            status TEXT,
            published_at TEXT,
            scheduled_at TEXT,
            thumbnail TEXT,
            views INTEGER DEFAULT 0,
            likes INTEGER DEFAULT 0,
            comments INTEGER DEFAULT 0,
            duration TEXT,
            updated_at TEXT DEFAULT (datetime('now'))
        )
    ''')

    # Add new columns if they don't exist
    for col, definition in [
        ('tags', "TEXT DEFAULT ''"),
        ('milestone_alerted', "TEXT DEFAULT '[]'"),
    ]:
        try:
            c.execute(f"ALTER TABLE channels ADD COLUMN {col} {definition}")
        except Exception:
            pass  # Column already exists

    conn.commit()
    conn.close()
