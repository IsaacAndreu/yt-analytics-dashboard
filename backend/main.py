import os
import io
import csv
import json
import uuid
from datetime import datetime
from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse, RedirectResponse, FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .database import init_db, get_db
from .auth import create_auth_url, exchange_code, get_user_email
from .youtube_api import fetch_channel_info, fetch_videos, fetch_analytics, fetch_today_stats, fetch_monthly_stats
from .scheduler import start_scheduler, check_scheduled_alerts, weekly_report, check_milestone_alerts, check_performance_alerts

app = FastAPI(title="YouTube Dashboard")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

FRONTEND_DIR = os.path.join(os.path.dirname(__file__), '..', 'frontend')
app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")

@app.on_event("startup")
def startup():
    init_db()
    start_scheduler()
    print("[App] Base de datos inicializada")

# ─── AUTH ────────────────────────────────────────────────────────────────────

@app.get("/auth/login")
def auth_login():
    state = str(uuid.uuid4())
    url = create_auth_url(state)
    return {"url": url, "state": state}

@app.get("/auth/callback")
def auth_callback(code: str, state: str):
    try:
        token_data = exchange_code(state, code)
        token_json = json.dumps(token_data)

        channel_info = fetch_channel_info(token_json)
        if not channel_info:
            raise HTTPException(status_code=400, detail="No se encontró ningún canal en esta cuenta")

        email = get_user_email(token_json)

        conn = get_db()
        conn.execute('''
            INSERT OR REPLACE INTO channels (id, name, gmail, thumbnail, token_json)
            VALUES (?, ?, ?, ?, ?)
        ''', (channel_info['id'], channel_info['name'], email, channel_info['thumbnail'], token_json))
        conn.commit()
        conn.close()

        return RedirectResponse(url="/?success=1")
    except Exception as e:
        return RedirectResponse(url=f"/?error={str(e)}")

# ─── CHANNELS ────────────────────────────────────────────────────────────────

@app.get("/api/channels")
def get_channels():
    conn = get_db()
    rows = conn.execute("SELECT id, name, gmail, thumbnail, added_at, tags FROM channels").fetchall()
    conn.close()
    return [dict(r) for r in rows]

@app.delete("/api/channels/{channel_id}")
def delete_channel(channel_id: str):
    conn = get_db()
    conn.execute('DELETE FROM channels WHERE id = ?', (channel_id,))
    conn.execute('DELETE FROM daily_stats WHERE channel_id = ?', (channel_id,))
    conn.execute('DELETE FROM videos WHERE channel_id = ?', (channel_id,))
    conn.commit()
    conn.close()
    return {"ok": True}

class TagsUpdate(BaseModel):
    tags: str = ''

@app.patch("/api/channels/{channel_id}/tags")
def update_tags(channel_id: str, body: TagsUpdate):
    conn = get_db()
    conn.execute('UPDATE channels SET tags = ? WHERE id = ?', (body.tags, channel_id))
    conn.commit()
    conn.close()
    return {"ok": True}

# ─── STATS ───────────────────────────────────────────────────────────────────

@app.get("/api/channels/{channel_id}/stats/realtime")
def get_realtime_stats(channel_id: str):
    conn = get_db()
    row = conn.execute('SELECT token_json FROM channels WHERE id = ?', (channel_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Canal no encontrado")
    info = fetch_channel_info(row['token_json'])
    today = fetch_today_stats(row['token_json'], channel_id)
    return {**info, **today}

@app.get("/api/channels/{channel_id}/stats/history")
def get_history(channel_id: str, days: int = 30):
    conn = get_db()
    rows = conn.execute('''
        SELECT date, views, subscribers, watch_time_minutes, estimated_revenue, impressions, ctr
        FROM daily_stats
        WHERE channel_id = ?
        ORDER BY date DESC
        LIMIT ?
    ''', (channel_id, days)).fetchall()
    conn.close()
    return [dict(r) for r in rows]

@app.get("/api/channels/{channel_id}/stats/monthly")
def get_monthly_stats(channel_id: str, months: int = 12):
    conn = get_db()
    row = conn.execute('SELECT token_json FROM channels WHERE id = ?', (channel_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Canal no encontrado")
    data = fetch_monthly_stats(row['token_json'], channel_id, months=months)
    return data

@app.get("/api/channels/{channel_id}/stats/analytics")
def get_analytics(channel_id: str, days: int = 30):
    conn = get_db()
    row = conn.execute('SELECT token_json FROM channels WHERE id = ?', (channel_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Canal no encontrado")
    data = fetch_analytics(row['token_json'], channel_id, days=days)
    return data

@app.get("/api/channels/{channel_id}/best-day")
def get_best_day(channel_id: str):
    conn = get_db()
    rows = conn.execute(
        "SELECT published_at, views FROM videos WHERE channel_id = ? AND status = 'processed' AND views > 0 AND published_at IS NOT NULL AND published_at != ''",
        (channel_id,)
    ).fetchall()
    conn.close()

    day_names = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']
    day_stats = {i: {'count': 0, 'views': 0} for i in range(7)}

    for row in rows:
        try:
            pub = row['published_at'].replace('Z', '+00:00')
            dt = datetime.fromisoformat(pub)
            wd = dt.weekday()  # 0=Monday
            day_stats[wd]['count'] += 1
            day_stats[wd]['views'] += row['views']
        except Exception:
            pass

    result = []
    for i in range(7):
        s = day_stats[i]
        avg = s['views'] // s['count'] if s['count'] > 0 else 0
        result.append({'day': day_names[i], 'avg_views': avg, 'count': s['count']})
    return result

# ─── VIDEOS ──────────────────────────────────────────────────────────────────

@app.get("/api/channels/{channel_id}/videos")
def get_videos(channel_id: str, status: str = None):
    conn = get_db()
    if status == 'scheduled':
        rows = conn.execute(
            "SELECT * FROM videos WHERE channel_id = ? AND scheduled_at != '' AND scheduled_at IS NOT NULL ORDER BY scheduled_at ASC",
            (channel_id,)
        ).fetchall()
    elif status == 'published':
        rows = conn.execute(
            "SELECT * FROM videos WHERE channel_id = ? AND (scheduled_at IS NULL OR scheduled_at = '') AND status = 'processed' ORDER BY published_at DESC",
            (channel_id,)
        ).fetchall()
    elif status:
        rows = conn.execute(
            'SELECT * FROM videos WHERE channel_id = ? AND status = ? ORDER BY published_at DESC',
            (channel_id, status)
        ).fetchall()
    else:
        rows = conn.execute(
            'SELECT * FROM videos WHERE channel_id = ? ORDER BY scheduled_at DESC, published_at DESC',
            (channel_id,)
        ).fetchall()
    conn.close()
    return [dict(r) for r in rows]

@app.post("/api/channels/{channel_id}/sync")
def sync_channel(channel_id: str):
    conn = get_db()
    row = conn.execute('SELECT token_json FROM channels WHERE id = ?', (channel_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Canal no encontrado")

    token_json = row['token_json']
    videos = fetch_videos(token_json, channel_id)

    conn = get_db()
    for v in videos:
        conn.execute('''
            INSERT OR REPLACE INTO videos
            (id, channel_id, title, status, published_at, scheduled_at, thumbnail, views, likes, comments, duration, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ''', (
            v['id'], v['channel_id'], v['title'], v['status'],
            v['published_at'], v['scheduled_at'], v['thumbnail'],
            v['views'], v['likes'], v['comments'], v['duration']
        ))
    conn.commit()
    conn.close()

    return {"synced": len(videos)}

# ─── OVERVIEW ────────────────────────────────────────────────────────────────

@app.get("/api/overview")
def get_overview():
    conn = get_db()
    channels = conn.execute('SELECT id, name, gmail, thumbnail FROM channels').fetchall()
    conn.close()

    result = []
    for ch in channels:
        token_row = get_db().execute('SELECT token_json FROM channels WHERE id = ?', (ch['id'],)).fetchone()
        try:
            info = fetch_channel_info(token_row['token_json'])
            result.append({**dict(ch), **info})
        except Exception as e:
            result.append({**dict(ch), 'error': str(e)})
    return result

@app.get("/api/overview/totals")
def get_overview_totals():
    conn = get_db()
    channels = conn.execute('SELECT id, token_json FROM channels').fetchall()
    conn.close()

    totals = {
        'subscribers': 0, 'total_views': 0, 'video_count': 0,
        'views_today': 0, 'engaged_views_today': 0,
        'watch_time_today': 0, 'revenue_today': 0,
    }

    for ch in channels:
        try:
            info = fetch_channel_info(ch['token_json'])
            totals['subscribers'] += info.get('subscribers', 0)
            totals['total_views'] += info.get('total_views', 0)
            totals['video_count'] += info.get('video_count', 0)
            today = fetch_today_stats(ch['token_json'], ch['id'])
            totals['views_today'] += today.get('views', 0)
            totals['engaged_views_today'] += today.get('engaged_views', 0)
            totals['watch_time_today'] += today.get('watch_time_minutes', 0)
            totals['revenue_today'] += today.get('estimated_revenue', 0)
        except Exception:
            pass

    return totals

@app.get("/api/overview/analytics")
def get_overview_analytics(days: int = 30):
    conn = get_db()
    channels = conn.execute('SELECT id, token_json FROM channels').fetchall()
    conn.close()

    combined: dict = {}

    for ch in channels:
        try:
            rows = fetch_analytics(ch['token_json'], ch['id'], days=days)
            for row in rows:
                d = row['date']
                if d not in combined:
                    combined[d] = {'date': d, 'views': 0, 'engaged_views': 0,
                                   'watch_time_minutes': 0, 'estimated_revenue': 0}
                combined[d]['views'] += row['views']
                combined[d]['engaged_views'] += row.get('engaged_views', 0)
                combined[d]['watch_time_minutes'] += row['watch_time_minutes']
                combined[d]['estimated_revenue'] += row['estimated_revenue']
        except Exception:
            pass

    return sorted(combined.values(), key=lambda x: x['date'])

@app.get("/api/overview/top-videos")
def get_top_videos(limit: int = 20, sort_by: str = "views"):
    valid_sorts = {"views", "likes", "comments"}
    if sort_by not in valid_sorts:
        sort_by = "views"
    conn = get_db()
    rows = conn.execute(f'''
        SELECT v.id, v.title, v.thumbnail, v.views, v.likes, v.comments,
               v.published_at, v.duration, c.name as channel_name, c.thumbnail as channel_thumb
        FROM videos v
        JOIN channels c ON v.channel_id = c.id
        WHERE v.status = 'processed' AND v.views > 0
        ORDER BY v.{sort_by} DESC
        LIMIT ?
    ''', (limit,)).fetchall()
    conn.close()
    return [dict(r) for r in rows]

@app.get("/api/overview/scheduled")
def get_scheduled_videos():
    conn = get_db()
    rows = conn.execute('''
        SELECT v.id, v.title, v.thumbnail, v.scheduled_at, v.channel_id,
               c.name as channel_name, c.thumbnail as channel_thumb
        FROM videos v
        JOIN channels c ON v.channel_id = c.id
        WHERE v.scheduled_at IS NOT NULL AND v.scheduled_at != ''
        ORDER BY v.scheduled_at ASC
    ''').fetchall()
    conn.close()
    return [dict(r) for r in rows]

@app.get("/api/overview/comparativa")
def get_comparativa(days: int = 30):
    conn = get_db()
    channels = conn.execute('SELECT id, name, thumbnail, token_json FROM channels').fetchall()
    conn.close()
    result = []
    for ch in channels:
        try:
            rows = fetch_analytics(ch['token_json'], ch['id'], days=days)
            result.append({
                'id': ch['id'],
                'name': ch['name'],
                'thumbnail': ch['thumbnail'],
                'data': [{'date': r['date'], 'views': r['views'], 'engaged_views': r.get('engaged_views', 0), 'estimated_revenue': r.get('estimated_revenue', 0)} for r in rows],
            })
        except Exception:
            pass
    return result

@app.post("/api/overview/sync-all")
def sync_all_channels():
    conn = get_db()
    channels = conn.execute('SELECT id, token_json FROM channels').fetchall()
    conn.close()
    total = 0
    errors = []
    for ch in channels:
        try:
            videos = fetch_videos(ch['token_json'], ch['id'])
            conn = get_db()
            for v in videos:
                conn.execute('''
                    INSERT OR REPLACE INTO videos
                    (id, channel_id, title, status, published_at, scheduled_at, thumbnail, views, likes, comments, duration, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                ''', (
                    v['id'], v['channel_id'], v['title'], v['status'],
                    v['published_at'], v['scheduled_at'], v['thumbnail'],
                    v['views'], v['likes'], v['comments'], v['duration']
                ))
            conn.commit()
            conn.close()
            total += len(videos)
        except Exception as e:
            errors.append(str(e))
    return {"synced": total, "errors": errors}

@app.get("/api/overview/export-csv")
def export_csv():
    conn = get_db()
    channels = conn.execute('SELECT id, name, token_json FROM channels').fetchall()
    conn.close()

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(['Canal', 'Mes', 'Vistas', 'V.Interesadas', 'Watch Time (h)', 'Ingresos (€)', 'RPM'])

    for ch in channels:
        try:
            rows = fetch_monthly_stats(ch['token_json'], ch['id'], months=24)
            for r in rows:
                engaged = r.get('engaged_views', 0)
                rpm = round((r['estimated_revenue'] / engaged * 1000), 2) if engaged else 0
                writer.writerow([
                    ch['name'], r['month'], r['views'], engaged,
                    round(r.get('watch_time_hours', 0), 1), round(r['estimated_revenue'], 2), rpm
                ])
        except Exception:
            pass

    output.seek(0)
    return StreamingResponse(
        iter([output.getvalue()]),
        media_type='text/csv',
        headers={'Content-Disposition': 'attachment; filename="youtube-stats.csv"'}
    )

# ─── ALERTS ──────────────────────────────────────────────────────────────────

@app.post("/api/alerts/test")
def test_alert():
    try:
        check_scheduled_alerts()
        return {"ok": True}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/alerts/test-weekly")
def test_weekly():
    try:
        weekly_report()
        return {"ok": True}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/alerts/test-milestones")
def test_milestones():
    try:
        check_milestone_alerts()
        return {"ok": True}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/alerts/test-performance")
def test_performance():
    try:
        check_performance_alerts()
        return {"ok": True}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/alerts/config")
def get_alert_config():
    from dotenv import load_dotenv
    load_dotenv()
    email_from = os.getenv('ALERT_EMAIL_FROM', '')
    email_to = os.getenv('ALERT_EMAIL_TO', '')
    configured = bool(email_from and os.getenv('ALERT_EMAIL_PASSWORD'))
    return {"configured": configured, "email_from": email_from, "email_to": email_to}

# ─── FRONTEND ────────────────────────────────────────────────────────────────

@app.get("/", response_class=HTMLResponse)
def index():
    return FileResponse(os.path.join(FRONTEND_DIR, 'index.html'))
